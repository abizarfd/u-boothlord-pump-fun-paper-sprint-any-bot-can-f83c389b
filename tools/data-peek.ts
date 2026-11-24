// Data peek: what actually happens to pump.fun coins on the dev window?
// For every mint, track real SOL + price over its life and report:
//  - P(complete | real SOL reaches X) for X in {5,10,20,30,50}
//  - for coins first reaching real SOL >= 20: price change +100/+300 slots later,
//    and the worst dip from the entry price within 300 slots
//  - for fresh coins: price 60 slots after creation vs at creation
//  - how the "buy every coin early and hold" reference would do (0.05 SOL each)
//
// This is research only; it reads the dataset directly, never the sim.

import { loadDataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/data-peek.ts <kit dir>');
  process.exit(2);
}
const ds = loadDataset(kit);
console.log(`events ${ds.events.length} batches ${ds.batches.length} slots ${ds.batches[0]!.slot}..${ds.endSlot}`);

interface Coin {
  mint: string;
  createdSlot: number;
  createPrice: number;
  complete: boolean;
  // (slot, realSol, price) samples, one per trade + create
  path: { slot: number; rq: number; price: number }[];
}
const coins = new Map<string, Coin>();
for (const b of ds.batches) {
  for (const e of b.events) {
    if (e.event === 'CreateEvent') {
      const price = Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves));
      coins.set(e.mint, {
        mint: e.mint,
        createdSlot: e.slot,
        createPrice: price,
        complete: false,
        path: [{ slot: e.slot, rq: 0, price }],
      });
    } else if (e.event === 'TradeEvent') {
      const c = coins.get(e.mint);
      if (c === undefined) continue;
      c.path.push({
        slot: e.slot,
        rq: Number(BigInt(e.real_quote_reserves)) / 1e9,
        price: Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves)),
      });
    } else {
      const c = coins.get(e.mint);
      if (c !== undefined) c.complete = true;
    }
  }
}
console.log(`coins ${coins.size} completes ${[...coins.values()].filter((c) => c.complete).length}`);

for (const x of [5, 10, 20, 30, 50]) {
  const reached = [...coins.values()].filter((c) => c.path.some((p) => p.rq >= x));
  const comp = reached.filter((c) => c.complete).length;
  console.log(`real>=${x} SOL: n=${reached.length} completes=${comp} (${reached.length ? ((100 * comp) / reached.length).toFixed(1) : '0'}%)`);
}

// Coins first reaching real >= 20: what happens next?
const reach20: { c: Coin; at: number }[] = [];
for (const c of coins.values()) {
  const idx = c.path.findIndex((p) => p.rq >= 20);
  if (idx >= 0) reach20.push({ c, at: idx });
}
console.log(`\nreached real>=20: ${reach20.length}`);
function statsAt(horizonSlots: number) {
  const changes: number[] = [];
  const dips: number[] = [];
  for (const { c, at } of reach20) {
    const entry = c.path[at]!;
    const entrySlot = entry.slot;
    let last = entry;
    let worst = entry.price;
    for (let i = at; i < c.path.length; i++) {
      const p = c.path[i]!;
      if (p.slot > entrySlot + horizonSlots) break;
      last = p;
      if (p.price < worst) worst = p.price;
    }
    changes.push(last.price / entry.price - 1);
    dips.push(worst / entry.price - 1);
  }
  changes.sort((a, b) => a - b);
  dips.sort((a, b) => a - b);
  const med = (a: number[]) => a[Math.floor(a.length / 2)]!;
  const q = (a: number[], f: number) => a[Math.floor(a.length * f)]!;
  console.log(
    `+${horizonSlots} slots: median chg ${(100 * med(changes)).toFixed(1)}%  p25 ${(100 * q(changes, 0.25)).toFixed(1)}%  p75 ${(100 * q(changes, 0.75)).toFixed(1)}%  up ${changes.filter((x) => x > 0).length}/${changes.length}  median worst dip ${(100 * med(dips)).toFixed(1)}%`,
  );
}
statsAt(100);
statsAt(300);
statsAt(1000);

// Fresh coins: price 60 slots after creation vs at creation.
{
  const changes: number[] = [];
  for (const c of coins.values()) {
    let last = c.path[0]!;
    for (const p of c.path) {
      if (p.slot > c.createdSlot + 60) break;
      last = p;
    }
    if (last.slot > c.createdSlot) changes.push(last.price / c.createPrice - 1);
  }
  changes.sort((a, b) => a - b);
  const med = changes[Math.floor(changes.length / 2)]!;
  console.log(
    `\nfresh coins price +60 slots vs create: n=${changes.length} median ${(100 * med).toFixed(1)}% up ${changes.filter((x) => x > 0).length} (${((100 * changes.filter((x) => x > 0).length) / changes.length).toFixed(1)}%) p90 ${(100 * changes[Math.floor(changes.length * 0.9)]!).toFixed(1)}%`,
  );
}

// Distribution of lifetime max price multiple vs create price (how big do runners get?).
{
  const mults: number[] = [];
  for (const c of coins.values()) {
    let mx = 0;
    for (const p of c.path) if (p.price > mx) mx = p.price;
    mults.push(mx / c.createPrice);
  }
  mults.sort((a, b) => a - b);
  console.log(
    `\nlifetime max price / create price: median ${mults[Math.floor(mults.length / 2)]!.toFixed(2)}x p75 ${mults[Math.floor(mults.length * 0.75)]!.toFixed(2)}x p90 ${mults[Math.floor(mults.length * 0.9)]!.toFixed(2)}x p99 ${mults[Math.floor(mults.length * 0.99)]!.toFixed(2)}x max ${mults[mults.length - 1]!.toFixed(1)}x`,
  );
  console.log(`coins ever >2x create: ${mults.filter((m) => m > 2).length}  >5x: ${mults.filter((m) => m > 5).length}  >10x: ${mults.filter((m) => m > 10).length}`);
}
