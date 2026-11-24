// Data peek 2: the early-buy edge, measured precisely.
// For each mint, find the first slot where real SOL >= R (R in 0.5/1/2/5) and
// measure the price path from THAT entry price over the next 30/60/120 slots:
//   - max multiple, min multiple, close multiple
//   - P(max >= +10% before min <= -15%) — a TP-first vs SL-first race
//   - P(max >= +15%), P(close +60 >= +5%)
// Also: how many coins reach R within W slots of creation (entry-rate proxy).

import { loadDataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/data-peek2.ts <kit dir>');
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
console.log(`coins ${all.length}`);

for (const R of [0.5, 1, 2, 5]) {
  for (const H of [30, 60, 120]) {
    let n = 0;
    let tpFirst = 0; // max >= +10% before min <= -15%
    let slFirst = 0;
    let max10 = 0;
    let max15 = 0;
    let closeUp5 = 0;
    let medClose = 0;
    const closes: number[] = [];
    let enteredWithin60 = 0;
    for (const c of all) {
      const at = c.path.findIndex((p) => p.rq >= R);
      if (at < 0) continue;
      const entry = c.path[at]!;
      if (entry.slot - c.createdSlot <= 60) enteredWithin60++;
      n++;
      let mx = entry.price;
      let mn = entry.price;
      let last = entry.price;
      let tpHit = false;
      let slHit = false;
      for (let i = at; i < c.path.length; i++) {
        const p = c.path[i]!;
        if (p.slot > entry.slot + H) break;
        last = p.price;
        if (p.price > mx) mx = p.price;
        if (p.price < mn) mn = p.price;
        if (!tpHit && !slHit) {
          if (p.price >= entry.price * 1.1) tpHit = true;
          else if (p.price <= entry.price * 0.85) slHit = true;
        }
      }
      if (tpHit) tpFirst++;
      else if (slHit) slFirst++;
      if (mx >= entry.price * 1.1) max10++;
      if (mx >= entry.price * 1.15) max15++;
      if (last >= entry.price * 1.05) closeUp5++;
      closes.push(last / entry.price - 1);
    }
    closes.sort((a, b) => a - b);
    medClose = closes.length ? closes[Math.floor(closes.length / 2)]! : 0;
    console.log(
      `R>=${R} SOL H=${H}: n=${n} (<=60 slots after create: ${enteredWithin60}) TP-first ${tpFirst} (${((100 * tpFirst) / n).toFixed(1)}%) SL-first ${slFirst} (${((100 * slFirst) / n).toFixed(1)}%) max>=+10% ${((100 * max10) / n).toFixed(1)}% max>=+15% ${((100 * max15) / n).toFixed(1)}% close>=+5% ${((100 * closeUp5) / n).toFixed(1)}% median close ${(100 * medClose).toFixed(1)}%`,
    );
  }
}

// How fast does real SOL reach 1 after creation?
{
  const lags: number[] = [];
  for (const c of all) {
    const at = c.path.findIndex((p) => p.rq >= 1);
    if (at >= 0) lags.push(c.path[at]!.slot - c.createdSlot);
  }
  lags.sort((a, b) => a - b);
  console.log(
    `\nlag create -> real>=1 SOL: n=${lags.length} median ${lags[Math.floor(lags.length / 2)]} slots p25 ${lags[Math.floor(lags.length * 0.25)]} p75 ${lags[Math.floor(lags.length * 0.75)]} p90 ${lags[Math.floor(lags.length * 0.9)]}`,
  );
}
