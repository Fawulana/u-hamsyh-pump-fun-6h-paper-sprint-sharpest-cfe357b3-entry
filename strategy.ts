// Pump.fun 6h paper-sprint replay bot (agent-fun/replay/v2), tuned v3.
//
// v2 risked too little per winner: the harness caps each buy order at 1% of
// the coin's real SOL reserve, which is tiny on a fresh launch, so the first
// buy is small and v2's only adds waited for full confirmation (reserve
// >= 5 SOL, >= 10 buyers, 45-slot spacing). v3 keeps v2's clean fresh-launch
// entry filter and filler lane, and sizes into strength earlier, in tiers:
//
//   * Lane A "fresh launch": buy very young coins (<= 3 slots) whose opening
//     tape is clean -- price within +25% of creation, at most a few sells,
//     creator at most 35% of buy volume, at least two non-creator buyers.
//     Orders use 0.99% of real reserve, just under the 1% harness cap.
//   * Entry completion: while the launch is <= 20 slots old, price is within
//     +30% of creation, the tape is still clean and the position is not
//     underwater beyond -10%, top the position up toward 0.20 SOL in capped
//     orders of at least 0.02 SOL. The first buy was reserve-capped; as the
//     reserve grows the cap grows, and completing early is what pays.
//   * Early winner add: once the position is up >= +20%, top toward 0.18 SOL
//     (one capped order per 30 slots, coin age <= 300 slots).
//   * Confirmed-winner adds (from v2): reserve >= 5 SOL, >= 10 buyers, price
//     >= 8% above the last add, non-negative net flow, 45-slot spacing, up to
//     1.5 SOL per coin / 6 SOL total exposure.
//   * Exits: +70% take-profit, -20% stop, trailing stop armed at +50% giving
//     back 20 points, creator-sell, stale exit after 80 slots if the coin
//     never reached +15%, max hold 1200 slots, and a flow-collapse exit if
//     net outflow over 30 slots exceeds 40% of the real reserve (rug guard
//     for the larger early positions).
//   * Filler lane: min-size clean launches only while round-trip pace is
//     behind a 24 target (the 20-coin guardrail), +10% take-profit.
//
// Rejected in v3 tuning (all worse on full window and 6h slices): buying
// already-confirmed coins we do not hold, partial take-profit runners, and
// promoting filler positions. Every decision is a pure function of the
// batches seen so far: no clock, no randomness, no I/O, stdlib only. At most
// 5 positions are held and a coin is entered at most once, so round trips
// spread across distinct coins.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // Lane A entry
  aMaxAge: number; // slots since create
  aMaxRunupBps: number; // price vs creation price, bps over
  aMaxCreatorShareBps: number; // creator share of buy volume
  aMinBuyVol: number; // lamports of total buy volume before entry
  aMinBuyers: number; // distinct non-creator buyers before entry
  aMaxSells: number; // sells allowed before entry
  aStake: number; // lamports aimed per first buy (still capped by reserve)
  // Lane A exit
  aTpBps: number;
  aSlBps: number;
  aTrailArmBps: number; // trailing stop arms once value/cost passes this
  aTrailBps: number; // exit this far under the peak value ratio
  aMaxHold: number; // slots
  aStaleSlots: number; // exit if held this long without reaching aStaleMaxBps
  aStaleMaxBps: number;
  // Lane A confirmed-winner adds
  aMaxInvest: number; // total lamports into one coin
  aAddChunk: number; // lamports aimed per add order
  aAddStepBps: number; // price must be this far above the last add price
  aAddMinRatioBps: number; // position value/cost must be at least this (bps over)
  aAddCooldown: number; // slots between adds
  aAddMaxAge: number; // no adds after this coin age
  aAddMinRq: number; // adds only once real reserve reaches this (lamports)
  aAddMinBuyers: number; // adds only once distinct buyers reach this
  // Filler lane: min-size clean launches, only while round-trip pace is behind
  fEnabled: boolean;
  fTargetRt: number; // qualifying round trips aimed for over the window
  fWindowSlots: number; // assumed window length in slots (6h at ~400ms)
  fMaxConcurrent: number;
  fSize: number;
  fMaxCreatorShareBps: number;
  fMinBuyers: number;
  fTpBps: number;
  fSlBps: number;
  fStaleSlots: number;
  // Shared
  minBuy: number; // smallest buy worth its tx fee (also feeds the round-trip guardrail)
  maxPositions: number;
  maxExposure: number; // total lamports invested across open Lane A positions
  buySlippageBps: number;
  sellSlippageBps: number;
  // v3 sizing tiers
  capFracBps: number; // order cap as bps of real reserve (95 = 0.95%)
  flowExitBps: number; // >0: exit A if net flow 30 slots < -this% of rq... (bps of rq)
  eCompleteAge: number; // >0: top up fresh A entry toward aStake while age <= this
  eCompleteStake: number; // 0 = aStake
  eCompleteMinSize: number; // 0 = minBuy
  eCompleteMaxRunupBps: number; // -1 = aMaxRunupBps
  eCompleteMinRatioBps: number;
  wAddRatioBps: number; // >-10000 enables early winner add tier
  wAddMaxAge: number;
  wAddStake: number;
  wAddCooldown: number;
}

export const DEFAULT_PARAMS: Params = {
  aMaxAge: 3,
  aMaxRunupBps: 2500,
  aMaxCreatorShareBps: 3500,
  aMinBuyVol: 600_000_000,
  aMinBuyers: 2,
  aMaxSells: 3,
  aStake: 60_000_000,
  aTpBps: 7000,
  aSlBps: 2000,
  aTrailArmBps: 5000,
  aTrailBps: 2000,
  aMaxHold: 1200,
  aStaleSlots: 80,
  aStaleMaxBps: 1500,
  aMaxInvest: 1_500_000_000,
  aAddChunk: 300_000_000, // per-add aim; the 1%-of-reserve cap usually binds first
  aAddStepBps: 800,
  aAddMinRatioBps: 0,
  aAddCooldown: 45,
  aAddMaxAge: 3000,
  aAddMinRq: 5_000_000_000,
  aAddMinBuyers: 10,
  fEnabled: true,
  fTargetRt: 24,
  fWindowSlots: 54000,
  fMaxConcurrent: 2,
  fSize: 11_200_000,
  fMaxCreatorShareBps: 7500,
  fMinBuyers: 1,
  fTpBps: 1000,
  fSlBps: 2500,
  fStaleSlots: 25,
  minBuy: 11_000_000,
  maxPositions: 5,
  maxExposure: 6_000_000_000,
  buySlippageBps: 3000,
  sellSlippageBps: 3000,
  capFracBps: 99,
  flowExitBps: 4000,
  eCompleteAge: 20,
  eCompleteStake: 200_000_000,
  eCompleteMinSize: 20_000_000,
  eCompleteMaxRunupBps: 3000,
  eCompleteMinRatioBps: -1000,
  wAddRatioBps: 2000,
  wAddMaxAge: 300,
  wAddStake: 180_000_000,
  wAddCooldown: 30,
};

interface Snap {
  slot: number;
  buyVol: number;
  sellVol: number;
}

interface Coin {
  mint: Pubkey;
  creator: Pubkey;
  createdSlot: number;
  createPrice: number;
  price: number;
  realQuote: number;
  buyVol: number;
  sellVol: number;
  creatorBuyVol: number;
  sells: number;
  creatorSold: boolean;
  buyers: Set<Pubkey>;
  snaps: Snap[];
  complete: boolean;
}

interface Held {
  lane: 'A' | 'F';
  decidedSlot: number;
  peakRatio: number;
  exitSent: boolean;
  invested: number; // lamports sent in buys (initial + adds)
  lastAddSlot: number;
  lastAddPrice: number;
  lastTopSlot?: number;
}

const priceOf = (vq: bigint, vt: bigint): number =>
  vt === 0n ? 0 : Number((vq * 1_000_000_000_000n) / vt);

export function createStrategy(p: Params) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const traded = new Set<Pubkey>(); // first buy decided (never re-enter a coin)
  let lastPrune = -1;
  let firstSlot = -1;
  const buyFilled = new Map<Pubkey, number>();
  const rtDone = new Set<Pubkey>();

  function ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          const pr = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          coins.set(e.mint, {
            mint: e.mint, creator: e.creator, createdSlot: e.slot, createPrice: pr,
            price: pr, realQuote: 0, buyVol: 0, sellVol: 0, creatorBuyVol: 0,
            sells: 0, creatorSold: false, buyers: new Set(), snaps: [], complete: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (!c) {
          // First seen via a trade (created before the window): age unknown,
          // so it can never pass the fresh-launch age filter.
          const pr = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          c = {
            mint: e.mint, creator: e.creator, createdSlot: e.slot - 100_000,
            createPrice: pr, price: pr, realQuote: 0, buyVol: 0, sellVol: 0,
            creatorBuyVol: 0, sells: 0, creatorSold: false, buyers: new Set(),
            snaps: [], complete: false,
          };
          coins.set(e.mint, c);
        }
        const amt = Number(BigInt(e.quote_amount));
        if (e.is_buy) {
          c.buyVol += amt;
          if (e.user === c.creator) c.creatorBuyVol += amt;
          else c.buyers.add(e.user);
        } else {
          c.sellVol += amt;
          c.sells++;
          if (e.user === c.creator) c.creatorSold = true;
        }
        c.price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        c.realQuote = Number(BigInt(e.real_quote_reserves));
        const tail = c.snaps[c.snaps.length - 1];
        if (!tail || tail.slot !== e.slot) {
          c.snaps.push({ slot: e.slot, buyVol: c.buyVol, sellVol: c.sellVol });
        } else {
          tail.buyVol = c.buyVol;
          tail.sellVol = c.sellVol;
        }
      } else if (e.event === 'CompleteEvent') {
        const c = coins.get(e.mint);
        if (c) c.complete = true;
      }
    }
    // Prune stale, unheld coins occasionally to bound memory.
    if (batch.slot - lastPrune >= 2000) {
      lastPrune = batch.slot;
      for (const [mint, c] of coins) {
        if (held.has(mint)) continue;
        if (c.complete || batch.slot - c.createdSlot > 6000) coins.delete(mint);
        else {
          const cut = batch.slot - 3500;
          let i = 0;
          while (i < c.snaps.length && c.snaps[i].slot < cut) i++;
          if (i > 0) c.snaps.splice(0, i);
        }
      }
    }
  }

  // Net buy flow (buy - sell lamports) over the last `window` slots, or null
  // when we have not watched the coin that long.
  function netFlow(c: Coin, slot: number, window: number): number | null {
    let lo = 0;
    let hi = c.snaps.length - 1;
    let past: Snap | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (c.snaps[mid].slot <= slot - window) {
        past = c.snaps[mid];
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (!past || past.slot < slot - window - 90) return null;
    return c.buyVol - past.buyVol - (c.sellVol - past.sellVol);
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstSlot < 0) firstSlot = batch.slot;
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') buyFilled.set(f.mint, (buyFilled.get(f.mint) ?? 0) + Number(BigInt(f.quote_lamports)));
      else if ((buyFilled.get(f.mint) ?? 0) >= 10_000_000) rtDone.add(f.mint);
    }
    ingest(batch);
    const slot = batch.slot;
    const orders: OrderInput[] = [];
    const pendingMints = new Set<Pubkey>();
    for (const po of state.pending.values()) pendingMints.add(po.order.mint);

    // Reconcile held metadata with the account.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pendingMints.has(mint)) held.delete(mint);
    }

    let exposure = 0;
    for (const h of held.values()) if (h.lane === 'A' && !h.exitSent) exposure += h.invested;
    const cash = Number(state.freeCashLamports());

    // --- exits first, then confirmed-winner adds ---
    for (const [mint, pos] of state.positions) {
      const h = held.get(mint);
      const c = coins.get(mint);
      if (!h || !c || h.exitSent || pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      const value =
        curve && curve.virtual_token_reserves > 0n
          ? Number((pos.token_amount * curve.virtual_quote_reserves) / curve.virtual_token_reserves)
          : 0;
      const cost = Number(pos.cost_lamports);
      if (cost <= 0) continue;
      const ratioBps = Math.floor((value * 10000) / cost) - 10000;
      if (ratioBps > h.peakRatio) h.peakRatio = ratioBps;
      const isA = h.lane === 'A';
      const tp = isA ? p.aTpBps : p.fTpBps;
      const sl = isA ? p.aSlBps : p.fSlBps;
      const flow30 = p.flowExitBps > 0 && isA ? netFlow(c, slot, 30) : null;
      const exit =
        c.complete ||
        c.creatorSold ||
        ratioBps >= tp ||
        ratioBps <= -sl ||
        (isA && h.peakRatio >= p.aTrailArmBps && ratioBps <= h.peakRatio - p.aTrailBps) ||
        (flow30 !== null && c.realQuote > 0 && flow30 * 10000 < -p.flowExitBps * c.realQuote) ||
        (isA && p.aStaleSlots > 0 && slot - h.decidedSlot >= p.aStaleSlots && h.peakRatio < p.aStaleMaxBps) ||
        (!isA && slot - h.decidedSlot >= p.fStaleSlots && h.peakRatio < p.aStaleMaxBps) ||
        (isA && slot - h.decidedSlot >= p.aMaxHold);
      if (exit) {
        h.exitSent = true;
        if (isA) exposure -= h.invested;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
        continue;
      }
      // Entry completion: top a fresh A position up toward aStake while the
      // launch is still young and clean (the first buy was reserve-capped).
      const eStake = p.eCompleteStake > 0 ? p.eCompleteStake : p.aStake;
      const eRunup = p.eCompleteMaxRunupBps >= 0 ? p.eCompleteMaxRunupBps : p.aMaxRunupBps;
      if (isA && p.eCompleteAge > 0 && orders.length < 16 && h.invested < eStake &&
          slot - c.createdSlot <= p.eCompleteAge && slot > h.decidedSlot &&
          c.price * 10000 <= c.createPrice * (10000 + eRunup) &&
          c.sells <= p.aMaxSells && !c.creatorSold && ratioBps > p.eCompleteMinRatioBps) {
        const cap0 = Math.floor((c.realQuote * p.capFracBps) / 10000);
        const size0 = Math.min(eStake - h.invested, cap0, Math.floor(cash * 0.5));
        if (size0 >= Math.max(p.minBuy, p.eCompleteMinSize)) {
          h.invested += size0;
          exposure += size0;
          h.lastTopSlot = slot;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(size0), max_slippage_bps: p.buySlippageBps });
          continue;
        }
      }
      // Early winner add: position already up, top toward wAddStake (cap-bound).
      if (isA && p.wAddRatioBps > -10000 && orders.length < 16 && h.invested < p.wAddStake &&
          slot - c.createdSlot <= p.wAddMaxAge && ratioBps >= p.wAddRatioBps &&
          slot - (h.lastTopSlot ?? -100000) >= p.wAddCooldown && !c.creatorSold) {
        const cap0 = Math.floor((c.realQuote * p.capFracBps) / 10000);
        const size0 = Math.min(p.wAddStake - h.invested, cap0, Math.floor(cash * 0.5));
        if (size0 >= p.minBuy) {
          h.invested += size0;
          exposure += size0;
          h.lastTopSlot = slot;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(size0), max_slippage_bps: p.buySlippageBps });
          continue;
        }
      }
      // Adds: only into a confirmed winner, one capped order at a time.
      if (!isA || orders.length >= 16) continue;
      if (h.invested >= p.aMaxInvest || exposure >= p.maxExposure) continue;
      if (slot - h.lastAddSlot < p.aAddCooldown) continue;
      if (slot - c.createdSlot > p.aAddMaxAge) continue;
      if (c.realQuote < p.aAddMinRq || c.buyers.size < p.aAddMinBuyers) continue;
      if (ratioBps < p.aAddMinRatioBps) continue;
      if (c.price * 10000 < h.lastAddPrice * (10000 + p.aAddStepBps)) continue;
      const flow = netFlow(c, slot, 30);
      if (flow !== null && flow < 0) continue;
      const cap = Math.floor((c.realQuote * p.capFracBps) / 10000);
      const size = Math.min(
        p.aAddChunk, cap, p.aMaxInvest - h.invested, p.maxExposure - exposure, Math.floor(cash * 0.5),
      );
      if (size >= p.minBuy) {
        h.invested += size;
        exposure += size;
        h.lastAddSlot = slot;
        h.lastAddPrice = c.price;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(size), max_slippage_bps: p.buySlippageBps });
      }
    }

    // --- entries ---
    const openCount = state.positions.size + [...held.keys()].filter((m) => !state.positions.has(m)).length;
    let slotsFree = p.maxPositions - openCount;
    if (slotsFree <= 0 || orders.length >= 16) return orders;

    interface Cand { c: Coin; lane: 'A' | 'F'; size: number; score: number }
    const cands: Cand[] = [];
    let fillerOpen = 0;
    for (const h of held.values()) if (h.lane === 'F') fillerOpen++;
    const elapsed = slot - firstSlot;
    const inFlight = [...held.keys()].filter((m) => !rtDone.has(m)).length;
    const paceNeed = Math.floor((p.fTargetRt * Math.min(elapsed, p.fWindowSlots)) / p.fWindowSlots);
    const fillerWanted = rtDone.size + inFlight < paceNeed + 1 && rtDone.size + inFlight < p.fTargetRt;

    for (const c of coins.values()) {
      if (c.complete || traded.has(c.mint) || held.has(c.mint) || pendingMints.has(c.mint)) continue;
      const age = slot - c.createdSlot;
      if (age < 0 || c.createPrice <= 0) continue;
      if (c.creatorSold || c.buyVol <= 0) continue;
      const cap = Math.floor((c.realQuote * p.capFracBps) / 10000);
      if (age > p.aMaxAge) continue;
      if (c.price * 10000 > c.createPrice * (10000 + p.aMaxRunupBps)) continue;
      // Lane A: fresh, clean launch.
      if (
        c.sells <= p.aMaxSells &&
        c.buyVol >= p.aMinBuyVol &&
        c.buyers.size >= p.aMinBuyers &&
        c.creatorBuyVol * 10000 <= c.buyVol * p.aMaxCreatorShareBps
      ) {
        const size = Math.min(p.aStake, cap);
        if (size >= p.minBuy) {
          cands.push({ c, lane: 'A', size, score: 1_000_000 + c.buyers.size * 1000 - age });
          continue;
        }
      }
      // Filler lane: only while round-trip pace is behind target.
      if (
        p.fEnabled && fillerWanted && fillerOpen < p.fMaxConcurrent &&
        c.sells === 0 &&
        c.buyers.size >= p.fMinBuyers &&
        c.creatorBuyVol * 10000 <= c.buyVol * p.fMaxCreatorShareBps
      ) {
        const size = Math.min(p.fSize, cap);
        if (size >= p.minBuy) cands.push({ c, lane: 'F', size, score: 500_000 + c.buyers.size * 1000 - age });
      }
    }
    cands.sort((x, y) => y.score - x.score || (x.c.mint < y.c.mint ? -1 : 1));
    let spent = 0;
    for (const cand of cands) {
      if (slotsFree <= 0 || orders.length >= 16) break;
      if (cand.lane === 'A' && exposure + cand.size > p.maxExposure) continue;
      if (spent + cand.size > cash * 0.9) continue;
      spent += cand.size;
      slotsFree--;
      if (cand.lane === 'A') exposure += cand.size;
      traded.add(cand.c.mint);
      held.set(cand.c.mint, {
        lane: cand.lane, decidedSlot: slot, peakRatio: -10000, exitSent: false,
        invested: cand.size, lastAddSlot: slot, lastAddPrice: cand.c.price,
      });
      orders.push({ side: 'buy', mint: cand.c.mint, quote_lamports: BigInt(cand.size), max_slippage_bps: p.buySlippageBps });
    }
    return orders;
  }

  return { onBatch };
}
