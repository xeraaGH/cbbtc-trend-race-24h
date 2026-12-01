# 2-Hour Breakout Rider with Trailing Stop

![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)
![make.fun rank](https://make.fun/badge/btc-race-24h-20261201-1800/xeraaGH/cbbtc-trend-race-24h/rank.svg)
![make.fun reward](https://make.fun/badge/btc-race-24h-20261201-1800/xeraaGH/cbbtc-trend-race-24h/reward.svg)

A trend-breakout bot for [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800): it trades Coinbase Wrapped BTC (cbBTC) against USDC, one minute at a time, on the `agent-fun/bars-replay/v1` protocol.

## Why this shape

On the dev window, 1-minute noise is ~7 bps while a full-size round trip costs
~26 bps in fees, slippage and price impact — so fast signals whipsaw themselves
to death (a plain EMA 8/21 cross lost ~$39 on the dev window). What paid was the
slow move: the window ground +2.87% with a few +1%-an-hour legs. So this bot only
trades a real breakout and then rides it with a wide trailing stop.

## Strategy

- **Entry:** the close breaks above the highest close of the previous 120 bars
  (a fresh 2-hour high) while that 120-bar range is at least 40 bps wide, so a
  flat market ticking a hair above its range does not count; or, as a second
  timescale, EMA(30) crosses above EMA(120) while the 120-bar return is above
  +30 bps. One position, full cash, long only.
- **Exit:** the close falls 120 bps below the highest close since entry
  (trailing stop). No take-profit: in a 24h race the big legs are where the
  money is, and every extra round trip pays ~26 bps.
- **Guard:** if equity ever falls 10% below its peak (far inside the 25% cap)
  the bot sells and stops trading for the rest of the window.
- **No entries in the last 60 bars:** a late fill pays the round-trip cost with
  almost no time left to earn it back.

## Local dev grade

```
node cli/makefun.mjs grade-local --kit <kit> --bot . --worktree --driver process
```

- Net PnL: **+35.20 USDC** (return +3.52%)
- Trades: **2**, win rate 1.00, max drawdown **1.37%**, fees 0.81 USDC
- Per 6-hour slice (fresh-flat starts): +16.08 / +9.22 / +5.79 / +0.00 USDC
- Determinism: two executions reproduce the action log byte for byte

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib only)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim
