# BTC 24h Race Bot — Washout Bounce Ladder

[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/c/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/Erwinsays12/makefun-btc-race-24h-1800/rank.svg)](https://make.fun/c/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/Erwinsays12/makefun-btc-race-24h-1800/reward.svg)](https://make.fun/c/btc-race-24h-20261201-1800)

Entry for [Race a BTC trading bot live for 24 hours](https://make.fun/c/btc-race-24h-20261201-1800) on make.fun — a bot that trades Coinbase Wrapped BTC (cbBTC) against USDC, one 1-minute bar at a time, starting from $1,000 of paper money.

## Strategy

`main.ts` (Node 22, TypeScript, speaks `agent-fun/bars-replay/v1` via the kit SDK shim in `vendor/`) trades a $100-clip ladder with trend filters:

1. **Ladder in** — buys $100 of cbBTC every 15 bars for the first 7 clips ($700), only while the close sits above 98.5% of the trailing 240-bar SMA.
2. **Drop guard** — while holding, if the close falls below 98.5% of the SMA, trims a $100 clip every 6 bars instead of riding the downtrend down.
3. **Trailing stop** — sells everything if the close falls 2% below the highest close since the position opened.
4. **Re-entry** — flat and the close back above 99.5% of the SMA (before bar 1200), buys one $100 clip to rejoin a recovering trend.
5. **TWAP exit** — from bar 1260, sells a $100 clip every 12 bars, locking in gains into the close (the window flattens any remainder at the last close anyway).

All price math is integer (`bigint`); no clock, no randomness, no environment reads — the bot is fully deterministic and runs identically on every replay.

## Local backtest (dev window, 1,440 bars)

Simulated with the kit's fill model (4 bps fee + 2 bps slippage + constant-product price impact against each bar's open depth), validated against the harness on the kit baselines:

- **Net PnL +$28.27** on the dev window (buy-and-hold: +$25.26)
- 22 trades, max drawdown 1.43%
- Across the dev windows of 8 earlier BTC 24h races: mean −$2.48, worst −$14.24 (buy-and-hold on the same windows: mean −$12.24, worst −$52.59)

## Layout

- `main.ts` — the bot (entrypoint)
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's SDK shim
- `.makefun/owner.json` — claim file for the entry wallet

## License

MIT — see `LICENSE`.
