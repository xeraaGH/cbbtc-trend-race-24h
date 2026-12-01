// Trend-breakout bot for the cbBTC 24h race (agent-fun/bars-replay/v1).
//
// Idea, from the dev window's own shape: 1-minute noise is ~7 bps while a full-size
// round trip costs ~26 bps, so fast signals whipsaw themselves to death (a plain
// EMA 8/21 cross lost ~$39 on the dev window). What paid was the slow move: the
// window ground +2.87% with a few +1%-an-hour legs. So this bot only trades a real
// breakout and then rides it with a wide trailing stop:
//
//   - Entry: the close breaks above the highest close of the previous 120 bars
//     (a fresh 2-hour high) while that 120-bar range is at least 40 bps wide, so a
//     flat market ticking a hair above its range does not count; or, as a second
//     timescale, EMA(30) crosses above EMA(120) while the 120-bar return is above
//     +30 bps. One position, full cash, long only.
//   - Exit: the close falls 120 bps below the highest close since entry (trailing
//     stop). No take-profit: in a 24h race the big legs are where the money is, and
//     every extra round trip pays ~26 bps.
//   - Guard: if equity ever falls 10% below its peak (far inside the 25% cap) the
//     bot sells and stops trading for the rest of the window.
//   - No entries in the last 60 bars: a late fill pays the round-trip cost with
//     almost no time left to earn it back.
//
// Everything is deterministic: float64 EMAs seeded like the kit baselines (mean of
// the first span of closes), no clock, no randomness, no network, no files.

import { runBars, type BarsState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Breakout lookback: 120 one-minute bars (2 hours). */
const LOOKBACK = 120;
/** The 120-bar range must span at least this much (bps) for a breakout to count. */
const MIN_RANGE_BPS = 40;
/** Second-timescale confirmation: EMA(30) over EMA(120), 120-bar return above this (bps). */
const FAST_SPAN = 30;
const SLOW_SPAN = 120;
const MIN_TREND_BPS = 30;
/** Trailing stop: exit when the close is this far (bps) below the peak since entry. */
const TRAIL_BPS = 120;
/** Equity drawdown guard (bps below peak equity): sell and halt. */
const GUARD_BPS = 1000;
/** Stop entering this many bars before the end of the window. */
const NO_ENTRY_LAST_BARS = 60;
/** Orders may fill up to 1% past the close they were decided on. */
const MAX_SLIPPAGE_BPS = 100;
/** The window is 1440 bars; the harness tells us the count only by seq, so count up. */
const WINDOW_BARS = 1440;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function step(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
}

/** Closes seen so far, oldest first. */
const closes: number[] = [];
const fast: Ema = { span: FAST_SPAN, warm: [], value: null };
const slow: Ema = { span: SLOW_SPAN, warm: [], value: null };
let prevGap: number | null = null;
/** Highest close since the current position was entered (null when flat). */
let peak: number | null = null;
/** Highest equity seen (micro-USDC, as a float for the guard ratio). */
let peakEquity = 1000;
/** Latched by the drawdown guard: no more entries after it trips. */
let halted = false;

await runBars({
  onBatch(state: BarsState, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    step(fast, close);
    step(slow, close);
    // The EMA gap is tracked on every bar, held or flat, so a cross that happens
    // while a position is open cannot leak a stale gap into the next entry check.
    const gap = fast.value !== null && slow.value !== null ? fast.value - slow.value : null;
    const crossedUp = prevGap !== null && gap !== null && prevGap <= 0 && gap > 0;
    prevGap = gap;

    const equity = Number(state.equity) / 1e6;
    if (equity > peakEquity) peakEquity = equity;
    const held = state.positions.get(SYMBOL);

    // Drawdown guard: sell and halt for the rest of the window.
    if (!halted && peakEquity > 0 && ((peakEquity - equity) / peakEquity) * 10000 >= GUARD_BPS) {
      halted = true;
      if (held !== undefined) {
        peak = null;
        return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
      }
      return [];
    }
    if (state.warmingUp) return [];
    if (held !== undefined) {
      if (peak === null || close > peak) peak = close;
      const trailHit = peak !== null && ((peak - close) / peak) * 10000 >= TRAIL_BPS;
      if (trailHit) {
        peak = null;
        return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
      }
      return [];
    }

    // Flat: look for an entry.
    peak = null;
    if (halted) return [];
    if (batch.seq >= WINDOW_BARS - NO_ENTRY_LAST_BARS) return [];
    if (closes.length <= LOOKBACK) return [];

    const window = closes.slice(closes.length - LOOKBACK - 1, closes.length - 1);
    let hi = -Infinity;
    let lo = Infinity;
    for (const c of window) {
      if (c > hi) hi = c;
      if (c < lo) lo = c;
    }
    const rangeBps = ((hi - lo) / close) * 10000;
    const breakout = close > hi && rangeBps >= MIN_RANGE_BPS;

    let emaCross = false;
    if (gap !== null) {
      const trendBps = ((close - closes[closes.length - 1 - LOOKBACK]) / closes[closes.length - 1 - LOOKBACK]) * 10000;
      if (crossedUp && trendBps > MIN_TREND_BPS) emaCross = true;
    }

    if (!breakout && !emaCross) return [];
    const cash = state.cash;
    if (cash < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    peak = close;
    const orders: OrderInput[] = [
      { side: 'buy', symbol: SYMBOL, notional_quote_units: cash, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput,
    ];
    return orders;
  },
});
