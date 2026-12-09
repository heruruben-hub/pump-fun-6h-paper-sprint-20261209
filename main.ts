// Six-hour paper sprint bot: small, defensive momentum rotation.
//
// The hello message fixes the caps (5 open positions, 16 orders per batch,
// each buy at most 100 bps of a coin's real reserve); every batch then
// carries chain events for a slot and expects one orders reply. This bot
// only buys young coins whose tape already shows several distinct buyers
// and net buying, sizes each trade at about 0.015 SOL (never under the
// 0.01 SOL round-trip floor), and exits fast: +25% take profit, -5% stop,
// a trailing exit once up 12%, a creator sell, staleness, or 25 slots held.
// If few coins have been bought deep into the window, entry filters loosen
// in two steps so the 20-coin round-trip guardrail stays reachable.
// Deterministic: decisions are a pure function of the batches seen.
import { runBot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const BPS = 10_000n;
const CURVE_FEE_BPS = 125n; // 95 protocol + 30 creator, fallback rates
const TARGET_STAKE = 15_000_000n; // 0.015 SOL of the 10 SOL paper stack
const MIN_STAKE = 12_000_000n; // above the 0.01 SOL round-trip minimum
const MAX_NEW_PER_BATCH = 1;
const TP_BPS = 2_500n;
const SL_BPS = 500n;
const TRAIL_ARM_BPS = 1_200n;
const TRAIL_GIVEBACK_BPS = 600n;
const MAX_HOLD_SLOTS = 25;
const STALE_SLOTS = 12;
const SLIPPAGE_BPS = 10_000;

interface Tape {
  mint: Pubkey;
  creator: Pubkey;
  bornSlot: number;
  startQuote: bigint;
  startToken: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  buySol: bigint;
  sellSol: bigint;
  creatorSold: boolean;
  lastTradeSlot: number;
  settled: boolean; // bought already, expired, or completed: never (re)enter
}

interface Holding {
  openedSlot: number;
  peakValue: bigint;
  creatorSoldAtOpen: boolean;
}

const tapes = new Map<Pubkey, Tape>();
const holdings = new Map<Pubkey, Holding>();
const exitsSent = new Set<Pubkey>();
let firstSlot = -1;
let boughtCount = 0;

/** Lamports a full sell would return now, curve fees deducted, before tx fee. */
function exitValue(tokens: bigint, virtualQuote: bigint, virtualToken: bigint): bigint {
  if (tokens <= 0n || virtualToken <= 0n) return 0n;
  const gross = (tokens * virtualQuote) / (virtualToken + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

function pending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

/** Entry strictness for this point in the window: 0 strict, 1/2 loosened. */
function loosenLevel(slot: number): number {
  if (firstSlot < 0) return 0;
  const elapsed = slot - firstSlot;
  if (elapsed > 40_000 && boughtCount < 24) return 2;
  if (elapsed > 18_000 && boughtCount < 26) return 1;
  return 0;
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot < 0) firstSlot = batch.slot;

    // Fold this batch's events into the per-coin tape.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!tapes.has(e.mint)) {
          tapes.set(e.mint, {
            mint: e.mint,
            creator: e.creator,
            bornSlot: e.slot,
            startQuote: BigInt(e.virtual_quote_reserves),
            startToken: BigInt(e.virtual_token_reserves),
            trades: 0,
            buyers: new Set(),
            buySol: 0n,
            sellSol: 0n,
            creatorSold: false,
            lastTradeSlot: e.slot,
            settled: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        const t = tapes.get(e.mint);
        if (t === undefined) continue;
        const sol = BigInt(e.sol_amount);
        t.trades += 1;
        t.lastTradeSlot = e.slot;
        if (e.is_buy) {
          t.buySol += sol;
          if (e.user !== t.creator) t.buyers.add(e.user);
        } else if (e.user === t.creator) {
          t.creatorSold = true;
        } else {
          t.sellSol += sol;
        }
      } else {
        const t = tapes.get(e.mint);
        if (t !== undefined) t.settled = true;
      }
    }

    // Sync holding bookkeeping with fills and live positions.
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        holdings.delete(f.mint);
        exitsSent.delete(f.mint);
      } else if (f.side === 'buy' && f.status === 'filled' && !holdings.has(f.mint)) {
        holdings.set(f.mint, {
          openedSlot: f.slot,
          peakValue: 0n,
          creatorSoldAtOpen: tapes.get(f.mint)?.creatorSold ?? false,
        });
      }
    }
    for (const mint of [...exitsSent]) {
      if (!pending(state, mint, 'sell')) exitsSent.delete(mint);
    }
    for (const mint of [...holdings.keys()]) {
      if (!state.positions.has(mint) && !exitsSent.has(mint) && !pending(state, mint, 'buy')) {
        holdings.delete(mint);
      }
    }

    const orders: OrderInput[] = [];
    const orderCap = Math.min(state.hello.caps.max_orders_per_batch, 16);
    const txFee = state.txFeeLamports();

    // Exits first, so a slot's orders never crowd out risk reduction.
    for (const [mint, pos] of state.positions) {
      if (orders.length >= orderCap) break;
      if (exitsSent.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      let h = holdings.get(mint);
      if (h === undefined) {
        h = {
          openedSlot: state.slot,
          peakValue: 0n,
          creatorSoldAtOpen: tapes.get(mint)?.creatorSold ?? false,
        };
        holdings.set(mint, h);
      }
      const value = exitValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - txFee;
      if (value > h.peakValue) h.peakValue = value;
      const cost = pos.cost_lamports;
      let exit = state.slot - h.openedSlot >= MAX_HOLD_SLOTS;
      if (cost > 0n) {
        if (value * BPS >= cost * (BPS + TP_BPS)) exit = true;
        if (value * BPS <= cost * (BPS - SL_BPS)) exit = true;
        if (
          h.peakValue * BPS >= cost * (BPS + TRAIL_ARM_BPS) &&
          value * BPS <= h.peakValue * (BPS - TRAIL_GIVEBACK_BPS)
        ) {
          exit = true;
        }
      }
      const t = tapes.get(mint);
      if (t !== undefined) {
        if (t.creatorSold && !h.creatorSoldAtOpen) exit = true;
        if (state.slot - t.lastTradeSlot >= STALE_SLOTS) exit = true;
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SLIPPAGE_BPS });
      exitsSent.add(mint);
    }

    // Entries: rank qualifying young coins, best tape first, mint as tiebreak.
    const level = loosenLevel(state.slot);
    const minTrades = level === 0 ? 10 : level === 1 ? 4 : 2;
    const minBuyers = level === 0 ? 6 : level === 1 ? 3 : 2;
    const maxAge = level === 0 ? 50 : level === 1 ? 180 : 400;
    const minRunupBps = level === 0 ? 500n : level === 1 ? 0n : -500n;
    const maxRunupBps = level === 0 ? 2_200n : 5_000n;
    const minRealReserve = level === 0 ? 2_500_000_000n : level === 1 ? 1_200_000_000n : 1_000_000_000n;

    interface Candidate { tape: Tape; score: bigint }
    const candidates: Candidate[] = [];
    for (const t of tapes.values()) {
      if (t.settled || t.creatorSold) continue;
      const age = state.slot - t.bornSlot;
      if (age > maxAge) {
        if (!state.positions.has(t.mint)) t.settled = true;
        continue;
      }
      if (age < 2 || t.trades < minTrades || t.buyers.size < minBuyers) continue;
      if (t.buySol <= t.sellSol) continue;
      const curve = state.curves.get(t.mint);
      if (curve === undefined || curve.complete) continue;
      if (curve.real_quote_reserves < minRealReserve) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (vq <= 0n || vt <= 0n || t.startQuote <= 0n || t.startToken <= 0n) continue;
      const runupBps = (vq * t.startToken * BPS) / (vt * t.startQuote) - BPS;
      if (runupBps < minRunupBps || runupBps > maxRunupBps) continue;
      const score = BigInt(t.buyers.size) * 1_000_000_000n + (t.buySol - t.sellSol);
      candidates.push({ tape: t, score });
    }
    candidates.sort((a, b) =>
      a.score !== b.score ? (a.score > b.score ? -1 : 1) : a.tape.mint < b.tape.mint ? -1 : 1,
    );

    let freeCash = state.freeCashLamports();
    let openCount = state.committedPositionCount();
    let newBuys = 0;
    for (const { tape: t } of candidates) {
      if (orders.length >= orderCap || newBuys >= MAX_NEW_PER_BATCH) break;
      if (openCount >= state.hello.caps.max_open_positions) break;
      if (state.positions.has(t.mint) || pending(state, t.mint, 'buy')) continue;
      const cap = state.maxBuyLamports(t.mint);
      const stake = TARGET_STAKE < cap ? TARGET_STAKE : cap;
      if (stake < MIN_STAKE) continue;
      if (freeCash < stake + txFee) continue;
      orders.push({ side: 'buy', mint: t.mint, quote_lamports: stake, max_slippage_bps: SLIPPAGE_BPS });
      t.settled = true;
      boughtCount += 1;
      newBuys += 1;
      openCount += 1;
      freeCash -= stake + txFee;
    }

    // Prune settled tapes we no longer hold, keeping the scan bounded.
    for (const [mint, t] of tapes) {
      if (!t.settled) continue;
      if (state.positions.has(mint) || pending(state, mint, 'buy')) continue;
      tapes.delete(mint);
    }
    return orders;
  },
});
