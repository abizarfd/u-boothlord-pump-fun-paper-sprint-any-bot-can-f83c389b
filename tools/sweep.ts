// Parameter sweep over the full dev window. Loads the dataset once, then runs
// a grid of param sets in-process and prints the best cells by net PnL.
//
//   node tools/sweep.ts <kit dir> dawn     (dawn book alone)
//   node tools/sweep.ts <kit dir> summit   (summit book alone)
//
// Each line: net PnL, trips, wins, distinct coins, worst 6h-quarter distinct
// coins, max drawdown. Prefer flat regions (several neighbouring cells good)
// over a single spiky best cell — the final window is different data.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const COMP = 'u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b';
const kit = process.argv[2];
const mode = process.argv[3];
if (kit === undefined || (mode !== 'dawn' && mode !== 'summit')) {
  console.error('usage: node tools/sweep.ts <kit dir> dawn|summit');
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
if (mode === 'dawn') {
  for (const minReal of [1, 2, 5]) {
    for (const stake of [0.02, 0.05]) {
      for (const tp of [600, 1000]) {
        for (const sl of [1500, 2500]) {
          for (const hold of [30, 60]) {
            rows.push(
              run(`minReal${minReal} stake${stake} tp${tp} sl${sl} hold${hold}`, {
                summitStakeSol: 0,
                dawnMinRealSol: minReal,
                dawnStakeSol: stake,
                dawnTpBps: tp,
                dawnSlBps: sl,
                dawnMaxHoldSlots: hold,
              }),
            );
          }
        }
      }
    }
  }
} else {
  for (const tp of [2000, 2500, 3000]) {
    for (const sl of [1500, 2000, 3000]) {
      for (const hold of [300, 600]) {
        for (const minRise of [0, 500]) {
          rows.push(
            run(`tp${tp} sl${sl} hold${hold} minRise${minRise}`, {
              dawnStakeSol: 0,
              summitTpBps: tp,
              summitSlBps: sl,
              summitMaxHoldSlots: hold,
              summitMinRiseBps: minRise,
            }),
          );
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
