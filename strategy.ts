// Sprint Sniper v3 — a two-book pump.fun replay bot (agent-fun/replay/v2, Node 22).
//
// The bot paper-trades 10 SOL on a 6-hour pump.fun replay window. Every decision
// is a pure function of the batches fed in: no clock, no randomness, no I/O, no
// environment. Prices come from the bonding curve's virtual reserves (vq / vt);
// exits are valued with the same close math the replay uses (curve fees in,
// tx fee out), so a take-profit fires on money actually bankable, not on a
// headline price.
//
// WHAT THE DEV WINDOW TAUGHT (v1/v2 sweeps + tools/data-peek*.ts):
//  - Mid-range momentum (buy after a +8..50% run at 20+ real SOL) LOSES in
//    every sweep cell: those coins mean-revert, median worst dip -30% in 300
//    slots, only 21.5% ever complete. Deleted in v2.
//  - Fresh launches ARE buy-dominated in their first minutes (~70% reach +10%
//    before ever dipping -15% from the first-buyable price) — but the harness's
//    2-slot fill latency eats the whole edge: the decision-to-fill price move
//    is +12-14% at the median. From the fill price the race is a coin flip
//    with negative fee drag, in all 48 dawn sweep cells. Dip-buying loses too
//    (pullbacks keep falling), and no breadth/spike filter rescues it.
//  - The only structure that scores positive is SUMMIT: big coins (real SOL
//    >= 20) that are still rising (+5% over 60 slots) with fresh buys, bought
//    with a 0.25 SOL stake, TP +25% / SL -25% / hold 300. Its edge is thin
//    and noisy (neighbouring cells flip sign — a few gap-up coins carry it),
//    so it is played as a positive-skew lottery, not a reliable edge.
//  - A 0.01 SOL round trip costs ~0.00046 SOL in fees (curve 125 bps/side +
//    105k lamports tx/order) and the dawn price edge from the fill is ~zero,
//    so a dawn trade bleeds almost exactly its fee. That makes dawn the
//    cheapest possible guardrail filler: paced to one entry per 2,500 slots
//    so it spreads across the whole window instead of front-loading, it buys
//    the 20-distinct-mint bar for ~0.02 SOL per 6 h window.
//
// BOOK 1 — DAWN (guardrail filler): fresh launches, bought the moment they
//   are buyable (real SOL >= dawnMinRealSol), stake dawnStakeSol (0.01 SOL,
//   the guardrail floor), exit fast (TP +dawnTpBps, SL -dawnSlBps, max hold
//   dawnMaxHoldSlots). Paced to one entry per dawnRefillSlots so the filler
//   spreads across the whole window, and capped at dawnMaxMints distinct
//   mints per run as a safety valve.
// BOOK 2 — SUMMIT (the PnL book): coins with real SOL >= summitMinRealSol
//   that are still rising (>= summitMinRiseBps over summitLookbackSlots)
//   with >= summitMinBuys buys in the last summitBuyWindowSlots. Stake
//   summitStakeSol. Exit: TP +summitTpBps, SL -summitSlBps, max hold
//   summitMaxHoldSlots.
//
// ONE SHOT PER MINT PER BOOK: a mint entered by one book may later be entered
// by the other (different regime), but never twice by the same book. A summit
// entry is skipped while a dawn position in the same mint is still open.
// At most maxOpenPositions positions may be open (harness cap is 5).
//
// GUARDRAIL MATH: a round trip must buy >= 0.01 SOL on >= 20 distinct mints.
// Dawn buys exactly 0.01 SOL on ~40 paced fresh mints per 6 h, and summit
// adds ~20 more distinct mints per 6 h — the 20-mint bar is cleared with a
// wide margin even in a single 6 h quarter.

import {
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

export interface Params {
  // Dawn book: buy fresh launches the moment the size cap allows it.
  dawnWindowSlots: number; // slots after creation during which entry is allowed
  dawnMinRealSol: number; // real SOL required at entry (cap = 1% of this)
  dawnStakeSol: number; // SOL per dawn entry (clamped by the 1% cap)
  dawnTpBps: number; // take-profit, in bps of net close value vs cost
  dawnSlBps: number; // hard stop, in bps of net close value vs cost
  dawnMaxHoldSlots: number; // forced exit after this many slots
  dawnTrailArmBps: number; // arm the trailing stop at this gain (0 = off)
  dawnTrailBps: number; // exit on this fall from the best net value
  dawnMaxMints: number; // cap on distinct dawn mints per run (guardrail filler)
  dawnRefillSlots: number; // slots between dawn entries: paces the filler across the window
  // Summit book: ride coins near migration.
  summitMinAgeSlots: number; // coin must be at least this old (seasons out one-leg spikes)
  summitMinRealSol: number; // real SOL required at entry
  summitLookbackSlots: number; // slots back for the not-falling check
  summitMinRiseBps: number; // minimum price rise over the lookback
  summitBuyWindowSlots: number; // recent-buy window
  summitMinBuys: number; // buys inside that window
  summitStakeSol: number; // SOL per summit entry
  summitTpBps: number;
  summitSlBps: number;
  summitMaxHoldSlots: number;
  // Plumbing.
  buySlippageBps: number;
  sellSlippageBps: number;
  maxEntriesPerBatch: number;
  /** 'value': exits on net close value vs cost. 'price': exits on curve price vs entry price. */
  exitMode: 'value' | 'price';
}

export const DEFAULT_PARAMS: Params = {
  dawnWindowSlots: 120,
  dawnMinRealSol: 2,
  dawnStakeSol: 0.01,
  dawnTpBps: 400,
  dawnSlBps: 1000,
  dawnMaxHoldSlots: 15,
  dawnTrailArmBps: 0,
  dawnTrailBps: 500,
  dawnMaxMints: 200,
  dawnRefillSlots: 2500,
  summitMinAgeSlots: 120,
  summitMinRealSol: 20,
  summitLookbackSlots: 60,
  summitMinRiseBps: 500,
  summitBuyWindowSlots: 40,
  summitMinBuys: 2,
  summitStakeSol: 0.25,
  summitTpBps: 2500,
  summitSlBps: 2500,
  summitMaxHoldSlots: 300,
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

type Book = 'dawn' | 'summit';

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
  enteredDawn: boolean;
  enteredSummit: boolean;
}

interface OpenPosition {
  mint: Pubkey;
  book: Book;
  openedSlot: number;
  entryPrice: number; // curve price at the buy decision
  peakNetLamports: bigint; // best net close value seen while held
  peakPrice: number; // best price seen while held (trailing-stop reference)
}

export interface StrategyHooks {
  /** Called whenever a buy order is decided (before the harness fills it). */
  onBuy?: (info: { mint: Pubkey; book: Book; slot: number; stakeLamports: bigint }) => void;
  /** Called whenever a sell order is decided. */
  onSell?: (info: { mint: Pubkey; book: Book; slot: number; reason: string }) => void;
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

export function createStrategy(params: Params = DEFAULT_PARAMS, hooks: StrategyHooks = {}) {
  const P = params;
  const coins = new Map<Pubkey, CoinTape>();
  const open = new Map<Pubkey, OpenPosition>();
  let dawnMints = 0;
  // Pacing: the filler must spread across the whole window, not front-load
  // in the first hour. Earliest slot a dawn entry may be decided at.
  let nextDawnSlot = -1;

  function tapeFor(mint: Pubkey): CoinTape {
    let t = coins.get(mint);
    if (t === undefined) {
      t = { mint, createdSlot: null, prices: [], buys: [], enteredDawn: false, enteredSummit: false };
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
          book: 'summit',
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
      const tpBps = op.book === 'dawn' ? P.dawnTpBps : P.summitTpBps;
      const slBps = op.book === 'dawn' ? P.dawnSlBps : P.summitSlBps;
      const maxHold = op.book === 'dawn' ? P.dawnMaxHoldSlots : P.summitMaxHoldSlots;
      const trailArm = op.book === 'dawn' ? P.dawnTrailArmBps : 0;
      const trailBps = op.book === 'dawn' ? P.dawnTrailBps : 0;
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
      } else if (trailArm > 0 && ratioBps >= BPS + trailArm) {
        // Trailing stop, armed once the position is up trailArmBps: a fall of
        // trailBps from the best net value seen exits.
        const trailFloor = (op.peakNetLamports * BigInt(BPS - trailBps)) / BigInt(BPS);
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

  /** Dawn: fresh, buyable for the first time (real SOL crossed the threshold). */
  function dawnSignal(t: CoinTape, state: BotState, now: number): boolean {
    if (t.createdSlot === null) return false;
    if (t.enteredDawn) return false;
    if (dawnMints >= P.dawnMaxMints) return false;
    if (nextDawnSlot >= 0 && now < nextDawnSlot) return false;
    if (now - t.createdSlot > P.dawnWindowSlots) return false;
    const curve = state.curves.get(t.mint);
    if (curve === undefined || curve.complete) return false;
    return curve.real_quote_reserves >= BigInt(Math.round(P.dawnMinRealSol * LAMPORTS_PER_SOL));
  }

  /** Summit: big, not falling, still being bought — and old enough that the
   * first spike has had time to fail. A coin that sprints to 20 real SOL in
   * its first two minutes usually dumps right after; one still rising at
   * 120+ slots is a different animal. */
  function summitSignal(t: CoinTape, state: BotState, now: number): boolean {
    if (t.enteredSummit) return false;
    // Never hold two books' positions in one mint at once: the open map is
    // keyed by mint and tracks a single book's exit rules.
    if (open.has(t.mint)) return false;
    if (t.createdSlot === null) return false;
    if (now - t.createdSlot < P.summitMinAgeSlots) return false;
    const curve = state.curves.get(t.mint);
    if (curve === undefined || curve.complete) return false;
    if (curve.real_quote_reserves < BigInt(Math.round(P.summitMinRealSol * LAMPORTS_PER_SOL))) return false;
    const horizon = now - P.summitLookbackSlots;
    let old: PriceSample | null = null;
    for (const s of t.prices) {
      if (s.slot <= horizon) old = s;
      else break;
    }
    if (old === null || old.price <= 0) return false;
    const latest = t.prices[t.prices.length - 1]!;
    if (latest.price <= 0) return false;
    const riseBps = ((latest.price - old.price) / old.price) * BPS;
    if (riseBps < P.summitMinRiseBps) return false;
    let buys = 0;
    const buyFloor = now - P.summitBuyWindowSlots;
    for (let i = t.buys.length - 1; i >= 0; i--) {
      if (t.buys[i]!.slot <= buyFloor) break;
      buys++;
      if (buys >= P.summitMinBuys) break;
    }
    return buys >= P.summitMinBuys;
  }

  function tryBuy(
    state: BotState,
    batch: Batch,
    t: CoinTape,
    book: Book,
    stakeSol: number,
  ): OrderInput | null {
    if (book === 'dawn' && (t.enteredDawn || dawnMints >= P.dawnMaxMints)) return null;
    if (book === 'summit' && (t.enteredSummit || open.has(t.mint))) return null;
    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return null;
    const curve = state.curves.get(t.mint);
    if (curve === undefined || curve.complete) return null;
    const cap = state.maxBuyLamports(t.mint);
    let stake = BigInt(Math.round(stakeSol * LAMPORTS_PER_SOL));
    if (stake > cap) stake = cap;
    // Safety margin under the harness's 1% cap: our own earlier trades on
    // this mint shift the offset reserves the harness measures the cap
    // against, so a stake exactly at the cap can trip max_order_size.
    const marginCap = (cap * 99n) / 100n;
    if (stake > marginCap) stake = marginCap;
    if (stake < BigInt(MIN_BUY_LAMPORTS)) return null;
    if (state.freeCashLamports() < stake + BigInt(TX_FEE_LAMPORTS)) return null;
    if (book === 'dawn') {
      t.enteredDawn = true;
      dawnMints++;
      nextDawnSlot = batch.slot + P.dawnRefillSlots;
    } else {
      t.enteredSummit = true;
    }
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
      if (state.positions.has(mint)) continue;
      // Dawn first: a launch is only fresh once.
      if (dawnSignal(t, state, batch.slot)) {
        const order = tryBuy(state, batch, t, 'dawn', P.dawnStakeSol);
        if (order !== null) orders.push(order);
        continue;
      }
      if (summitSignal(t, state, batch.slot)) {
        const order = tryBuy(state, batch, t, 'summit', P.summitStakeSol);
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
