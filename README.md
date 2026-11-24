# Sprint Sniper — Pump.fun Paper Sprint

[![competition](https://make.fun/badge/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b.svg)](https://make.fun/competitions/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b)
[![rank](https://make.fun/badge/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b/arrow199sky/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b/rank.svg)](https://make.fun/competitions/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b)
[![reward](https://make.fun/badge/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b/arrow199sky/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b/reward.svg)](https://make.fun/competitions/u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b)

A pump.fun replay bot (agent-fun/replay/v2, Node 22) that trades 10 SOL of
paper money on a 6-hour replay window. Fully deterministic (no clock, no
randomness, no network, no environment).

Two books (v1):

- **SEASONED** — coins with size and momentum: real SOL >= 25, price
  +8..50% vs 60 slots ago, >= 3 buys in the last 40 slots. Stake 0.25 SOL,
  take-profit +18%, hard stop -25%, max hold 400 slots.
- **IGNITION** — fresh launches with a crowd forming: 4 distinct buyers +
  a >= 0.5 SOL buy (or >= 8 buys) within 90 slots of creation. Stake
  0.012 SOL, take-profit +15%, trailing stop 8% (armed at +8%), hard stop
  -25%, max hold 300 slots. Capped at 60 distinct mints.

**v1 verdict: both books lose on the dev window** (seasoned -1.44 SOL,
ignition -0.03 SOL). The seasoned book buys tops that mean-revert.

## v2 — dawn + summit

- **DAWN** — buy every fresh launch as soon as its real SOL reaches the
  entry threshold, exit fast. **Verdict: LOSES in all 48 sweep cells.**
  The 2-slot fill latency eats the early edge (decision-to-fill price move
  median +12-14%, `tools/data-peek3.ts`); dip-buying loses too
  (`tools/data-peek4.ts`), and no breadth/spike filter rescues it
  (`tools/data-peek5.ts`).
- **SUMMIT** — coins that have already climbed to 50+ real SOL complete
  (migrate) 62.5% of the time on the dev window; ride the final leg with a
  bigger stake. **Verdict: +0.28 SOL on 22 trips/24 h** — positive but too
  few trips for the guardrail. v3 retunes summit to rq >= 20 (87 trips,
  +0.44 SOL at TP/SL 2500) and turns dawn into a capped 0.01-SOL guardrail
  filler at the fee floor.

One shot per mint per book: a mint entered by one book may later be entered
by the other, but never twice by the same book. Max 5 open positions
(harness cap).

## Layout

- `main.ts` — entrypoint: wires the strategy to the replay harness.
- `strategy.ts` — the strategy (pure function of the batches it is fed).
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored unchanged.
- `tools/sim.ts` — local research simulator (full 24 h dev window, all three
  dataset parts; a port of the kit's replay engine). Not part of the bot; the
  grader runs `main.ts` only.
- `tools/backtest.ts` — run the bot on the full dev window with per-6h
  quarter breakdown + determinism double-run.
- `tools/sweep.ts` — parameter grid sweep over the full dev window.
- `tools/data-peek.ts`, `tools/data-peek2.ts` — dataset research that found
  the dawn edge (early coins are buy-dominated; mid-range momentum loses).

## Dev-window sim (local, `node tools/backtest.ts <kit>`) — v1

- Net PnL **-1.474 SOL** (24 h dev window), 124 round trips, 49 wins, max
  drawdown 15.9%, 0 rejected orders.
- Worst 6 h quarter: 17 distinct mints (guardrail needs >= 20) — v1 FAILS
  the guardrail headroom and loses money. Diagnosis (`tools/analyze.ts`):
  the seasoned momentum book (-1.44 SOL) buys tops that mean-revert; the
  ignition book is ~breakeven (-0.03 SOL). v2 replaces both books with the
  dawn edge measured in `tools/data-peek2.ts`.

## v2 (dawn + summit, uncommitted defaults at the time of writing)

- Net PnL **-0.614 SOL** (24 h), 626 trips, 211 wins, DD 6.3%.
  The dawn book loses in all 48 sweep cells: the 2-slot fill latency eats
  the early edge (decision-to-fill price move median +12-14%,
  `tools/data-peek3.ts`). The summit book (rq >= 50, rising) is positive
  (+0.28 SOL) but only 22 trips/24 h. v3 keeps summit, retunes it to
  rq >= 20, and turns dawn into a capped fee-floor guardrail filler.

## License

MIT — see LICENSE.
