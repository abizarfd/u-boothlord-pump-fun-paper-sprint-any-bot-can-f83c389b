// Data peek 3: does the dawn edge survive the harness's 2-slot fill latency?
// Entry price = price at the first trade at slot >= crossing slot + 2 (the
// fill proxy), then the TP +10% / SL -15% race over H slots from THAT price.
// Also reports the average price move from decision to fill.

import { loadDataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/data-peek3.ts <kit dir>');
  process.exit(2);
}
const ds = loadDataset(kit);

interface Coin {
  mint: string;
  createdSlot: number;
  path: { slot: number; rq: number; price: number }[];
}
const coins = new Map<string, Coin>();
for (const b of ds.batches) {
  for (const e of b.events) {
    if (e.event === 'CreateEvent') {
      coins.set(e.mint, {
        mint: e.mint,
        createdSlot: e.slot,
        path: [
          {
            slot: e.slot,
            rq: 0,
            price: Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves)),
          },
        ],
      });
    } else if (e.event === 'TradeEvent') {
      const c = coins.get(e.mint);
      if (c === undefined) continue;
      c.path.push({
        slot: e.slot,
        rq: Number(BigInt(e.real_quote_reserves)) / 1e9,
        price: Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves)),
      });
    }
  }
}
const all = [...coins.values()];

for (const R of [1, 2, 5]) {
  // Decision price vs fill price (+2 slots).
  const lags: number[] = [];
  for (const c of all) {
    const at = c.path.findIndex((p) => p.rq >= R);
    if (at < 0) continue;
    const entry = c.path[at]!;
    const fill = c.path.find((p) => p.slot >= entry.slot + 2);
    if (fill !== undefined) lags.push(fill.price / entry.price - 1);
  }
  lags.sort((a, b) => a - b);
  const med = lags.length ? lags[Math.floor(lags.length / 2)]! : 0;
  console.log(
    `R>=${R}: decision->fill(+2 slots) price move: n=${lags.length} median ${(100 * med).toFixed(2)}% p25 ${(100 * lags[Math.floor(lags.length * 0.25)]!).toFixed(2)}% p75 ${(100 * lags[Math.floor(lags.length * 0.75)]!).toFixed(2)}%`,
  );
  for (const H of [30, 60]) {
    let n = 0;
    let tpFirst = 0;
    let slFirst = 0;
    let neither = 0;
    let neitherPnl = 0;
    for (const c of all) {
      const at = c.path.findIndex((p) => p.rq >= R);
      if (at < 0) continue;
      const entry = c.path[at]!;
      const fi = c.path.findIndex((p) => p.slot >= entry.slot + 2);
      if (fi < 0) continue;
      const fillPrice = c.path[fi]!.price;
      const fillSlot = c.path[fi]!.slot;
      n++;
      let tpHit = false;
      let slHit = false;
      let last = fillPrice;
      for (let i = fi; i < c.path.length; i++) {
        const p = c.path[i]!;
        if (p.slot > fillSlot + H) break;
        last = p.price;
        if (!tpHit && !slHit) {
          if (p.price >= fillPrice * 1.1) tpHit = true;
          else if (p.price <= fillPrice * 0.85) slHit = true;
        }
      }
      if (tpHit) tpFirst++;
      else if (slHit) slFirst++;
      else {
        neither++;
        neitherPnl += last / fillPrice - 1;
      }
    }
    console.log(
      `  R>=${R} H=${H} (from FILL price): n=${n} TP-first ${tpFirst} (${((100 * tpFirst) / n).toFixed(1)}%) SL-first ${slFirst} (${((100 * slFirst) / n).toFixed(1)}%) neither ${neither} avg close ${(100 * (neither ? neitherPnl / neither : 0)).toFixed(1)}%`,
    );
  }
}
