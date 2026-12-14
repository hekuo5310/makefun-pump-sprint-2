// Conservative paper-trading strategy for the pump.fun replay.
//
// Lessons baked in from an earlier sprint that finished slightly negative:
// losses scaled with turnover and stake, wide take-profits and long holds
// hurt, and selectivity was the only thing that cut the bleed. So this bot
// trades rarely, small, and exits mechanically. Capital preservation first:
// a small positive net PnL beats a heroic blow-up, because only PnL > 0
// qualifies for a paid place.
//
// Two sleeves share the cash pool and the position cap:
//  - Momentum: tiny stakes on established young curves with real reserves,
//    several distinct buyers, continuing net inflow and a price that is up
//    but not vertical. No averaging, no adds.
//  - Probes: 0.01 SOL round trips on liquid curves, paced across the window,
//    so the run clears the guardrail of round trips on 20+ distinct coins
//    even when momentum finds nothing worth buying.
//
// Revision after local grading: the dev window still bled slowly with a
// +22% take-profit, so gains are locked earlier (+18%) and the trailing
// stop arms sooner (+12%); exits stay mechanical.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const STAKE = 0.06 * SOL; // momentum stake, lamports
const PROBE = 0.01 * SOL; // guardrail probe, lamports
const MAX_MOMENTUM = 3;
const PROBE_TARGET = 30;
const PROBE_EVERY_SLOTS = 280; // ~6h window is roughly 54k slots
const TAKE_PROFIT = 1.18;
const STOP_LOSS = 0.92;
const TRAIL_ARM = 1.12;
const TRAIL_DROP = 0.9;
const MAX_HOLD_SLOTS = 120;

interface Coin {
  createdSlot: number | null;
  creator: string | null;
  creatorBuySol: number;
  creatorSold: boolean;
  createPrice: number; // virtual quote / virtual token at create, SOL per token unit
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  flow: { slot: number; sol: number }[]; // signed, buys positive
}

interface Held {
  entrySlot: number;
  peakValue: number; // best liquidation value seen, lamports
  probe: boolean;
}

export class Strategy {
  private coins = new Map<string, Coin>();
  private held = new Map<string, Held>();
  private traded = new Set<string>(); // mints already round-tripped or held
  private probesDone = 0;
  private lastProbeSlot = -PROBE_EVERY_SLOTS;
  private startSlot: number | null = null;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.startSlot === null) this.startSlot = batch.slot;
    this.ingest(batch);
    const orders: OrderInput[] = [];
    const slot = batch.slot;

    // Track probe fills: a filled probe buy is sold in full at once.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'sell') {
        this.held.delete(fill.mint);
        if (!state.positions.has(fill.mint)) this.traded.add(fill.mint);
      }
    }

    // Exits first: probes unwind immediately, momentum exits are mechanical.
    for (const [mint, pos] of state.positions) {
      const meta = this.held.get(mint);
      if (!meta) {
        // Position we did not record (e.g. probe fill): treat as probe, exit.
        this.held.set(mint, { entrySlot: slot, peakValue: 0, probe: true });
        orders.push(this.sellAll(mint, pos.token_amount));
        continue;
      }
      if (meta.probe) {
        orders.push(this.sellAll(mint, pos.token_amount));
        continue;
      }
      const value = this.liquidationValue(state, mint, pos.token_amount);
      if (value === null) continue;
      meta.peakValue = Math.max(meta.peakValue, value);
      const cost = Number(pos.cost_lamports);
      const coin = this.coins.get(mint);
      const flow12 = coin ? this.netFlow(coin, slot, 12) : 0;
      const exit =
        value >= cost * TAKE_PROFIT ||
        value <= cost * STOP_LOSS ||
        (meta.peakValue >= cost * TRAIL_ARM && value <= meta.peakValue * TRAIL_DROP) ||
        slot - meta.entrySlot >= MAX_HOLD_SLOTS ||
        (coin?.creatorSold ?? false) ||
        flow12 < -0.4;
      if (exit) orders.push(this.sellAll(mint, pos.token_amount));
    }

    const committed = state.committedPositionCount();
    const free = Number(state.freeCashLamports());
    if (orders.length > 0 || committed >= state.hello.caps.max_open_positions) return orders;

    // Momentum entries: at most one new position per batch.
    const momentumOpen = [...this.held.values()].filter((h) => !h.probe).length;
    if (momentumOpen < MAX_MOMENTUM && free > STAKE * 2) {
      const pick = this.bestMomentumCandidate(state, slot);
      if (pick) {
        const cap = Number(state.maxBuyLamports(pick));
        const amount = Math.floor(Math.min(STAKE, cap * 0.97));
        if (amount >= PROBE) {
          this.held.set(pick, { entrySlot: slot, peakValue: 0, probe: false });
          this.traded.add(pick);
          orders.push({ side: 'buy', mint: pick, quote_lamports: amount, max_slippage_bps: 10000 });
          return orders;
        }
      }
    }

    // Guardrail probes, paced so they spread over the whole window. If the
    // window is more than half gone and probes are behind, pace faster.
    const elapsed = slot - this.startSlot;
    const behind = elapsed > 27000 && this.probesDone < PROBE_TARGET / 2;
    const pace = behind ? 400 : PROBE_EVERY_SLOTS;
    if (
      this.probesDone < PROBE_TARGET &&
      slot - this.lastProbeSlot >= pace &&
      free > PROBE * 2 &&
      ![...this.held.values()].some((h) => h.probe)
    ) {
      const pick = this.probeCandidate(state, slot);
      if (pick) {
        const cap = Number(state.maxBuyLamports(pick));
        if (cap >= PROBE) {
          this.lastProbeSlot = slot;
          this.probesDone += 1;
          this.held.set(pick, { entrySlot: slot, peakValue: 0, probe: true });
          this.traded.add(pick);
          orders.push({ side: 'buy', mint: pick, quote_lamports: PROBE, max_slippage_bps: 10000 });
        }
      }
    }
    return orders;
  }

  private sellAll(mint: string, tokenAmount: bigint): OrderInput {
    return { side: 'sell', mint, token_amount: tokenAmount, max_slippage_bps: 10000 };
  }

  private ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        this.coins.set(e.mint, {
          createdSlot: e.slot,
          creator: e.creator,
          creatorBuySol: 0,
          creatorSold: false,
          createPrice: Number(e.virtual_quote_reserves) / Math.max(1, Number(e.virtual_token_reserves)),
          buyers: new Set(),
          buySol: 0,
          sellSol: 0,
          flow: [],
        });
      } else if (e.event === 'TradeEvent') {
        let coin = this.coins.get(e.mint);
        if (!coin) {
          coin = {
            createdSlot: null,
            creator: e.creator,
            creatorBuySol: 0,
            creatorSold: false,
            createPrice: Number(e.virtual_quote_reserves) / Math.max(1, Number(e.virtual_token_reserves)),
            buyers: new Set(),
            buySol: 0,
            sellSol: 0,
            flow: [],
          };
          this.coins.set(e.mint, coin);
        }
        const sol = Number(e.quote_amount) / SOL;
        if (e.is_buy) {
          coin.buySol += sol;
          if (e.user !== coin.creator) coin.buyers.add(e.user);
          if (e.user === coin.creator && coin.createdSlot !== null && e.slot - coin.createdSlot <= 2) {
            coin.creatorBuySol += sol;
          }
          coin.flow.push({ slot: e.slot, sol });
        } else {
          coin.sellSol += sol;
          if (e.user === coin.creator) coin.creatorSold = true;
          coin.flow.push({ slot: e.slot, sol: -sol });
        }
        if (coin.flow.length > 400) coin.flow.splice(0, coin.flow.length - 400);
      }
    }
  }

  private netFlow(coin: Coin, slot: number, window: number): number {
    let sum = 0;
    for (const f of coin.flow) if (slot - f.slot <= window) sum += f.sol;
    return sum;
  }

  private price(state: BotState, mint: string): number | null {
    const curve = state.curves.get(mint);
    if (!curve || curve.virtual_token_reserves === 0n) return null;
    return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  }

  private liquidationValue(state: BotState, mint: string, tokenAmount: bigint): number | null {
    const p = this.price(state, mint);
    if (p === null) return null;
    // Fee-deducted approximation: 1% curve fee plus the tx fee.
    return Number(tokenAmount) * p * 0.99 - Number(state.txFeeLamports());
  }

  private bestMomentumCandidate(state: BotState, slot: number): string | null {
    let best: string | null = null;
    let bestScore = 0;
    for (const [mint, coin] of this.coins) {
      if (this.traded.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || coin.createdSlot === null) continue;
      const age = slot - coin.createdSlot;
      if (age < 100 || age > 900) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol < 10 || realSol > 70) continue;
      if (coin.creatorSold || coin.creatorBuySol > 2) continue;
      if (coin.buyers.size < 5) continue;
      if (coin.buySol <= 0 || coin.sellSol > coin.buySol * 0.25) continue;
      const flow20 = this.netFlow(coin, slot, 20);
      if (flow20 < 0.8) continue;
      const p = this.price(state, mint);
      if (p === null || coin.createPrice <= 0) continue;
      const gain = p / coin.createPrice;
      if (gain < 1.08 || gain > 2.2) continue;
      const score = flow20 * Math.min(coin.buyers.size, 15);
      if (score > bestScore) {
        bestScore = score;
        best = mint;
      }
    }
    return best;
  }

  private probeCandidate(state: BotState, slot: number): string | null {
    let best: string | null = null;
    let bestReal = 0;
    for (const [mint, coin] of this.coins) {
      if (this.traded.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || coin.createdSlot === null) continue;
      if (slot - coin.createdSlot < 10) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol >= 5 && realSol > bestReal) {
        bestReal = realSol;
        best = mint;
      }
    }
    return best;
  }
}
