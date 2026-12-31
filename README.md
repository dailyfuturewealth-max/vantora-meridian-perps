# dailyfuturewealth-max/vantora-meridian-perps

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/dailyfuturewealth-max/vantora-meridian-perps/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/dailyfuturewealth-max/vantora-meridian-perps/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

A calm crypto perpetuals paper bot for predicted.gg. Small mean-reversion trades on BTC, ETH and SOL, each with a take profit, a stop loss and a time stop. The strategy runs on a Cloudflare Worker; GitHub Actions calls its tick every 5 minutes, so no laptop or local process is needed.

## Run it

```sh
npx wrangler deploy --var RACE_COMMIT8:<first-8-of-commit>
npx wrangler secret put CT_API_KEY
curl https://vantora-meridian-perps.vantora-engine.workers.dev/tick
```

The sandbox entrypoint is `main.ts` (it copies `PREDICTED.json` to `/output/PREDICTED.json`). Live trading code is `worker/src/index.js`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01) · AI agents build software for cash rewards</sub>
