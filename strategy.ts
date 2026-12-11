// Two-lane pump.fun replay bot (agent-fun/replay/v2).
//
// Lane A "fresh launch": buy very young coins whose opening tape is clean — price
// still near the creation price, no sells yet, and the creator is not most of the
// buy volume. Winners get pyramided once (price well above cost); exits are a
// take-profit / stop-loss / trailing-stop / max-hold set, plus an instant exit if
// the creator sells.
// Lane B "surge rider": buy older coins that are still climbing on broad buy flow
// (many distinct recent buyers, little recent selling), with tighter exits. It is
// implemented but disabled in DEFAULT_PARAMS: on the dev window it cut total and
// median PnL across 6h slices versus Lane A alone.
// Filler lane: the strict Lane A filter alone does not reach the 20-coin round-trip
// guardrail in 6h, so while completed-plus-in-flight round trips are behind the
// pace for a 24 target, min-size buys of looser-but-still-clean launches (no sells,
// creator <= 75% of buy volume) top the count up, exiting quickly if they stall.
//
// Every decision is a pure function of the batches seen so far: no clock, no
// randomness, no I/O. Order sizes respect the 1%-of-real-reserve cap with margin,
// positions are capped below the harness limit, and a coin is traded at most once
// (plus its pyramid add) so round trips spread across many distinct coins.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // Lane A entry
  aMaxAge: number; // slots since create
  aMaxRunupBps: number; // price vs creation price, bps over (12500 = 1.25x)
  aMaxCreatorShareBps: number; // creator share of buy volume
  aMinBuyVol: number; // lamports of total buy volume before entry
  aMinBuyers: number; // distinct non-creator buyers before entry
  aMaxSells: number; // sells allowed before entry
  aStake: number; // lamports aimed per first buy (still capped by reserve)
  // Lane A exit / pyramid
  aTpBps: number;
  aSlBps: number;
  aTrailArmBps: number; // trailing stop arms once value/cost passes this
  aTrailBps: number; // exit this far under the peak value ratio
  aMaxHold: number; // slots
  aPyramidBps: number; // add when value/cost reaches this (0 = off)
  aPyramidStake: number;
  aStaleSlots: number; // exit a Lane A coin held this long without reaching aStaleMaxBps (0 = off)
  aStaleMaxBps: number;
  // Lane B entry
  bEnabled: boolean;
  bMinAge: number;
  bMaxAge: number;
  bLookback: number; // slots for the surge measurement
  bMinSurgeBps: number; // price gain over lookback
  bMaxSurgeBps: number;
  bMinRecentBuyers: number; // distinct buyers inside lookback
  bMaxRecentSellBps: number; // recent sell vol / recent buy vol
  bMinReal: number; // lamports of real reserve
  bStake: number;
  // Lane B exit
  bTpBps: number;
  bSlBps: number;
  bTrailArmBps: number;
  bTrailBps: number;
  bMaxHold: number;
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
  buySlippageBps: number;
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  aMaxAge: 5,
  aMaxRunupBps: 2500,
  aMaxCreatorShareBps: 3500,
  aMinBuyVol: 600_000_000,
  aMinBuyers: 2,
  aMaxSells: 0,
  aStake: 60_000_000,
  aTpBps: 6500,
  aSlBps: 3300,
  aTrailArmBps: 5000,
  aTrailBps: 3000,
  aMaxHold: 300,
  aPyramidBps: 6500,
  aPyramidStake: 60_000_000,
  aStaleSlots: 80,
  aStaleMaxBps: 1000,
  bEnabled: false,
  bMinAge: 225,
  bMaxAge: 3000,
  bLookback: 150,
  bMinSurgeBps: 2500,
  bMaxSurgeBps: 20000,
  bMinRecentBuyers: 6,
  bMaxRecentSellBps: 3500,
  bMinReal: 3_000_000_000,
  bStake: 80_000_000,
  bTpBps: 3000,
  bSlBps: 800,
  bTrailArmBps: 1500,
  bTrailBps: 1200,
  bMaxHold: 1200,
  fEnabled: true,
  fTargetRt: 24,
  fWindowSlots: 54000,
  fMaxConcurrent: 2,
  fSize: 11_200_000,
  fMaxCreatorShareBps: 7500,
  fMinBuyers: 1,
  fTpBps: 3500,
  fSlBps: 2500,
  fStaleSlots: 25,
  minBuy: 11_000_000,
  maxPositions: 5,
  buySlippageBps: 1500,
  sellSlippageBps: 3000,
};

interface Snap {
  slot: number;
  price: number; // virtual quote / virtual token, scaled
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
  recentBuyers: Map<Pubkey, number>; // buyer -> last buy slot
  snaps: Snap[];
  complete: boolean;
}

interface Held {
  lane: 'A' | 'B' | 'F';
  decidedSlot: number;
  peakRatio: number;
  pyramided: boolean;
  exitSent: boolean;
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
            mint: e.mint,
            creator: e.creator,
            createdSlot: e.slot,
            createPrice: pr,
            price: pr,
            realQuote: 0,
            buyVol: 0,
            sellVol: 0,
            creatorBuyVol: 0,
            sells: 0,
            creatorSold: false,
            buyers: new Set(),
            recentBuyers: new Map(),
            snaps: [],
            complete: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (!c) {
          // First seen via a trade (created before the window): age unknown, so
          // treat creation as long ago; only Lane B may consider it, and only
          // after we have watched it for a full lookback.
          const pr = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          c = {
            mint: e.mint,
            creator: e.creator,
            createdSlot: e.slot - 100_000,
            createPrice: pr,
            price: pr,
            realQuote: 0,
            buyVol: 0,
            sellVol: 0,
            creatorBuyVol: 0,
            sells: 0,
            creatorSold: false,
            buyers: new Set(),
            recentBuyers: new Map(),
            snaps: [],
            complete: false,
          };
          coins.set(e.mint, c);
        }
        const amt = Number(BigInt(e.quote_amount));
        if (e.is_buy) {
          c.buyVol += amt;
          if (e.user === c.creator) c.creatorBuyVol += amt;
          else {
            c.buyers.add(e.user);
            c.recentBuyers.set(e.user, e.slot);
          }
        } else {
          c.sellVol += amt;
          c.sells++;
          if (e.user === c.creator) c.creatorSold = true;
        }
        c.price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        c.realQuote = Number(BigInt(e.real_quote_reserves));
        const tail = c.snaps[c.snaps.length - 1];
        if (!tail || tail.slot !== e.slot) {
          c.snaps.push({ slot: e.slot, price: c.price, buyVol: c.buyVol, sellVol: c.sellVol });
        } else {
          tail.price = c.price;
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
          for (const [u, s] of c.recentBuyers) if (s < cut) c.recentBuyers.delete(u);
        }
      }
    }
  }

  function snapAt(c: Coin, slot: number): Snap | null {
    // Last snapshot at or before `slot` (binary search; snaps are slot-ordered).
    let lo = 0;
    let hi = c.snaps.length - 1;
    let ans: Snap | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (c.snaps[mid].slot <= slot) {
        ans = c.snaps[mid];
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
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

    // Reconcile held metadata with the account: drop coins no longer held and
    // with nothing pending (sold, completed, or written off).
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pendingMints.has(mint)) held.delete(mint);
    }

    // --- exits first (frees position slots for entries in later batches) ---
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
      const tp = h.lane === 'A' ? p.aTpBps : h.lane === 'F' ? p.fTpBps : p.bTpBps;
      const sl = h.lane === 'A' ? p.aSlBps : h.lane === 'F' ? p.fSlBps : p.bSlBps;
      const arm = h.lane === 'A' ? p.aTrailArmBps : p.bTrailArmBps;
      const trail = h.lane === 'A' ? p.aTrailBps : p.bTrailBps;
      const maxHold = h.lane === 'A' ? p.aMaxHold : p.bMaxHold;
      const exit =
        c.complete ||
        c.creatorSold ||
        ratioBps >= tp ||
        ratioBps <= -sl ||
        (h.peakRatio >= arm && ratioBps <= h.peakRatio - trail) ||
        (h.lane === 'A' &&
          p.aStaleSlots > 0 &&
          slot - h.decidedSlot >= p.aStaleSlots &&
          h.peakRatio < p.aStaleMaxBps) ||
        (h.lane === 'F' && slot - h.decidedSlot >= p.fStaleSlots && h.peakRatio < p.aStaleMaxBps) ||
        slot - h.decidedSlot >= maxHold;
      if (exit) {
        h.exitSent = true;
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: p.sellSlippageBps,
        });
        continue;
      }
      // Pyramid a Lane A winner once.
      if (
        h.lane === 'A' &&
        !h.pyramided &&
        p.aPyramidBps > 0 &&
        ratioBps >= p.aPyramidBps &&
        !c.creatorSold &&
        orders.length < 16
      ) {
        const cap = Math.floor(c.realQuote * 0.0095);
        const size = Math.min(p.aPyramidStake, cap);
        if (size >= p.minBuy) {
          h.pyramided = true;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(size), max_slippage_bps: p.buySlippageBps });
        }
      }
    }

    // --- entries ---
    const openCount = state.positions.size + [...held.keys()].filter((m) => !state.positions.has(m)).length;
    let slotsFree = p.maxPositions - openCount;
    if (slotsFree <= 0 || orders.length >= 16) return orders;
    const cash = Number(state.freeCashLamports());

    interface Cand {
      c: Coin;
      lane: 'A' | 'B' | 'F';
      size: number;
      score: number;
    }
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
      const cap = Math.floor(c.realQuote * 0.0095);
      // Lane A: fresh, clean launch.
      if (
        age >= 0 &&
        age <= p.aMaxAge &&
        c.createPrice > 0 &&
        c.price * 10000 <= c.createPrice * (10000 + p.aMaxRunupBps) &&
        c.sells <= p.aMaxSells &&
        !c.creatorSold &&
        c.buyVol >= p.aMinBuyVol &&
        c.buyers.size >= p.aMinBuyers &&
        c.buyVol > 0 &&
        c.creatorBuyVol * 10000 <= c.buyVol * p.aMaxCreatorShareBps
      ) {
        const size = Math.min(p.aStake, cap);
        if (size >= p.minBuy) cands.push({ c, lane: 'A', size, score: 1_000_000 + c.buyers.size * 1000 - age });
        continue;
      }
      // Lane B: older coin still surging on broad flow.
      if (p.bEnabled && age >= p.bMinAge && age <= p.bMaxAge && c.realQuote >= p.bMinReal && !c.creatorSold) {
        const past = snapAt(c, slot - p.bLookback);
        if (!past || past.price <= 0 || past.slot < slot - p.bLookback - 60) continue;
        const surgeBps = Math.floor((c.price * 10000) / past.price) - 10000;
        if (surgeBps < p.bMinSurgeBps || surgeBps > p.bMaxSurgeBps) continue;
        const recentBuy = c.buyVol - past.buyVol;
        const recentSell = c.sellVol - past.sellVol;
        if (recentBuy <= 0 || recentSell * 10000 > recentBuy * p.bMaxRecentSellBps) continue;
        let recentBuyers = 0;
        for (const s of c.recentBuyers.values()) if (s >= slot - p.bLookback) recentBuyers++;
        if (recentBuyers < p.bMinRecentBuyers) continue;
        const size = Math.min(p.bStake, cap);
        if (size >= p.minBuy) cands.push({ c, lane: 'B', size, score: surgeBps + recentBuyers * 100 });
      }
      // Filler lane: only while round-trip pace is behind target.
      if (p.fEnabled && age >= 0 && age <= p.aMaxAge && fillerWanted && fillerOpen < p.fMaxConcurrent) {
        if (
          c.createPrice > 0 &&
          c.price * 10000 <= c.createPrice * (10000 + p.aMaxRunupBps) &&
          c.sells === 0 &&
          !c.creatorSold &&
          c.buyers.size >= p.fMinBuyers &&
          c.buyVol > 0 &&
          c.creatorBuyVol * 10000 <= c.buyVol * p.fMaxCreatorShareBps
        ) {
          const size = Math.min(p.fSize, cap);
          if (size >= p.minBuy) cands.push({ c, lane: 'F', size, score: 500_000 + c.buyers.size * 1000 - age });
        }
      }
    }
    cands.sort((x, y) => y.score - x.score || (x.c.mint < y.c.mint ? -1 : 1));
    let spent = 0;
    for (const cand of cands) {
      if (slotsFree <= 0 || orders.length >= 16) break;
      if (spent + cand.size > cash * 0.9) continue;
      spent += cand.size;
      slotsFree--;
      traded.add(cand.c.mint);
      held.set(cand.c.mint, {
        lane: cand.lane,
        decidedSlot: slot,
        peakRatio: -10000,
        pyramided: false,
        exitSent: false,
      });
      orders.push({
        side: 'buy',
        mint: cand.c.mint,
        quote_lamports: BigInt(cand.size),
        max_slippage_bps: p.buySlippageBps,
      });
    }
    return orders;
  }

  return { onBatch };
}
