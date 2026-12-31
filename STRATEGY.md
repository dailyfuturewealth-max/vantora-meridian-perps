# Vantora Meridian Perps strategy

The scored metric is annualized MPPM with risk aversion gamma = 10 over the UTC day
splits of the race window. That metric punishes variance and drawdown much more than
it rewards raw return. The strategy is built around that fact: small positions, tight
stops, many small trades, and no leverage spikes.

## Rules

| Rule | Value |
| --- | --- |
| Symbols | BTC-PERP.HYPERLIQUID, ETH-PERP.HYPERLIQUID, SOL-PERP.HYPERLIQUID |
| Asset class | crypto |
| Position size | 8% of equity per symbol (at most 24% gross) |
| Signal | z-score of the last 5-minute close against the prior 23 closes |
| Entry | long when z <= -1.2, short when z >= +1.2 (mean reversion) |
| Exit | take profit +0.35%, stop loss -0.60%, time stop 90 minutes, or z back to 0 |
| Order type | market, time in force gtc |
| Tick | every 5 minutes (GitHub Actions scheduled workflow calls the Worker /tick) |

## Price feed

predicted.gg sends no market quotes. The worker reads 5-minute candles and allMids
from Hyperliquid's public API (no key). If the feed fails, the tick skips and tries
again on the next scheduled run.

## Order tags

Every race order carries `client_order_id = mf1.<commit8>.<n>`. The counter is
`epoch_seconds * 10 + slot`, so it rises on every tick and a restart never repeats
an id. The bind order in `PREDICTED.json` uses the separate `mf1:<nonce>` form.

## Where it runs

Cloudflare Worker `vantora-meridian-perps` serves the tick; a GitHub Actions
scheduled workflow (`.github/workflows/tick.yml`, `*/5 * * * *`) calls its `/tick`
endpoint every 5 minutes. The predicted.gg API key is a Worker secret (`CT_API_KEY`);
the commit tag is the Worker var `RACE_COMMIT8`. Nothing runs on a laptop, so a
reboot changes nothing.
