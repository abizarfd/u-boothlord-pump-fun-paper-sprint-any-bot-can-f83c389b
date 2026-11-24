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
  few trips for the guardrail.

## v3 (current) — paced dawn filler + seasoned summit

- **DAWN (filler)** — 0.01 SOL per trade (the guardrail floor), TP +4% /
  SL -10% / hold 15 slots, paced to one entry per 2,500 slots so it spreads
  across the window instead of front-loading. Bleed is almost exactly the
  fee floor (~0.00008 SOL per trip): **-0.0098 SOL over 128 trips/24 h**.
- **SUMMIT (PnL)** — real SOL >= 20, coin age >= 120 slots (the seasoning
  filter: coins still rising two minutes after creation are a different
  animal from one-leg spikes), price +5% over 60 slots, >= 2 buys/40 slots.
  Stake 0.25 SOL, TP +25% / SL -25% / hold 300 slots. **+0.469 SOL over
  85 trips/24 h**, carried by a few gap-up winners (best +0.253 SOL).
  Neighbouring TP/SL cells (2000-2500 / 2500-3000) are all positive; the
  age-120 peak is sharp (60: -0.65, 90: -0.34, 150: -0.08, 200: -1.45),
  so the summit edge is honestly thin and noisy — it is played as a
  positive-skew lottery, not a reliable edge.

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
- `tools/analyze.ts` — per-book diagnosis (which book makes/loses money).
- `tools/smoke.ts` — feed main.ts the wire protocol over stdin, check it
  answers every batch and exits 0.
- `tools/data-peek*.ts` — dataset research: the dawn edge and why the 2-slot
  latency eats it (peek3), why dip-buying loses (peek4), breadth/spike
  filters (peek5).

## Dev-window sim (local, `node tools/backtest.ts <kit>`) — v1

- Net PnL **-1.474 SOL** (24 h dev window), 124 round trips, 49 wins, max
  drawdown 15.9%, 0 rejected orders.
- Worst 6 h quarter: 17 distinct mints (guardrail needs >= 20) — v1 FAILS
  the guardrail headroom and loses money. Diagnosis (`tools/analyze.ts`):
  the seasoned momentum book (-1.44 SOL) buys tops that mean-revert; the
  ignition book is ~breakeven (-0.03 SOL). v2 replaces both books with the
  dawn edge measured in `tools/data-peek2.ts`.

## v2 (dawn + summit)

- Net PnL **-0.614 SOL** (24 h), 626 trips, 211 wins, DD 6.3%.
  The dawn book loses in all 48 sweep cells: the 2-slot fill latency eats
  the early edge (decision-to-fill price move median +12-14%,
  `tools/data-peek3.ts`). The summit book (rq >= 50, rising) is positive
  (+0.28 SOL) but only 22 trips/24 h. v3 keeps summit, retunes it to
  rq >= 20, and turns dawn into a capped fee-floor guardrail filler.

## v3 (current) — `node tools/backtest.ts <kit>`

- Net PnL **+0.459 SOL** (24 h dev window), 213 round trips, 87 wins,
  194 distinct mints, max drawdown **8.1%**, 0 rejected orders, 11 failed
  txs (2% draw, as designed).
- Worst 6 h quarter: **44 distinct mints** (guardrail needs >= 20) ✓,
  per-quarter PnL +0.342 / +0.281 / +0.030 / -0.193 SOL (3 of 4 positive).
- Determinism: two runs byte-identical net PnL, fills and coins.
- At 2x fees: -0.380 SOL — the edge is thin; at the competition's stated
  fees it is positive.

## License

MIT — see LICENSE.
