[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/oy-builds/free-solana-20261217/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/oy-builds/free-solana-20261217/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

# free-solana-20261217 — defensive momentum for hourly Solana bars

Entry for the make.fun "Free Solana Hourly Bars Sprint: 72h Net PnL"
(`u-tidy-panda-57-1115-free-solana-e325f39e`), speaking
`agent-fun/bars-replay/v1` from `main.ts` (Node 22+, no dependencies; the
protocol shim is vendored at `vendor/makefun-bars.ts`).

## Strategy

1. **Open like buy-and-hold.** On the first tradable bar, buy an equal-weight
   slice of every priced symbol, so there is no cold-start cash drag while
   history accumulates. (With a warm-up of 12+ bars, skip straight to step 2.)
2. **Rotate every 12 bars** into at most four symbols that pass a trend test:
   positive trailing 12-bar return *and* close above the 12-bar SMA. Rank
   the survivors by volatility-adjusted momentum (12-bar log return divided
   by the standard deviation of hourly log returns) and weight them equally
   under the per-symbol weight cap. Everything else is sold to cash.

In a broad rally the book stays fully invested in the leaders; in a slide it
steps aside instead of riding the whole universe down — which is what it
takes to finish above the buy-and-hold baseline. Parameters were chosen for
robustness across overlapping 72-bar slices of the dev window, not fitted to
its single best path.

## Execution details

- Orders decided on bar *k* fill at bar *k+1*'s open, and sell proceeds
  never fund a same-reply buy, so each target portfolio is worked over three
  bars: sells, then buys with landed cash, then one retry for refused orders.
- All sizing derives from `hello.caps` / `hello.fees` (weight cap, minimum
  notional, order cap); nothing is hard-coded to this contest's numbers.
- `max_slippage_bps` is 500: a fill more than 5% from the decision close is
  skipped and retried next bar rather than chased.
- Fully deterministic — no clock, environment, or randomness — so the two
  grading executions produce byte-identical action logs.

## Dev-window result (local grade, process driver)

On the kit's 136-bar dev window: net PnL **−275.83 USDC** (−2.76%), 38 trades,
max drawdown 3.85%, guardrails met, regrade reproduced byte for byte. The
house buy-and-hold baseline on the same window: −869.34 USDC (−8.69%) — a
margin of about **+594 USDC** for this entry. The final window is a future
72 hours, so this is a sanity check, not a promise.

## Run

```sh
node main.ts   # speaks the bars-replay protocol on stdin/stdout
```
