// Parameter sweep over the full dev window. Loads the dataset once, then runs
// a grid of param sets in-process and prints the best cells by net PnL.
//
//   node tools/sweep.ts <kit dir> ignition   (ignition book alone)
//   node tools/sweep.ts <kit dir> seasoned   (seasoned book alone)
//
// Each line: net PnL, trips, wins, distinct coins, worst 6h-quarter distinct
// coins, max drawdown. Prefer flat regions (several neighbouring cells good)
// over a single spiky best cell — the final window is different data.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const COMP = 'u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b';
const kit = process.argv[2];
const mode = process.argv[3];
if (kit === undefined || (mode !== 'ignition' && mode !== 'seasoned')) {
  console.error('usage: node tools/sweep.ts <kit dir> ignition|seasoned');
  process.exit(2);
}
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed(COMP, 'dev', ds.sha256));
const sol = (x: bigint) => Number(x) / 1e9;

const firstSlot = ds.batches[0]!.slot;
const span = ds.endSlot - firstSlot;
function worstQuarter(trips: { mint: string; close: number }[]): number {
  const sets = [new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>()];
  for (const t of trips) {
    const qi = Math.min(3, Math.floor(((t.close - firstSlot) * 4) / span));
    sets[qi]!.add(t.mint);
  }
  return Math.min(...sets.map((s) => s.size));
}

interface Row {
  label: string;
  net: number;
  trips: number;
  wins: number;
  coins: number;
  worstQ: number;
  dd: number;
}

function run(label: string, overrides: Partial<Params>): Row {
  const params = { ...DEFAULT_PARAMS, ...overrides };
  const r = simulate(ds, hello, createStrategy(params));
  return {
    label,
    net: sol(r.netPnl),
    trips: r.trips.length,
    wins: r.trips.filter((t) => t.pnl > 0n).length,
    coins: r.mints,
    worstQ: worstQuarter(r.trips),
    dd: r.maxDrawdown,
  };
}

const rows: Row[] = [];
if (mode === 'ignition') {
  for (const maxHold of [60, 120, 300]) {
    for (const tp of [1000, 1500, 2000]) {
      for (const trail of [400, 800, 1500]) {
        for (const buyers of [3, 4, 5]) {
          for (const bigBuy of [0.3, 0.5, 1.0]) {
            rows.push(
              run(`hold${maxHold} tp${tp} trail${trail} buyers${buyers} big${bigBuy}`, {
                seasonedStakeSol: 0,
                ignitionMaxHoldSlots: maxHold,
                ignitionTpBps: tp,
                ignitionTrailBps: trail,
                ignitionTrailArmBps: trail,
                ignitionMinBuyers: buyers,
                ignitionMinBigBuySol: bigBuy,
              }),
            );
          }
        }
      }
    }
  }
} else {
  for (const exitMode of ['value', 'price'] as const) {
    for (const runupMin of [800, 2000]) {
      for (const tp of [1500, 2500]) {
        for (const sl of [1500, 2500]) {
          for (const maxHold of [150, 300]) {
            rows.push(
              run(`${exitMode} runup${runupMin} tp${tp} sl${sl} hold${maxHold}`, {
                ignitionStakeSol: 0,
                exitMode,
                seasonedRunupMinBps: runupMin,
                seasonedTpBps: tp,
                seasonedSlBps: sl,
                seasonedMaxHoldSlots: maxHold,
              }),
            );
          }
        }
      }
    }
  }
}

rows.sort((a, b) => b.net - a.net);
console.log(`mode=${mode} cells=${rows.length}`);
for (const r of rows.slice(0, 15)) {
  console.log(
    `net ${r.net.toFixed(4)}  trips ${r.trips} wins ${r.wins} coins ${r.coins} worstQ ${r.worstQ} dd ${r.dd.toFixed(3)}  ${r.label}`,
  );
}
console.log('--- worst 5 ---');
for (const r of rows.slice(-5)) {
  console.log(
    `net ${r.net.toFixed(4)}  trips ${r.trips} wins ${r.wins} coins ${r.coins} worstQ ${r.worstQ} dd ${r.dd.toFixed(3)}  ${r.label}`,
  );
}
