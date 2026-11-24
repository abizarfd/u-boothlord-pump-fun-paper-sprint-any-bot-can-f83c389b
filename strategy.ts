// Sprint Sniper — a two-book pump.fun replay bot (agent-fun/replay/v2, Node 22).
//
// The bot paper-trades 10 SOL on a 6-hour pump.fun replay window. Every decision
// is a pure function of the batches fed in: no clock, no randomness, no I/O, no
// environment. Prices come from the bonding curve's virtual reserves (vq / vt);
// exits are valued with the same close math the replay uses (curve fees in,
// tx fee out), so a take-profit fires on money actually bankable, not on a
// headline price.
//
// BOOK 1 — SEASONED: coins that already have size and keep climbing.
//   Entry: real SOL >= minRealSol, price +runupMin..+runupMax bps over the last
//   lookbackSlots, >= minBuys buys in the last buyWindowSlots. Stake stakeSol.
//   Exit: take-profit +tpBps, hard stop -slBps, max hold maxHoldSlots.
// BOOK 2 — IGNITION: fresh launches with a crowd forming right after creation.
//   Entry: within windowSlots of creation, >= minBuyers distinct buyers and
//   (one buy >= minBigBuySol OR >= minBuyCount buys). Stake is small on purpose:
//   most fresh launches die, so a loss is a scratch and a runner pays for the
//   book. Exit: take-profit +tpBps, trailing stop trailBps once armed at
//   +trailArmBps, hard stop -slBps, max hold maxHoldSlots. Capped at maxMints
//   distinct mints, so the book cannot eat the whole run.
//
// ONE SHOT PER MINT: once a mint has been bought (either book) it is never
// bought again, so churn cannot eat the edge in fees. At most
// maxOpenPositions positions may be open (harness cap is 5).
//
// GUARDRAIL MATH (why the stakes are what they are): a round trip must buy
// >= 0.01 SOL on >= 20 distinct mints. The ignition stake (0.012 SOL) clears
// the 0.01 floor with margin; the seasoned stake (0.25 SOL) is exactly 1% of
// the minimum real reserves at entry, i.e. exactly the harness's per-batch
// max-order size, so it never trips max_order_size. A round trip costs
// ~125 bps of curve fees per side plus 105,000 lamports of tx fee per order,
// so a 0.012 SOL ignition trade needs roughly +5% just to break even — the
// +15% take-profit clears that with room, and the -25% hard stop bounds the
// downside of each lottery ticket.

import {
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

export interface Params {
  // Seasoned book.
  seasonedMinRealSol: number; // SOL of real reserves required at entry
  seasonedLookbackSlots: number; // slots back for the run-up measurement
  seasonedRunupMinBps: number; // price rise over the lookback, lower bound
  seasonedRunupMaxBps: number; // price rise over the lookback, upper bound
  seasonedBuyWindowSlots: number; // recent-buy window
  seasonedMinBuys: number; // buys inside that window
  seasonedStakeSol: number; // SOL per seasoned entry
  seasonedTpBps: number; // take-profit, in bps of net close value vs cost
  seasonedSlBps: number; // hard stop, in bps of net close value vs cost
  seasonedMaxHoldSlots: number; // forced exit after this many slots
  // Ignition book.
  ignitionWindowSlots: number; // slots after creation during which entry is allowed
  ignitionMinBuyers: number; // distinct buyers since creation
  ignitionMinBigBuySol: number; // one single buy at least this big (SOL)
  ignitionMinBuyCount: number; // ...or at least this many buys since creation
  ignitionStakeSol: number; // SOL per ignition entry
  ignitionTpBps: number;
  ignitionTrailArmBps: number; // arm the trailing stop at this gain
  ignitionTrailBps: number; // exit on this fall from the best net value
  ignitionSlBps: number;
  ignitionMaxHoldSlots: number;
  ignitionMaxMints: number; // cap on distinct ignition mints per run
  // Plumbing.
  buySlippageBps: number;
  sellSlippageBps: number;
  maxEntriesPerBatch: number;
  /** 'value': exits on net close value vs cost. 'price': exits on curve price vs entry price. */
  exitMode: 'value' | 'price';
}

export const DEFAULT_PARAMS: Params = {
  seasonedMinRealSol: 25,
  seasonedLookbackSlots: 60,
  seasonedRunupMinBps: 800,
  seasonedRunupMaxBps: 5000,
  seasonedBuyWindowSlots: 40,
  seasonedMinBuys: 3,
  seasonedStakeSol: 0.25,
  seasonedTpBps: 1800,
  seasonedSlBps: 2500,
  seasonedMaxHoldSlots: 400,
  ignitionWindowSlots: 90,
  ignitionMinBuyers: 4,
  ignitionMinBigBuySol: 0.5,
  ignitionMinBuyCount: 8,
  ignitionStakeSol: 0.012,
  ignitionTpBps: 1500,
  ignitionTrailArmBps: 800,
  ignitionTrailBps: 800,
  ignitionSlBps: 2500,
  ignitionMaxHoldSlots: 300,
  ignitionMaxMints: 60,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
  maxEntriesPerBatch: 4,
  exitMode: 'value',
};

const LAMPORTS_PER_SOL = 1_000_000_000;
const MIN_BUY_LAMPORTS = 10_000_000; // 0.01 SOL guardrail floor on round trips
const TX_FEE_LAMPORTS = 105_000; // base 5,000 + priority 100,000 per order
const CURVE_FEE_BPS = 125; // protocol 95 + creator 30 bps fallback, per side
const BPS = 10_000;

type Book = 'seasoned' | 'ignition';

interface PriceSample {
  slot: number;
  price: number; // virtual_quote_reserves / virtual_token_reserves
}

interface BuyTick {
  slot: number;
  user: string;
  sol: number;
}

interface CoinTape {
  mint: Pubkey;
  createdSlot: number | null;
  prices: PriceSample[];
  buys: BuyTick[];
  entered: boolean;
}

interface OpenPosition {
  mint: Pubkey;
  book: Book;
  openedSlot: number;
  entryPrice: number; // curve price at the buy decision
  peakNetLamports: bigint; // best net close value seen while held
  peakPrice: number; // best price seen while held (trailing-stop reference)
}

function curvePrice(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

/** Net SOL (lamports) the replay would bank for selling `tokens` at these reserves. */
function netCloseValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt + tokens === 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  const fee = (gross * BigInt(CURVE_FEE_BPS) + BigInt(BPS) - 1n) / BigInt(BPS);
  const proceeds = gross - fee;
  const net = proceeds - BigInt(TX_FEE_LAMPORTS);
  return net > 0n ? net : 0n;
}

export interface StrategyHooks {
  /** Called whenever a buy order is decided (before the harness fills it). */
  onBuy?: (info: { mint: Pubkey; book: Book; slot: number; stakeLamports: bigint }) => void;
  /** Called whenever a sell order is decided. */
  onSell?: (info: { mint: Pubkey; book: Book; slot: number; reason: string }) => void;
}

export function createStrategy(params: Params = DEFAULT_PARAMS, hooks: StrategyHooks = {}) {
  const P = params;
  const coins = new Map<Pubkey, CoinTape>();
  const open = new Map<Pubkey, OpenPosition>();
  let ignitionMints = 0;

  function tapeFor(mint: Pubkey): CoinTape {
    let t = coins.get(mint);
    if (t === undefined) {
      t = { mint, createdSlot: null, prices: [], buys: [], entered: false };
      coins.set(mint, t);
    }
    return t;
  }

  /** Drop samples older than the longest lookback we ever need. */
  function prune(t: CoinTape, now: number): void {
    const priceFloor = now - 500;
    while (t.prices.length > 0 && t.prices[0]!.slot < priceFloor) t.prices.shift();
    const buyFloor = now - 200;
    while (t.buys.length > 0 && t.buys[0]!.slot < buyFloor) t.buys.shift();
  }

  /** Fold this batch's events into the tapes; returns the mints touched. */
  function ingest(batch: Batch): Pubkey[] {
    const touched: Pubkey[] = [];
    const seen = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const t = tapeFor(e.mint);
        t.createdSlot = e.slot;
        t.prices.push({
          slot: e.slot,
          price: curvePrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        });
        if (!seen.has(e.mint)) {
          seen.add(e.mint);
          touched.push(e.mint);
        }
      } else if (e.event === 'TradeEvent') {
        const t = tapeFor(e.mint);
        t.prices.push({
          slot: e.slot,
          price: curvePrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        });
        if (e.is_buy) {
          t.buys.push({ slot: e.slot, user: e.user, sol: Number(BigInt(e.sol_amount)) / LAMPORTS_PER_SOL });
        }
        if (!seen.has(e.mint)) {
          seen.add(e.mint);
          touched.push(e.mint);
        }
      }
      // CompleteEvent: nothing to tape; the harness force-closes any position.
    }
    for (const m of touched) prune(coins.get(m)!, batch.slot);
    return touched;
  }

  /** Reconcile my open-position book with the authoritative account. */
  function reconcile(state: BotState): void {
    const pendingBuy = new Set<Pubkey>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy') pendingBuy.add(p.order.mint);
    }
    for (const mint of [...open.keys()]) {
      if (!state.positions.has(mint) && !pendingBuy.has(mint)) open.delete(mint);
    }
    // A held position I have no record for (defensive): track it so exits still work.
    for (const mint of state.positions.keys()) {
      if (!open.has(mint)) {
        const cv = closeValue(state, mint);
        open.set(mint, {
          mint,
          book: 'seasoned',
          openedSlot: state.slot,
          entryPrice: cv !== null ? cv.price : 0,
          peakNetLamports: 0n,
          peakPrice: cv !== null ? cv.price : 0,
        });
      }
    }
  }

  function pendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell' && p.order.mint === mint) return true;
    }
    return false;
  }

  /** Net close value of a held position at the curve's latest reserves. */
  function closeValue(state: BotState, mint: Pubkey): { net: bigint; price: number } | null {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined || curve === undefined) return null;
    const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    const net = netCloseValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
    return { net, price };
  }

  function sellAll(state: BotState, mint: Pubkey): OrderInput | null {
    const pos = state.positions.get(mint);
    if (pos === undefined || pos.token_amount <= 0n) return null;
    return {
      side: 'sell',
      mint,
      token_amount: pos.token_amount.toString(),
      max_slippage_bps: P.sellSlippageBps,
    };
  }

  /** Exits first: take-profit / stop / trailing / max-hold on every held position. */
  function exits(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    for (const [mint, op] of open) {
      if (pendingSell(state, mint)) continue;
      const cv = closeValue(state, mint);
      if (cv === null) continue;
      const pos = state.positions.get(mint)!;
      const cost = pos.cost_lamports;
      if (cv.net > op.peakNetLamports) op.peakNetLamports = cv.net;
      if (cv.price > op.peakPrice) op.peakPrice = cv.price;
      const tpBps = op.book === 'seasoned' ? P.seasonedTpBps : P.ignitionTpBps;
      const slBps = op.book === 'seasoned' ? P.seasonedSlBps : P.ignitionSlBps;
      const maxHold = op.book === 'seasoned' ? P.seasonedMaxHoldSlots : P.ignitionMaxHoldSlots;
      // Exit ratio in bps. 'value' compares net close value to cost (both
      // include fees); 'price' compares the curve price to the entry price.
      let ratioBps: number;
      if (P.exitMode === 'price' && op.entryPrice > 0 && cv.price > 0) {
        ratioBps = Math.round((cv.price / op.entryPrice) * BPS);
      } else {
        ratioBps = cost > 0n ? Number((cv.net * BigInt(BPS)) / cost) : 0;
      }
      let exit = false;
      let reason = '';
      if (ratioBps >= BPS + tpBps) {
        exit = true;
        reason = 'tp';
      } else if (ratioBps <= BPS - slBps) {
        exit = true;
        reason = 'sl';
      } else if (batch.slot - op.openedSlot >= maxHold) {
        exit = true;
        reason = 'hold';
      } else if (op.book === 'ignition' && ratioBps >= BPS + P.ignitionTrailArmBps) {
        // Trailing stop, armed once the position is up trailArmBps: a fall of
        // trailBps from the best net value seen exits.
        const trailFloor = (op.peakNetLamports * BigInt(BPS - P.ignitionTrailBps)) / BigInt(BPS);
        if (cv.net <= trailFloor) {
          exit = true;
          reason = 'trail';
        }
      }
      if (exit) {
        const order = sellAll(state, mint);
        if (order !== null) {
          orders.push(order);
          hooks.onSell?.({ mint, book: op.book, slot: batch.slot, reason });
        }
      }
    }
    return orders;
  }

  function seasonedSignal(t: CoinTape, state: BotState, now: number): boolean {
    const curve = state.curves.get(t.mint);
    if (curve === undefined || curve.complete) return false;
    if (curve.real_quote_reserves < BigInt(Math.round(P.seasonedMinRealSol * LAMPORTS_PER_SOL))) return false;
    // Price `lookbackSlots` ago: the latest sample at or before that slot.
    const horizon = now - P.seasonedLookbackSlots;
    let old: PriceSample | null = null;
    for (const s of t.prices) {
      if (s.slot <= horizon) old = s;
      else break;
    }
    if (old === null || old.price <= 0) return false;
    const latest = t.prices[t.prices.length - 1]!;
    if (latest.price <= 0) return false;
    const riseBps = ((latest.price - old.price) / old.price) * BPS;
    if (riseBps < P.seasonedRunupMinBps || riseBps > P.seasonedRunupMaxBps) return false;
    let buys = 0;
    const buyFloor = now - P.seasonedBuyWindowSlots;
    for (let i = t.buys.length - 1; i >= 0; i--) {
      if (t.buys[i]!.slot <= buyFloor) break;
      buys++;
      if (buys >= P.seasonedMinBuys) break;
    }
    return buys >= P.seasonedMinBuys;
  }

  function ignitionSignal(t: CoinTape, now: number): boolean {
    if (t.createdSlot === null) return false;
    if (now - t.createdSlot > P.ignitionWindowSlots) return false;
    if (ignitionMints >= P.ignitionMaxMints) return false;
    const buyers = new Set<string>();
    let big = false;
    for (const b of t.buys) {
      buyers.add(b.user);
      if (b.sol >= P.ignitionMinBigBuySol) big = true;
    }
    if (buyers.size < P.ignitionMinBuyers) return false;
    return big || t.buys.length >= P.ignitionMinBuyCount;
  }

  function tryBuy(
    state: BotState,
    batch: Batch,
    t: CoinTape,
    book: Book,
    stakeSol: number,
  ): OrderInput | null {
    if (t.entered) return null;
    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return null;
    const curve = state.curves.get(t.mint);
    if (curve === undefined || curve.complete) return null;
    const cap = state.maxBuyLamports(t.mint);
    let stake = BigInt(Math.round(stakeSol * LAMPORTS_PER_SOL));
    if (stake > cap) stake = cap;
    if (stake < BigInt(MIN_BUY_LAMPORTS)) return null;
    if (state.freeCashLamports() < stake + BigInt(TX_FEE_LAMPORTS)) return null;
    t.entered = true;
    if (book === 'ignition') ignitionMints++;
    const latest = t.prices[t.prices.length - 1];
    open.set(t.mint, {
      mint: t.mint,
      book,
      openedSlot: batch.slot,
      entryPrice: latest !== undefined ? latest.price : 0,
      peakNetLamports: 0n,
      peakPrice: latest !== undefined ? latest.price : 0,
    });
    hooks.onBuy?.({ mint: t.mint, book, slot: batch.slot, stakeLamports: stake });
    return {
      side: 'buy',
      mint: t.mint,
      quote_lamports: stake.toString(),
      max_slippage_bps: P.buySlippageBps,
    };
  }

  function entries(state: BotState, batch: Batch, touched: Pubkey[]): OrderInput[] {
    const orders: OrderInput[] = [];
    for (const mint of touched) {
      if (orders.length >= P.maxEntriesPerBatch) break;
      const t = coins.get(mint)!;
      if (t.entered) continue;
      if (state.positions.has(mint)) continue;
      // Ignition first: a fresh launch is only fresh once.
      if (ignitionSignal(t, batch.slot)) {
        const order = tryBuy(state, batch, t, 'ignition', P.ignitionStakeSol);
        if (order !== null) orders.push(order);
        continue;
      }
      if (seasonedSignal(t, state, batch.slot)) {
        const order = tryBuy(state, batch, t, 'seasoned', P.seasonedStakeSol);
        if (order !== null) orders.push(order);
      }
    }
    return orders;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const touched = ingest(batch);
      reconcile(state);
      const orders = exits(state, batch);
      // Entries only run when there is room for another position.
      if (state.committedPositionCount() < state.hello.caps.max_open_positions) {
        orders.push(...entries(state, batch, touched));
      }
      return orders.slice(0, state.hello.caps.max_orders_per_batch);
    },
  };
}
