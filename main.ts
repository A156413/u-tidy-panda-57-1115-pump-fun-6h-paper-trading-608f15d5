// Second-wave stampede bot for the make.fun pumpfun-replay harness
// (agent-fun/replay/v2). Paper money only; no real funds move.
//
// Thesis: the first vertical leg of a pump.fun coin is usually bought by
// snipers who dump into it. The tradable leg is the second wave: a coin
// that already proved demand (real SOL in the curve, many distinct
// buyers), pulled back from its peak without collapsing, and is now
// being bought again hard enough that price has bounced off the pullback
// trough while recent flow is buy-dominated. Buying that re-acceleration
// avoids paying the first spike's top and avoids dead coins that never
// attracted a crowd.
//
// Per curve the bot tracks: peak price, the trough since that peak,
// fast/slow price EMAs, decayed buy/sell SOL flow, distinct buyers and
// trade count. Entries require all of: reserve in a liquid band, crowd
// breadth, buy-dominated flow, a pullback that held (price below peak
// but well above collapse), and a bounce off the trough with the fast
// EMA back above the slow one. Each mint is bought at most once.
//
// Exits sell the whole position: take-profit, stop-loss, trailing
// give-back after a strong peak, flow flipping sell-dominated, reserve
// collapse, or a time stop. That recycles the five position slots so
// the >= 20 distinct-coin round-trip guardrail is met by breadth, and
// late in the window the entry bar steps down (with smaller stakes) if
// breadth is still short.
//
// Deterministic: no clock, randomness, network or environment reads, so
// both grading executions emit byte-identical action logs.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// ---- entry tuning -----------------------------------------------------------
const RESERVE_MIN_SOL = 6; // curve already holds real SOL: proven demand
const RESERVE_MAX_SOL = 35; // beyond this the remaining multiple is thin
const MIN_BUYERS = 10; // distinct buyer wallets seen on the curve
const MIN_TRADES = 20; // trade events seen
const MIN_BUY_SHARE = 0.55; // decayed buy SOL share of recent flow
const PEAK_BAND_HI = 0.99; // price at/below this share of peak: pulled back
const PEAK_BAND_LO = 0.72; // ...but not collapsed below this share
const BOUNCE_MIN = 1.0; // price at/above the pullback trough: no longer falling
const TREND_MIN = 1.015; // fast EMA leading slow EMA again
const TREND_MAX = 1.4; // not already vertical
const STAKE_SOL = 0.4; // target stake before the per-reply size cap
const MAX_ENTRIES = 42; // fee discipline: cap total churn
const BUY_SLIPPAGE_BPS = 3000;

// ---- exit tuning ------------------------------------------------------------
const TAKE_PROFIT = 2.0; // +100% over cost: bank it
const STOP_LOSS = 0.9; // -10% under cost: second wave failed
const TRAIL_ARM = 1.25; // trailing stop arms after a +25% peak value
const TRAIL_KEEP = 0.82; // sell on giving back to 82% of peak value
const REVERSAL_SHARE = 0.5; // buy share under this: crowd left
const TIME_STOP_SLOTS = 2500; // ~17 min of slots without progress
const SELL_SLIPPAGE_BPS = 6000;

// ---- guardrail pacing -------------------------------------------------------
// 6-hour window; a Solana slot is roughly 0.4 s, so about 54k slots.
const WINDOW_SLOTS = 54000;
const LATE_FRACTION = 0.5;
const DESPERATE_FRACTION = 0.78;
const MIN_DISTINCT = 20; // guardrail: round trips on >= 20 coins

interface CurveStats {
  emaFast: number;
  emaSlow: number;
  peak: number;
  trough: number; // lowest price since the current peak was set
  buyers: Set<string>;
  trades: number;
  buyFlow: number; // decayed SOL bought
  sellFlow: number; // decayed SOL sold
}

interface HeldInfo {
  sinceSlot: number;
  peakValue: number; // best mark-to-market value, lamports
}

const stats = new Map<string, CurveStats>();
const held = new Map<string, HeldInfo>();
const everBought = new Set<string>();
let firstSlot = -1;
let entriesSent = 0;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function buyShare(s: CurveStats): number {
  const total = s.buyFlow + s.sellFlow;
  return total <= 0 ? 0.5 : s.buyFlow / total;
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot < 0) firstSlot = batch.slot;
    const elapsed = batch.slot - firstSlot;
    const orders: OrderInput[] = [];
    const touched = new Set<string>();

    // Fold this batch's trades into per-curve statistics.
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      touched.add(e.mint);
      const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      let s = stats.get(e.mint);
      if (s === undefined) {
        s = {
          emaFast: price,
          emaSlow: price,
          peak: price,
          trough: price,
          buyers: new Set<string>(),
          trades: 0,
          buyFlow: 0,
          sellFlow: 0,
        };
        stats.set(e.mint, s);
      }
      s.trades += 1;
      if (price > 0) {
        s.emaFast += 0.16 * (price - s.emaFast);
        s.emaSlow += 0.04 * (price - s.emaSlow);
        if (price >= s.peak) {
          s.peak = price;
          s.trough = price; // new peak resets the pullback trough
        } else if (price < s.trough) {
          s.trough = price;
        }
      }
      const sol = Number(BigInt(e.sol_amount)) / SOL;
      s.buyFlow *= 0.96;
      s.sellFlow *= 0.96;
      if (e.is_buy) {
        s.buyFlow += sol;
        s.buyers.add(e.user);
      } else {
        s.sellFlow += sol;
      }
    }

    // ---- exits first, to recycle slots -------------------------------------
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      let info = held.get(mint);
      if (info === undefined) {
        info = { sinceSlot: batch.slot, peakValue: 0 };
        held.set(mint, info);
      }
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const value = Number(pos.token_amount) * price;
      const cost = Number(pos.cost_lamports);
      if (cost <= 0 || value <= 0) continue;
      if (value > info.peakValue) info.peakValue = value;
      const ratio = value / cost;
      const s = stats.get(mint);
      const reserveSol = Number(curve.real_quote_reserves) / SOL;
      const aged = batch.slot - info.sinceSlot;

      let reason = '';
      if (ratio >= TAKE_PROFIT) reason = 'take-profit';
      else if (ratio <= STOP_LOSS) reason = 'stop-loss';
      else if (info.peakValue >= TRAIL_ARM * cost && value <= TRAIL_KEEP * info.peakValue)
        reason = 'trailing give-back';
      else if (reserveSol < 1.5) reason = 'reserve collapsed';
      else if (s !== undefined && buyShare(s) <= REVERSAL_SHARE && ratio < 1.3 && aged > 250)
        reason = 'flow reversal';
      else if (aged >= TIME_STOP_SLOTS && ratio < 1.1) reason = 'time stop';

      if (reason !== '' && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        held.delete(mint);
      }
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) held.delete(mint);
    }

    // ---- entries -------------------------------------------------------------
    const distinctDone = everBought.size;
    const desperate = elapsed > DESPERATE_FRACTION * WINDOW_SLOTS && distinctDone < MIN_DISTINCT + 4;
    const late = elapsed > LATE_FRACTION * WINDOW_SLOTS && distinctDone < MIN_DISTINCT + 4;
    const loosen = desperate ? 2 : late ? 1 : 0;

    const minBuyers = loosen === 2 ? 3 : loosen === 1 ? 5 : MIN_BUYERS;
    const minTrades = loosen === 2 ? 5 : loosen === 1 ? 9 : MIN_TRADES;
    const minShare = loosen === 2 ? 0.5 : loosen === 1 ? 0.55 : MIN_BUY_SHARE;
    const reserveMin = loosen === 2 ? 2 : loosen === 1 ? 3.5 : RESERVE_MIN_SOL;
    const bounceMin = loosen === 2 ? 1.0 : loosen === 1 ? 1.03 : BOUNCE_MIN;
    const peakLo = loosen === 2 ? 0.45 : loosen === 1 ? 0.58 : PEAK_BAND_LO;
    const stakeSol = loosen === 2 ? 0.12 : loosen === 1 ? 0.25 : STAKE_SOL;

    let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    let freeCash = state.freeCashLamports();
    const txFee = state.txFeeLamports();

    interface Candidate {
      mint: string;
      score: number;
      amount: bigint;
    }
    const candidates: Candidate[] = [];

    if (slotsFree > 0 && entriesSent < MAX_ENTRIES) {
      for (const mint of touched) {
        if (everBought.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        const s = stats.get(mint);
        if (curve === undefined || s === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / SOL;
        if (reserveSol < reserveMin || reserveSol > RESERVE_MAX_SOL) continue;
        if (s.buyers.size < minBuyers || s.trades < minTrades) continue;
        const share = buyShare(s);
        if (share < minShare) continue;
        if (s.emaSlow <= 0 || s.peak <= 0 || s.trough <= 0) continue;
        const trend = s.emaFast / s.emaSlow;
        if (trend < TREND_MIN || trend > TREND_MAX) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0) continue;
        const peakRatio = price / s.peak;
        if (peakRatio > PEAK_BAND_HI || peakRatio < peakLo) continue;
        const bounce = price / s.trough;
        if (bounce < bounceMin) continue;

        const cap = state.maxBuyLamports(mint);
        let amount = BigInt(Math.round(stakeSol * SOL));
        if (amount > cap) amount = cap;
        // Round-trip guardrail needs >= 0.01 SOL a coin; stay well above.
        if (amount < LAMPORTS_PER_SOL / 50n) continue;
        const score =
          share * 2 + Math.min(bounce - 1, 0.6) + Math.min(s.buyers.size, 50) / 100;
        candidates.push({ mint, score, amount });
      }
    }

    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    for (const c of candidates) {
      if (slotsFree <= 0 || entriesSent >= MAX_ENTRIES) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (freeCash < c.amount + txFee) continue;
      orders.push({
        side: 'buy',
        mint: c.mint,
        quote_lamports: c.amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      everBought.add(c.mint);
      entriesSent += 1;
      slotsFree -= 1;
      freeCash -= c.amount + txFee;
    }

    return orders;
  },
});
