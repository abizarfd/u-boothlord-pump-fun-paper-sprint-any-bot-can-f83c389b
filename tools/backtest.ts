// Offline backtest of strategy.ts on the kit's FULL dev window (all 3 dataset
// parts, ~24 h) with the local engine port in tools/sim.ts.
//
//   node tools/backtest.ts <kit dir> ['{"seasonedTpBps":2000}'] [--trips]
//
// Prints net PnL, fills, coins, drawdown, reject reasons, the same run without
// failed txs and at 2x fees, a determinism double-run, and a per-6h-quarter
// breakdown of round trips (the final window is 6 h, so a quarter is the
// closest proxy for trigger frequency and guardrail headroom there).

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const COMP = 'u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips]');
  process.exit(2);
}
const overrides =
  process.argv[3] !== undefined && process.argv[3].startsWith('{')
    ? (JSON.parse(process.argv[3]) as Partial<Params>)
    : {};
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed(COMP, 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);

const r = simulate(ds, hello, createStrategy(params));
console.log(
  `net ${sol(r.netPnl)} SOL  fills ${r.fills}  coins ${r.mints}  trips ${r.trips.length}  wins ${r.trips.filter((t) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(4)}  rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}`,
);
const r2 = simulate(ds, hello, createStrategy(params));
console.log(
  `determinism: run2 net ${sol(r2.netPnl)} SOL fills ${r2.fills} coins ${r2.mints} — ${r2.netPnl === r.netPnl && r2.fills === r.fills ? 'IDENTICAL' : 'MISMATCH!'}`,
);
const noFail = simulate(ds, hello, createStrategy(params), { failKey: null });
const twoX = simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n });
console.log(`without failed txs ${sol(noFail.netPnl)}  at 2x fees ${sol(twoX.netPnl)}`);

// Per-6h-quarter breakdown: bucket trips by close slot. The dev window spans
// slots [first, last]; quarters are equal slot ranges.
const firstSlot = ds.batches[0]!.slot;
const lastSlot = ds.endSlot;
const span = lastSlot - firstSlot;
const quarters = [0, 1, 2, 3].map((q) => ({
  q: q + 1,
  lo: firstSlot + Math.floor((span * q) / 4),
  hi: firstSlot + Math.floor((span * (q + 1)) / 4),
  trips: 0,
  wins: 0,
  pnl: 0n,
  mints: new Set<string>(),
}));
for (const t of r.trips) {
  const qi = Math.min(3, Math.floor(((t.close - firstSlot) * 4) / span));
  const bucket = quarters[qi]!;
  bucket.trips++;
  if (t.pnl > 0n) bucket.wins++;
  bucket.pnl += t.pnl;
  bucket.mints.add(t.mint);
}
for (const b of quarters) {
  console.log(
    `Q${b.q} slots ${b.lo}-${b.hi}: trips ${b.trips} wins ${b.wins} distinct ${b.mints.size} pnl ${sol(b.pnl)} SOL`,
  );
}
const worstCoins = quarters.reduce((m, b) => Math.min(m, b.mints.size), Infinity);
console.log(`worst-quarter distinct mints: ${worstCoins} (guardrail needs >= 20)`);
if (process.argv.includes('--trips')) {
  for (const t of r.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl));
}
