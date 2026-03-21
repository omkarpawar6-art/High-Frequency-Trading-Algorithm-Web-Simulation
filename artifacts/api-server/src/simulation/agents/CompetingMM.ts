/**
 * Competing Market Maker Agent
 *
 * Uses the same spread formula as the primary MM but with different risk
 * appetite, latency, and inventory management parameters. Creates realistic
 * competition where multiple MMs narrow each other's spreads.
 */
import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill, PerformanceMetrics } from "../types.js";

let orderId = 0;
const newId = (pfx: string) => `${pfx}-${++orderId}`;

export interface CMMProfile {
  id: string;
  displayName: string;
  latencyMultiplier: number;    // relative to mmLatencyMs (e.g. 1.5 = 1.5×)
  spreadMultiplier: number;     // applied to base half-spread
  k1Multiplier: number;         // vol sensitivity multiplier
  k2Multiplier: number;         // inventory sensitivity multiplier
  k3Multiplier: number;         // bias multiplier
  quoteSizeMultiplier: number;
  maxInventoryMultiplier: number;
  adaptiveSpread: boolean;      // widens spread when adverse fill rate is high
}

export const CMM_PROFILES: CMMProfile[] = [
  {
    id: "cmm-0",
    displayName: "Aggressor MM",
    latencyMultiplier: 1.5,
    spreadMultiplier: 0.72,    // tighter spread → more flow but more adverse selection
    k1Multiplier: 0.8,
    k2Multiplier: 0.6,
    k3Multiplier: 1.2,
    quoteSizeMultiplier: 1.4,
    maxInventoryMultiplier: 1.2,
    adaptiveSpread: false,
  },
  {
    id: "cmm-1",
    displayName: "Defensive MM",
    latencyMultiplier: 2.5,
    spreadMultiplier: 1.40,    // wider spread → less flow but safer
    k1Multiplier: 2.0,
    k2Multiplier: 2.5,
    k3Multiplier: 1.5,
    quoteSizeMultiplier: 0.8,
    maxInventoryMultiplier: 0.6,
    adaptiveSpread: true,
  },
  {
    id: "cmm-2",
    displayName: "Adaptive MM",
    latencyMultiplier: 1.8,
    spreadMultiplier: 1.05,
    k1Multiplier: 1.2,
    k2Multiplier: 1.0,
    k3Multiplier: 1.0,
    quoteSizeMultiplier: 1.0,
    maxInventoryMultiplier: 1.0,
    adaptiveSpread: true,
  },
];

export class CompetingMM {
  readonly type = "competingMM" as const;
  readonly id: string;
  readonly profile: CMMProfile;

  private position  = 0;
  private cash      = 0;
  private avgCost   = 142.50;
  private realizedPnL  = 0;
  private spreadCapture = 0;
  private adverseCount = 0;    // recent adverse fills (for adaptive spread)
  private totalFills = 0;
  private totalOrders = 0;
  private slippage = 0;
  private fills = 0;

  private activeBidId?: string;
  private activeAskId?: string;
  private lastQuoteBid = 0;
  private lastQuoteAsk = 0;
  private lastQuoteTick = -999;

  // Adaptive spread widening factor (increases when getting filled adversely)
  private adaptiveFactor = 1.0;
  private fillPnLs: number[] = [];
  private peakPnL = 0;
  private maxDrawdown = 0;

  constructor(profile: CMMProfile) {
    this.profile = profile;
    this.id      = profile.id;
  }

  getState(mid: number, config: SimConfig): AgentState {
    const inventoryPnL = this.position !== 0
      ? +(this.position * (mid - this.avgCost)).toFixed(2)
      : 0;
    const totalPnL = +(this.realizedPnL + inventoryPnL).toFixed(2);
    const latencyMs = +(config.mmLatencyMs * this.profile.latencyMultiplier).toFixed(2);

    const wins    = this.fillPnLs.filter(p => p > 0).length;
    const losses  = this.fillPnLs.filter(p => p < 0).length;
    const total   = wins + losses;
    const winRate = total > 0 ? +(wins / total * 100).toFixed(1) : 0;
    const avgProfit = total > 0 ? +(this.fillPnLs.reduce((a, b) => a + b, 0) / total).toFixed(3) : 0;

    const peak    = Math.max(this.peakPnL, totalPnL);
    if (totalPnL > this.peakPnL) this.peakPnL = totalPnL;
    const curDD   = Math.max(0, +(peak - totalPnL).toFixed(2));
    if (curDD > this.maxDrawdown) this.maxDrawdown = curDD;

    const perf: PerformanceMetrics = {
      sharpeRatio: 0,
      winRate,
      avgProfitPerTrade: avgProfit,
      maxDrawdown: this.maxDrawdown,
      currentDrawdown: curDD,
      peakPnL: +peak.toFixed(2),
      winCount: wins,
      lossCount: losses,
    };

    return {
      id: this.id,
      type: this.type,
      displayName: this.profile.displayName,
      latencyMs,
      position: this.position,
      cash: +this.cash.toFixed(2),
      avgCost: +this.avgCost.toFixed(3),
      realizedPnL: +this.realizedPnL.toFixed(2),
      inventoryPnL,
      totalPnL,
      slippage: +this.slippage.toFixed(2),
      fills: this.fills,
      fillRate: this.totalOrders > 0 ? +((this.fills / this.totalOrders) * 100).toFixed(1) : 0,
      perf,
      mmBid: +this.lastQuoteBid.toFixed(3),
      mmAsk: +this.lastQuoteAsk.toFixed(3),
      mmSpread: +(this.lastQuoteAsk - this.lastQuoteBid).toFixed(3),
      spreadCapture: +this.spreadCapture.toFixed(2),
    };
  }

  decideTick(
    tick: number,
    book: OrderBookSnapshot,
    volatility: number,
    config: SimConfig,
  ): { cancels: string[]; orders: LimitOrder[] } {
    const refreshTicks = config.mmQuoteRefreshTicks + Math.floor(this.profile.latencyMultiplier);
    if (tick - this.lastQuoteTick < refreshTicks) return { cancels: [], orders: [] };
    this.lastQuoteTick = tick;

    const mid = book.mid || 142.50;
    const inv  = this.position;
    const p    = this.profile;
    const maxInv = config.maxInventory * p.maxInventoryMultiplier;

    // Adaptive spread widens under adverse selection pressure
    const adaptMult = p.adaptiveSpread ? this.adaptiveFactor : 1.0;

    const halfSpread = Math.max(
      config.baseSpread * p.spreadMultiplier * adaptMult,
      config.baseSpread * p.spreadMultiplier * adaptMult
        + config.k1Volatility * p.k1Multiplier * volatility
        + config.k2Inventory  * p.k2Multiplier * Math.abs(inv),
    );
    const bias = config.k3Bias * p.k3Multiplier * inv;

    const bidPrice = Math.round((mid - halfSpread - bias) * 100) / 100;
    const askPrice = Math.round((mid + halfSpread - bias) * 100) / 100;

    if (bidPrice >= askPrice) return { cancels: [], orders: [] };

    const now = Date.now();
    const latMs = config.mmLatencyMs * p.latencyMultiplier;
    const bidId = newId(p.id);
    const askId = newId(p.id);

    const cancels: string[] = [];
    if (this.activeBidId) cancels.push(this.activeBidId);
    if (this.activeAskId) cancels.push(this.activeAskId);

    this.activeBidId = bidId;
    this.activeAskId = askId;
    this.lastQuoteBid = bidPrice;
    this.lastQuoteAsk = askPrice;
    this.totalOrders += 2;

    const mkOrder = (id: string, side: "buy" | "sell", price: number): LimitOrder => ({
      id,
      agentId: this.id,
      agentType: "competingMM",
      side,
      type: "limit",
      price,
      size: Math.floor(config.mmQuoteSize * p.quoteSizeMultiplier),
      remainingSize: Math.floor(config.mmQuoteSize * p.quoteSizeMultiplier),
      submittedAt: now,
      effectiveAt: now + latMs,
      expiresAtTick: tick + refreshTicks * 3,
    });

    return { cancels, orders: [mkOrder(bidId, "buy", bidPrice), mkOrder(askId, "sell", askPrice)] };
  }

  onFill(fill: Fill, mid: number, config: SimConfig): void {
    this.fills++;
    const isMaker = fill.makerAgentId === this.id;
    const side  = isMaker ? (fill.side === "buy" ? "sell" : "buy") : fill.side;
    const price = fill.price;
    const size  = fill.size;
    const maxInv = config.maxInventory * this.profile.maxInventoryMultiplier;

    let fillPnL = 0;
    if (side === "buy") {
      this.avgCost = this.position === 0 ? price
        : +(((Math.abs(this.position) * this.avgCost) + price * size) / (Math.abs(this.position) + size)).toFixed(3);
      this.position += size;
      this.cash -= price * size;
      const capture = +(Math.max(0, mid - price) * size).toFixed(2);
      this.spreadCapture += capture;
      fillPnL = capture;
    } else {
      this.position -= size;
      this.cash += price * size;
      const capture = +(Math.max(0, price - mid) * size).toFixed(2);
      this.spreadCapture += capture;
      this.realizedPnL += +((price - this.avgCost) * size).toFixed(2);
      fillPnL = capture;
    }

    this.fillPnLs.push(fillPnL);
    if (this.fillPnLs.length > 300) this.fillPnLs.shift();

    // Adaptive: if recent fills are showing adverse moves, widen spread
    if (this.profile.adaptiveSpread) {
      const recentAdverse = this.fillPnLs.slice(-10).filter(p => p < 0).length;
      this.adaptiveFactor = 1.0 + recentAdverse * 0.08;
    }

    // Inventory clamp
    if (Math.abs(this.position) > maxInv) {
      const excess = Math.abs(this.position) - maxInv;
      const penalty = excess * 0.006;
      this.slippage += penalty;
      this.realizedPnL -= penalty;
      this.position = this.position > 0 ? maxInv : -maxInv;
    }
  }
}
