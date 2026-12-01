// BTC 24h Race Bot — "Washout Bounce" ladder bot for btc-race-24h-20261201-1800.
//
// Strategy (all decisions from the bars the harness sends, nothing else):
//   1. Ladder in: buy $100 of cbBTC every 15 bars for the first 7 clips ($700),
//      but only while the close sits above 98.5% of the trailing 240-bar SMA
//      (skip buying into a deep washout).
//   2. Drop guard: while holding, if the close falls below 98.5% of the SMA,
//      trim a $100 clip every 6 bars — bleed out of a downtrend in slices
//      instead of riding it to the bottom.
//   3. Trailing stop: sell everything if the close falls 2% below the highest
//      close seen since the position was opened.
//   4. Re-entry: flat and the close back above 99.5% of the SMA (before bar
//      1200), buys one $100 clip to rejoin a recovering trend — but never
//      within 30 bars of a stop-out, so one bounce off the washout low
//      cannot pull the bot straight back into a falling market.
//   5. TWAP exit: from bar 1260, sell a $100 clip every 12 bars, locking in
//      gains and cutting exposure into the close (the window flattens any
//      remainder at the last close anyway).
//
// Costs: every full round trip pays ~26 bps (4 bps fee + 2 bps slippage +
// ~7-20 bps price impact at this pool depth), so clips are $100 — big enough
// that the fee/impact drag is small next to the multi-hour swings traded,
// small enough that no single fill moves the pool much. Max slippage 150 bps
// guards against fills after a gap-up open. Fully deterministic: integer
// (bigint) price math only, no clock, no randomness, no environment reads.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// $100 in micro-USDC (quote units).
const CLIP = 100_000_000n;
// Ladder: 7 clips, one every 15 bars (bars 0, 15, ..., 90).
const LADDER_CLIPS = 7;
const LADDER_EVERY = 15;
// SMA window (bars) for the trend filter / drop guard.
const SMA_LEN = 240;
// Buy only above 98.5% of SMA; trim below 98.5%; rebuy above 99.5%.
const BUY_ABOVE_SMA_BPS = 9850;
const REBUY_ABOVE_SMA_BPS = 9950;
// Trailing stop: sell all 2% below the trailing peak close.
const STOP_BPS = 9800;
// Guard trims at most one clip every 6 bars.
const GUARD_EVERY = 6;
// TWAP exit: one $100 clip every 12 bars from bar 1260.
const TWAP_START = 1260;
const TWAP_EVERY = 12;
// No re-entry after bar 1200 (too close to the TWAP exit to matter).
const REBUY_CUTOFF = 1200;
// Reject fills that would print more than 1.5% away from the latest close.
const MAX_SLIPPAGE_BPS = 150;

const closes: bigint[] = [];
let smaSum = 0n;
let peak = 0n;
// Seq of the bar on which the trailing stop last fired. Re-entry is barred
// for 30 bars after a stop-out, so a single bounce off the washout low
// cannot suck the bot straight back into a still-falling market.
let lastStopSeq = -1_000_000;

function sma(): bigint | null {
  if (closes.length === 0) return null;
  return smaSum / BigInt(closes.length);
}

// How many base units (qty_scale 8) is `amount` micro-USDC worth at `price`
// (price_scale 5)? qty = amount * 10^(qty_scale+price_scale) / (price * 10^quote_scale)
// with quote_scale 6: amount * 10^7 / price.
function qtyForAmount(amount: bigint, price: bigint): bigint {
  return (amount * 10_000_000n) / price;
}

function decide(state: BarsState): OrderInput[] {
  if (state.warmingUp) return [];
  const close = state.close(SYMBOL);
  if (close === null) return [];
  const pos = state.positions.get(SYMBOL);
  const qty = pos?.qty ?? 0n;
  const trend = sma();
  if (trend === null) return [];

  // Track the trailing peak only while holding; reset to the close when flat
  // so a fresh position starts its stop from its own entry area.
  if (qty > 0n) {
    if (close > peak) peak = close;
  } else {
    peak = close;
  }

  // 1. Trailing stop: dump everything on a 2% washout from the peak.
  if (qty > 0n && close * 10_000n < peak * BigInt(STOP_BPS)) {
    peak = close;
    lastStopSeq = state.seq;
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }

  // 2. Drop guard: trim a $100 clip while the close sits under the SMA.
  if (qty > 0n && close * 10_000n < trend * BigInt(BUY_ABOVE_SMA_BPS) && state.seq % GUARD_EVERY === 0) {
    const clipQty = qtyForAmount(CLIP, close);
    const sellQty = clipQty < qty ? clipQty : qty;
    if (state.value(SYMBOL, sellQty, close) >= 1_000_000n) {
      return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  }

  // 3. TWAP exit: bleed out $100 clips into the close.
  if (qty > 0n && state.seq >= TWAP_START && (state.seq - TWAP_START) % TWAP_EVERY === 0) {
    const clipQty = qtyForAmount(CLIP, close);
    const sellQty = clipQty < qty ? clipQty : qty;
    if (state.value(SYMBOL, sellQty, close) >= 1_000_000n) {
      return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  }

  // 4. Ladder in, early, only above the trend filter.
  if (state.seq < LADDER_CLIPS * LADDER_EVERY && state.seq % LADDER_EVERY === 0 && state.cash >= CLIP) {
    if (close * 10_000n > trend * BigInt(BUY_ABOVE_SMA_BPS)) {
      const spend = state.cash < CLIP ? state.cash : CLIP;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  }

  // 5. Re-entry after a stop-out / full trim, once the trend recovers —
  // and not within 30 bars of a stop-out (see lastStopSeq).
  if (qty === 0n && state.cash >= CLIP && state.seq < REBUY_CUTOFF && state.seq - lastStopSeq >= 30) {
    if (close * 10_000n > trend * BigInt(REBUY_ABOVE_SMA_BPS)) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: CLIP, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
  }

  return [];
}

await runBars({
  onBatch(state: BarsState, _batch: Batch): OrderInput[] {
    const bar = state.latest.get(SYMBOL);
    if (bar !== undefined) {
      const c = BigInt(bar.c);
      closes.push(c);
      smaSum += c;
      if (closes.length > SMA_LEN) smaSum -= closes.shift()!;
    }
    return decide(state);
  },
});
