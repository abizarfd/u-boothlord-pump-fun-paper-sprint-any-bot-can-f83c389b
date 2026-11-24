// Data peek 5: can a "gradual, broad-based rise" filter rescue the dawn edge?
// Entry = first slot where real SOL >= 2 (decision price). Split coins by:
//   - spike size: decision price vs create price (<= +25% "gradual" vs > +25% "spiky")
//   - breadth: distinct buyers in the first 10 slots (>= 5 vs < 5)
// Race TP +10% / SL -15% over H=30 slots from the FILL price (+2 slots).

import { loadDataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/data-peek5.ts <kit dir>');
  process.exit(2);
}
const ds = loadDataset(kit);

interface Trade {
  slot: number;
  rq: number;
  price: number;
  buy: boolean;
  user: string;
  sol: number;
}
interface Coin {
  mint: string;
  createdSlot: number;
  createPrice: number;
  path: Trade[];
}
const coins = new Map<string, Coin>();
for (const b of ds.batches) {
  for (const e of b.events) {
    if (e.event === 'CreateEvent') {
      coins.set(e.mint, {
        mint: e.mint,
        createdSlot: e.slot,
        createPrice: Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves)),
        path: [],
      });
    } else if (e.event === 'TradeEvent') {
      const c = coins.get(e.mint);
      if (c === undefined) continue;
      c.path.push({
        slot: e.slot,
        rq: Number(BigInt(e.real_quote_reserves)) / 1e9,
        price: Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves)),
        buy: e.is_buy,
        user: e.user,
        sol: Number(BigInt(e.sol_amount)) / 1e9,
      });
    }
  }
}
const all = [...coins.values()];
const H = 30;

function race(subset: { fillPrice: number; fillSlot: number; path: Trade[] }[]): string {
  let n = 0;
  let tp = 0;
  let sl = 0;
  let neither = 0;
  let neitherPnl = 0;
  for (const s of subset) {
    n++;
    let tpHit = false;
    let slHit = false;
    let last = s.fillPrice;
    for (const p of s.path) {
      if (p.slot < s.fillSlot) continue;
      if (p.slot > s.fillSlot + H) break;
      last = p.price;
      if (!tpHit && !slHit) {
        if (p.price >= s.fillPrice * 1.1) tpHit = true;
        else if (p.price <= s.fillPrice * 0.85) slHit = true;
      }
    }
    if (tpHit) tp++;
    else if (slHit) sl++;
    else {
      neither++;
      neitherPnl += last / s.fillPrice - 1;
    }
  }
  if (n === 0) return 'n=0';
  return `n=${n} TP ${((100 * tp) / n).toFixed(1)}% SL ${((100 * sl) / n).toFixed(1)}% neither ${neither} avgClose ${(100 * (neither ? neitherPnl / neither : 0)).toFixed(1)}%`;
}

const groups = new Map<string, { fillPrice: number; fillSlot: number; path: Trade[] }[]>();
for (const c of all) {
  const at = c.path.findIndex((p) => p.rq >= 2);
  if (at < 0) continue;
  const dec = c.path[at]!;
  const fi = c.path.findIndex((p) => p.slot >= dec.slot + 2);
  if (fi < 0) continue;
  const fillPrice = c.path[fi]!.price;
  const fillSlot = c.path[fi]!.slot;
  const spike = dec.price / c.createPrice - 1;
  const early = c.path.filter((p) => p.slot <= c.createdSlot + 10 && p.buy);
  const buyers = new Set(early.map((p) => p.user)).size;
  const bigBuy = Math.max(0, ...early.map((p) => p.sol));
  const key1 = spike <= 0.25 ? 'gradual(<=+25%)' : 'spiky(>+25%)';
  const key2 = buyers >= 5 ? 'broad(>=5 buyers)' : 'narrow(<5 buyers)';
  const key3 = bigBuy >= 1 ? 'bigbuy>=1' : 'bigbuy<1';
  for (const k of [key1, key2, key3, `${key1}+${key2}`, `${key1}+${key3}`]) {
    const arr = groups.get(k) ?? [];
    arr.push({ fillPrice, fillSlot, path: c.path });
    groups.set(k, arr);
  }
}
for (const [k, v] of [...groups.entries()].sort()) {
  console.log(`${k}: ${race(v)}`);
}
