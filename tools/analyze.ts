// Per-book diagnosis: which book makes/loses money, and why exits fire.
//
//   node tools/analyze.ts <kit dir> [params json]
//
// Joins the strategy's buy/sell decision log with the sim's round trips.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const COMP = 'u-boothlord-pump-fun-paper-sprint-any-bot-can-f83c389b';
const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/analyze.ts <kit dir> [params json]');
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

const buys: { mint: string; book: string; slot: number; stake: bigint }[] = [];
const sells: { mint: string; book: string; slot: number; reason: string }[] = [];
const r = simulate(
  ds,
  hello,
  createStrategy(params, {
    onBuy: (i) => buys.push({ mint: i.mint, book: i.book, slot: i.slot, stake: i.stakeLamports }),
    onSell: (i) => sells.push({ mint: i.mint, book: i.book, slot: i.slot, reason: i.reason }),
  }),
);
console.log(`net ${sol(r.netPnl)} SOL fills ${r.fills} coins ${r.mints} trips ${r.trips.length}`);

// Join trips to buys by mint + open slot (buy decided 2 slots before fill;
// trips open at the fill slot, so allow open in [buy.slot, buy.slot + 3]).
const buyByMint = new Map<string, { book: string; slot: number; stake: bigint }[]>();
for (const b of buys) {
  const arr = buyByMint.get(b.mint) ?? [];
  arr.push(b);
  buyByMint.set(b.mint, arr);
}
type Row = { book: string; pnl: bigint; hold: number; stake: bigint };
const rows: Row[] = [];
for (const t of r.trips) {
  const cands = (buyByMint.get(t.mint) ?? []).filter((b) => b.slot <= t.open && t.open - b.slot <= 3);
  const buy = cands[cands.length - 1];
  rows.push({
    book: buy?.book ?? '?',
    pnl: t.pnl,
    hold: t.close - t.open,
    stake: buy?.stake ?? 0n,
  });
}
for (const book of ['seasoned', 'ignition', '?']) {
  const rs = rows.filter((x) => x.book === book);
  if (rs.length === 0) continue;
  const pnl = rs.reduce((a, x) => a + x.pnl, 0n);
  const wins = rs.filter((x) => x.pnl > 0n).length;
  const avgHold = rs.reduce((a, x) => a + x.hold, 0) / rs.length;
  const big = [...rs].sort((a, b) => (a.pnl < b.pnl ? 1 : -1)).slice(0, 5);
  console.log(
    `${book}: n=${rs.length} wins=${wins} pnl=${sol(pnl)} avgHold=${avgHold.toFixed(0)} slots avgPnl=${sol(pnl / BigInt(rs.length))}`,
  );
  console.log(`  best: ${big.map((x) => sol(x.pnl)).join(', ')}`);
  const worst = [...rs].sort((a, b) => (a.pnl > b.pnl ? 1 : -1)).slice(0, 5);
  console.log(`  worst: ${worst.map((x) => sol(x.pnl)).join(', ')}`);
}
const reasonCount = new Map<string, number>();
for (const s of sells) reasonCount.set(s.reason, (reasonCount.get(s.reason) ?? 0) + 1);
console.log('exit reasons:', JSON.stringify(Object.fromEntries(reasonCount)));
// Buys that never became trips (failed/rejected/force-closed without trip record).
console.log(`buys decided: ${buys.length} (${buys.filter((b) => b.book === 'seasoned').length} seasoned, ${buys.filter((b) => b.book === 'ignition').length} ignition)`);
// Hold-time histogram for ignition trips.
const ig = rows.filter((x) => x.book === 'ignition');
if (ig.length > 0) {
  const buckets = [0, 10, 30, 100, 300, 1e9];
  const hist = buckets
    .slice(0, -1)
    .map((lo, i) => {
      const hi = buckets[i + 1]!;
      const n = ig.filter((x) => x.hold >= lo && x.hold < hi).length;
      const pnl = ig.filter((x) => x.hold >= lo && x.hold < hi).reduce((a, x) => a + x.pnl, 0n);
      return `${lo}-${hi === 1e9 ? '+' : hi}: n=${n} pnl=${sol(pnl)}`;
    })
    .join(' | ');
  console.log('ignition hold histogram:', hist);
}
