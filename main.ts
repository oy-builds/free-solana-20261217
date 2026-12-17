// Free Solana Hourly Bars Sprint entry: defensive cross-sectional momentum.
//
// Idea, in one paragraph: start exactly like the buy-and-hold baseline (equal
// weight in every priced symbol) so there is no cold-start cash drag, then
// every 12 hourly bars rotate into the strongest names that are actually in
// an uptrend -- positive trailing 12-bar return and close above the 12-bar
// simple moving average -- at most four of them, equally weighted under the
// 25% per-symbol cap. Names that fail the trend test are sold to cash. In a
// broad rally the book stays fully invested in the leaders; in a slide it
// steps aside instead of riding the whole universe down, which is what it
// takes to finish above buy-and-hold. Ranking is by volatility-adjusted
// momentum (12-bar log return over the standard deviation of hourly log
// returns) so a calm grinder outranks a coin that merely spiked.
//
// Mechanics that matter under agent-fun/bars-replay/v1:
//  - orders decided on bar k fill at bar k+1's open, and a sell's proceeds
//    never fund a buy in the same reply, so a target portfolio is worked
//    over the rebalance bar and the two after it (sells first, then buys
//    with the cash that has actually landed, then one retry for any order
//    the market refused);
//  - every amount is derived from hello.caps / hello.fees, never hard-coded
//    to this contest's numbers, and buys respect weightRoom() and the
//    minimum notional;
//  - max_slippage_bps is a sane 500 rather than wide open: a fill more than
//    5% from the decision close is a gap we would rather skip and retry on
//    the next bar than chase;
//  - fully deterministic: no clock, no environment, no randomness. The same
//    bars always produce the same orders, byte for byte.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12; // bars of history for momentum, SMA and volatility
const REBALANCE_EVERY = 12; // bars between rotations
const MAX_HOLDINGS = 4; // 4 x 25% weight cap = a fully invested book
const MAX_SLIPPAGE_BPS = 500;
const WORK_BARS = 3; // bars working toward a fresh target: sell, buy, one retry

/** Close prices as plain numbers (USDC per unit), oldest first, per symbol. */
const closes = new Map<string, number[]>();
/** Target weight per symbol as a fraction of equity; absent means zero. */
let target = new Map<string, number>();
/** Bars left to work toward `target` before leaving the book to drift. */
let workLeft = 0;
/** Whether the opening equal-weight book has been decided. */
let opened = false;

function recordCloses(state: BarsState): void {
  for (const { symbol, price_scale } of state.hello.symbols) {
    const close = state.close(symbol);
    if (close === null) continue;
    const series = closes.get(symbol) ?? [];
    series.push(Number(close) / 10 ** price_scale);
    closes.set(symbol, series);
  }
}

/**
 * Volatility-adjusted momentum for one symbol, or null when it fails the
 * trend test (non-positive 12-bar return, or close at/below its 12-bar SMA)
 * or lacks the history to judge.
 */
function momentumScore(symbol: string): number | null {
  const series = closes.get(symbol);
  if (!series || series.length < LOOKBACK + 1) return null;
  const window = series.slice(-(LOOKBACK + 1));
  const now = window[LOOKBACK]!;
  const then = window[0]!;
  if (now <= then) return null;
  const sma = window.slice(1).reduce((a, b) => a + b, 0) / LOOKBACK;
  if (now <= sma) return null;
  const logReturn = Math.log(now / then);
  const hourly: number[] = [];
  for (let i = 1; i <= LOOKBACK; i++) hourly.push(Math.log(window[i]! / window[i - 1]!));
  const mean = hourly.reduce((a, b) => a + b, 0) / LOOKBACK;
  const variance = hourly.reduce((a, r) => a + (r - mean) ** 2, 0) / LOOKBACK;
  const vol = Math.sqrt(variance);
  // A perfectly smooth climb has vol ~ 0; floor it so the score stays finite
  // and such a name simply ranks first, as it should.
  return logReturn / Math.max(vol, 1e-6);
}

/** The rotation target: top trend-passing symbols, equally weighted. */
function rotationTarget(state: BarsState): Map<string, number> {
  const scored: { symbol: string; score: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const score = momentumScore(symbol);
    if (score !== null) scored.push({ symbol, score });
  }
  // Stable sort: exact ties keep universe order, so this is deterministic.
  scored.sort((a, b) => b.score - a.score);
  const picks = scored.slice(0, MAX_HOLDINGS);
  const weightCap = state.hello.caps.max_weight_bps / 10_000;
  const weight = picks.length === 0 ? 0 : Math.min(weightCap, 1 / picks.length);
  return new Map(picks.map((p) => [p.symbol, weight]));
}

/** Opening target: equal weight in every priced symbol, like buy-and-hold. */
function openingTarget(state: BarsState): Map<string, number> {
  const priced = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
  const weightCap = state.hello.caps.max_weight_bps / 10_000;
  const weight = priced.length === 0 ? 0 : Math.min(weightCap, 1 / priced.length);
  return new Map(priced.map((s) => [s, weight]));
}

/**
 * Orders that move the book toward `target`: sell every overweight position
 * down to its target value, then spend available cash on underweight names.
 * Deviations under 0.3% of equity are dust and left alone.
 */
function ordersTowardTarget(state: BarsState): OrderInput[] {
  const orders: OrderInput[] = [];
  const equity = Number(state.equity);
  const tolerance = equity * 0.003;
  const minNotional = Number(state.hello.fees.min_notional_quote_units);

  for (const [symbol, position] of state.positions) {
    const value = Number(state.value(symbol, position.qty));
    const desired = (target.get(symbol) ?? 0) * equity;
    const excess = value - desired;
    if (excess <= tolerance) continue;
    // Sell the excess fraction of the holding; a zero target sells it all.
    const qty = desired <= 0 ? position.qty : (position.qty * BigInt(Math.floor(excess))) / BigInt(Math.max(1, Math.floor(value)));
    if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }

  let cash = Number(state.cash);
  for (const [symbol, weight] of target) {
    const held = state.positions.get(symbol);
    const value = held ? Number(state.value(symbol, held.qty)) : 0;
    const shortfall = weight * equity - value;
    if (shortfall <= tolerance) continue;
    // Keep a fee buffer: the notional is spent fee-included, and the fill
    // price can move against us within the slippage bound.
    const spend = Math.min(shortfall, cash * 0.995, Number(state.weightRoom(symbol)));
    const notional = BigInt(Math.floor(spend));
    if (notional < BigInt(minNotional) || notional <= 0n) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cash -= spend;
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

await runBars({
  onBatch(state, batch) {
    recordCloses(state);
    if (state.warmingUp) return [];
    const tradableBar = batch.seq - state.warmupBars;
    const haveHistory = [...closes.values()].some((s) => s.length >= LOOKBACK + 1);

    if (!opened) {
      opened = true;
      // With a long warm-up the trend test can run immediately; without one,
      // open equal-weighted and let the first rotation sort it out.
      target = haveHistory ? rotationTarget(state) : openingTarget(state);
      workLeft = WORK_BARS;
    } else if (tradableBar > 0 && tradableBar % REBALANCE_EVERY === 0 && haveHistory) {
      target = rotationTarget(state);
      workLeft = WORK_BARS;
    }

    if (workLeft <= 0) return [];
    workLeft--;
    return ordersTowardTarget(state);
  },
});
