// Data peek 4: dip-buying the early spike.
// For each coin, find the first slot within W slots of creation where the price
// has pulled back to <= PULL x its max since creation AND real SOL >= R.
// Entry = price at the first trade >= that slot + 2 (the fill proxy).
// Then the TP +12% / SL -15% race over H slots from the fill price.

import { loadDataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/data-peek4.ts <kit dir>');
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

for (const pull of [0.9, 0.85, 0.8]) {
  for (const R of [1, 2]) {
    for (const H of [60, 120]) {
      let n = 0;
      let tpFirst = 0;
      let slFirst = 0;
      let neither = 0;
      let neitherPnl = 0;
      for (const c of all) {
        let mx = 0;
        let at = -1;
        for (let i = 0; i < c.path.length; i++) {
          const p = c.path[i]!;
          if (p.slot > c.createdSlot + 180) break;
          if (p.price > mx) mx = p.price;
          if (p.rq >= R && p.price <= mx * pull) {
            at = i;
            break;
          }
        }
        if (at < 0) continue;
        const trig = c.path[at]!;
        const fi = c.path.findIndex((p) => p.slot >= trig.slot + 2);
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
            if (p.price >= fillPrice * 1.12) tpHit = true;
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
        `pull<=${pull} R>=${R} H=${H}: n=${n} TP-first ${tpFirst} (${n ? ((100 * tpFirst) / n).toFixed(1) : '0'}%) SL-first ${slFirst} (${n ? ((100 * slFirst) / n).toFixed(1) : '0'}%) neither ${neither} avg close ${(100 * (neither ? neitherPnl / neither : 0)).toFixed(1)}%`,
      );
    }
  }
}
