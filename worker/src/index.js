// Vantora Meridian Perps: live crypto perpetuals paper bot for predicted.gg.
// Runs as a Cloudflare Worker on a cron trigger (every minute). No laptop needed.
// Order client, retry logic, order tagging and REST helpers are reused from
// meridian-drift/bot.mjs (same apiJson retry loop, orderId, buildBuy/buildSell).
//
// Strategy: small mean-reversion trades on 5-minute candles for BTC, ETH and SOL
// perpetuals. Each position is capped at 8% of equity, has a take profit, a stop
// loss and a time stop. Never martingale, never leverage spikes.
//
// Required Worker secret: CT_API_KEY (predicted.gg agent key, never in the repo)
// Required Worker var:    RACE_COMMIT8 (first 8 hex chars of the submitted commit)
// Optional Worker vars:   TRADE_SYMBOLS, POLL_DRY_RUN

export const COMMIT8_RE = /^[0-9a-f]{8}$/;
export const ASSET_CLASS = 'crypto';
export const TIME_IN_FORCE = 'gtc';
export const DEFAULT_SYMBOLS = ['BTC-PERP.HYPERLIQUID', 'ETH-PERP.HYPERLIQUID', 'SOL-PERP.HYPERLIQUID'];

export const DEFAULTS = {
  maxPosFrac: 0.08, // 8% of equity per symbol (at most 24% gross)
  entryZ: 1.2, // enter when price z-score is beyond +/-1.2
  exitZ: 0.0, // leave when z-score crosses back to zero
  takeProfit: 0.0035, // +0.35% on the position
  stopLoss: 0.006, // -0.60% on the position
  maxHoldMs: 90 * 60 * 1000, // 90 minute time stop
  minNotionalFrac: 0.01, // skip orders smaller than 1% of equity
  candles: 24,
  interval: '5m',
};

/** The client order id for the n-th race order, tagged for repo-to-tape attribution. */
export function orderId(commit8, n) {
  return `mf1.${commit8}.${n}`;
}

/** Build a market buy for a dollar amount (reused from meridian-drift). */
export function buildBuy(symbol, notional, clientOrderId) {
  return {
    client_order_id: clientOrderId,
    symbol,
    asset_class: ASSET_CLASS,
    side: 'buy',
    type: 'market',
    notional: Number(notional).toFixed(2),
    time_in_force: TIME_IN_FORCE,
  };
}

/** Build a market sell for a position quantity (reused from meridian-drift). */
export function buildSell(symbol, qty, clientOrderId) {
  return {
    client_order_id: clientOrderId,
    symbol,
    asset_class: ASSET_CLASS,
    side: 'sell',
    type: 'market',
    qty: typeof qty === 'string' ? qty : Number(qty).toFixed(6),
    time_in_force: TIME_IN_FORCE,
  };
}

/** Mean and standard deviation of a numeric array. */
export function stats(xs) {
  const n = xs.length;
  if (n === 0) return { mean: 0, sd: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const varr = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return { mean, sd: Math.sqrt(varr) };
}

/** Z-score of the latest close against the prior window. */
export function computeSignal(closes, cfg = DEFAULTS) {
  if (!Array.isArray(closes) || closes.length < 12) return null;
  const win = closes.slice(-cfg.candles);
  const { mean, sd } = stats(win.slice(0, -1));
  if (!(sd > 0)) return 0;
  const z = (win[win.length - 1] - mean) / sd;
  return z;
}

/** Decide whether to enter, exit or hold for one symbol. Pure function. */
export function decide({ signal, position, price, equity, now, cfg = DEFAULTS }) {
  if (!Number.isFinite(price) || price <= 0) return { action: 'hold', why: 'no price' };
  if (signal === null || !Number.isFinite(signal)) return { action: 'hold', why: 'warming up' };

  if (!position || Number(position.qty) === 0) {
    if (signal <= -cfg.entryZ) return { action: 'open_long', why: `z=${signal.toFixed(2)}` };
    if (signal >= cfg.entryZ) return { action: 'open_short', why: `z=${signal.toFixed(2)}` };
    return { action: 'hold', why: `z=${signal.toFixed(2)}` };
  }

  const qty = Number(position.qty);
  const entry = Number(position.entryPrice);
  const side = qty > 0 ? 'long' : 'short';
  const move = Number.isFinite(entry) && entry > 0 ? (price / entry - 1) * (side === 'long' ? 1 : -1) : 0;
  const heldMs = position.openedAt ? now - position.openedAt : 0;

  if (move >= cfg.takeProfit) return { action: 'close', why: `take profit ${(move * 100).toFixed(2)}%` };
  if (move <= -cfg.stopLoss) return { action: 'close', why: `stop loss ${(move * 100).toFixed(2)}%` };
  if (heldMs >= cfg.maxHoldMs) return { action: 'close', why: 'time stop' };
  if (side === 'long' && signal >= cfg.exitZ) return { action: 'close', why: `z=${signal.toFixed(2)} exit` };
  if (side === 'short' && signal <= cfg.exitZ) return { action: 'close', why: `z=${signal.toFixed(2)} exit` };
  return { action: 'hold', why: `hold ${(move * 100).toFixed(2)}%` };
}

// ---------- live runtime ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const url = `${baseUrl.replace(/\/+$/, '')}${path}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          ...(init.headers ?? {}),
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 429 || res.status === 503) {
        const wait = Math.min(30, Math.max(1, Number(res.headers.get('retry-after')) || 2));
        await sleep(wait * 1000);
        continue;
      }
      const body = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
      return JSON.parse(body);
    } catch (err) {
      if (attempt === 3) throw err;
      await sleep(500 * (attempt + 1));
    }
  }
  throw new Error(`HTTP retries exhausted on ${path}`);
}

async function fetchJson(url, init = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { ...init, headers: { accept: 'application/json', 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr;
}

const coinOf = (symbol) => symbol.match(/^(.+)-PERP\.HYPERLIQUID$/)?.[1] ?? symbol;

/** Public mark prices for the traded perps (Hyperliquid allMids, no key). */
async function fetchMids(symbols) {
  const mids = await fetchJson('https://api.hyperliquid.xyz/info', { method: 'POST', body: JSON.stringify({ type: 'allMids' }) });
  const out = {};
  for (const symbol of symbols) {
    const mid = Number(mids[coinOf(symbol)]);
    if (Number.isFinite(mid) && mid > 0) out[symbol] = mid;
  }
  return out;
}

/** Recent 5-minute closes for one coin from Hyperliquid public candles. */
async function fetchCloses(symbol, cfg = DEFAULTS) {
  const startTime = Date.now() - 6 * 60 * 60 * 1000;
  const rows = await fetchJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin: coinOf(symbol), interval: cfg.interval, startTime } }),
  });
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => Number(r.c)).filter((c) => Number.isFinite(c) && c > 0);
}

export function buildPositions(posList, mids) {
  const positions = {};
  for (const p of posList.items ?? []) {
    const qty = Number(p.qty ?? 0);
    if (qty === 0) continue;
    const symbol = String(p.symbol);
    const entryPrice = Number(p.avg_cost ?? p.avg_price ?? p.entry_price ?? p.avgPrice ?? p.mark_price ?? mids[symbol] ?? 0);
    positions[symbol] = {
      qty,
      rawQty: String(p.qty),
      entryPrice,
      openedAt: p.opened_at ? Date.parse(p.opened_at) : null,
    };
  }
  return positions;
}

export async function runTick(env, now = Date.now()) {
  const logs = [];
  const log = (m) => logs.push(`[${new Date(now).toISOString()}] ${m}`);
  const baseUrl = env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg';
  const apiKey = env.CT_API_KEY?.trim();
  const commit8 = (env.RACE_COMMIT8 ?? '').trim().toLowerCase();
  if (!apiKey) throw new Error('CT_API_KEY secret is missing');
  if (!COMMIT8_RE.test(commit8)) throw new Error('RACE_COMMIT8 var must be 8 hex characters');
  const symbols = (env.TRADE_SYMBOLS ?? DEFAULT_SYMBOLS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  const cfg = DEFAULTS;
  const dryRun = env.POLL_DRY_RUN === '1';

  const [account, posList] = await Promise.all([
    apiJson(baseUrl, apiKey, '/v1/account'),
    apiJson(baseUrl, apiKey, '/v1/positions'),
  ]);
  const equity = Number(account.equity ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('account equity unavailable');
  let mids = {};
  try {
    mids = await fetchMids(symbols);
  } catch (err) {
    log(`price feed error: ${err.message}`);
    return { logs, equity, positions: [] };
  }
  const positions = buildPositions(posList, mids);

  // Stateless monotonic order counter: epoch seconds * 10 + slot, so a restart never repeats an id.
  const base = Math.floor(now / 1000) * 10;
  let slot = 0;

  for (const symbol of symbols) {
    try {
      const price = mids[symbol];
      const closes = await fetchCloses(symbol, cfg);
      const signal = computeSignal(closes, cfg);
      const d = decide({ signal, position: positions[symbol], price, equity, now, cfg });
      if (d.action === 'hold') {
        log(`${symbol} ${d.why}`);
        continue;
      }
      let order;
      if (d.action === 'open_long') {
        order = buildBuy(symbol, equity * cfg.maxPosFrac, orderId(commit8, base + slot));
      } else if (d.action === 'open_short') {
        // Short by selling a notional-sized quantity.
        const qty = (equity * cfg.maxPosFrac) / price;
        order = buildSell(symbol, qty.toFixed(6), orderId(commit8, base + slot));
      } else if (positions[symbol].qty > 0) {
        // Close a long position.
        order = buildSell(symbol, positions[symbol].rawQty, orderId(commit8, base + slot));
      } else {
        // Close a short position by buying back.
        order = buildBuy(symbol, Math.abs(positions[symbol].qty) * price, orderId(commit8, base + slot));
      }
      slot += 1;
      if (dryRun) {
        log(`DRY ${d.action} ${symbol} ${d.why} id=${order.client_order_id}`);
        continue;
      }
      try {
        const accepted = await apiJson(baseUrl, apiKey, '/v1/orders', { method: 'POST', body: JSON.stringify(order) });
        log(`${d.action} ${symbol} ${d.why} id=${order.client_order_id} order=${accepted.receipt?.order_id ?? accepted.order?.id ?? ''} status=${accepted.order?.status ?? 'unknown'}`);
      } catch (err) {
        log(`${d.action} ${symbol} id=${order.client_order_id} FAILED: ${err.message}`);
      }
      await sleep(400);
    } catch (err) {
      log(`${symbol} error: ${err.message}`);
    }
  }
  return { logs, equity, positions: Object.keys(positions) };
}

export default {
  async scheduled(event, env, ctx) {
    try {
      const res = await runTick(env, Date.now());
      for (const line of res.logs) console.log(line);
    } catch (err) {
      console.log(`tick error: ${err.message}`);
    }
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return Response.json({ ok: true });
    if (url.pathname === '/tick') {
      try {
        const res = await runTick(env, Date.now());
        return Response.json(res);
      } catch (err) {
        console.log(`tick error: ${err.message}`);
        return Response.json({ error: String(err?.message ?? err), logs: [] }, { status: 502 });
      }
    }
    return new Response('vantora-meridian-perps worker. Routes: /healthz, /tick\n', { status: 200 });
  },
};
