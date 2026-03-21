import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill, PerformanceMetrics } from "../types.js";

let orderId = 0;
const newId = (idx: number) => `hft-${idx}-${++orderId}`;

export class HFTAgent {
  readonly type = "hft" as const;
  readonly id: string;

  private position  = 0;
  private cash      = 0;
  private avgCost   = 0;
  private realizedPnL = 0;
  private fills = 0;
  private totalOrders = 0;
  private slippage = 0;
  private cooldown = 0;
  private recentPrices: number[] = [];
  private idx: number;
  private fillPnLs: number[] = [];
  private peakPnL = 0;
  private maxDrawdown = 0;

  constructor(idx: number) {
    this.idx = idx;
    this.id  = `hft-${idx}`;
  }

  getState(mid: number, latencyMs: number): AgentState {
    const inventoryPnL = this.position !== 0 && this.avgCost > 0
      ? +(this.position * (mid - this.avgCost)).toFixed(2)
      : 0;
    const totalPnL = +(this.realizedPnL + inventoryPnL).toFixed(2);

    const wins   = this.fillPnLs.filter(p => p > 0).length;
    const losses = this.fillPnLs.filter(p => p < 0).length;
    const total  = wins + losses;
    const winRate = total > 0 ? +(wins / total * 100).toFixed(1) : 0;
    const avgPnL  = total > 0 ? +(this.fillPnLs.reduce((a, b) => a + b, 0) / total).toFixed(3) : 0;

    const peak    = Math.max(this.peakPnL, totalPnL);
    if (totalPnL > this.peakPnL) this.peakPnL = totalPnL;
    const curDD   = Math.max(0, +(peak - totalPnL).toFixed(2));
    if (curDD > this.maxDrawdown) this.maxDrawdown = curDD;

    const perf: PerformanceMetrics = {
      sharpeRatio: 0,
      winRate,
      avgProfitPerTrade: avgPnL,
      maxDrawdown: this.maxDrawdown,
      currentDrawdown: curDD,
      peakPnL: +peak.toFixed(2),
      winCount: wins,
      lossCount: losses,
    };

    return {
      id: this.id,
      type: this.type,
      displayName: `HFT ${this.idx}`,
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
    };
  }

  decideTick(tick: number, book: OrderBookSnapshot, config: SimConfig): LimitOrder[] {
    this.recentPrices.push(book.mid);
    if (this.recentPrices.length > 20) this.recentPrices.shift();

    if (this.cooldown > 0) { this.cooldown--; return []; }
    if (tick % 2 !== this.idx % 2) return [];

    const { imbalance, bestBid, bestAsk, mid } = book;

    let side: "buy" | "sell" | null = null;

    if (Math.abs(this.position) > 800) {
      side = this.position > 0 ? "sell" : "buy";
    } else if (Math.abs(imbalance) > config.hftImbalanceThreshold) {
      side = imbalance > 0 ? "buy" : "sell";
    } else if (this.recentPrices.length >= 10) {
      const avg = this.recentPrices.slice(-10).reduce((a, b) => a + b, 0) / 10;
      const dev = (mid - avg) / avg;
      if (dev > 0.0008) side = "sell";
      else if (dev < -0.0008) side = "buy";
    }

    if (!side) return [];

    const size = Math.floor(100 + Math.random() * 300);
    const now  = Date.now();
    this.cooldown = 3 + Math.floor(Math.random() * 4);
    this.totalOrders++;

    return [{
      id: newId(this.idx),
      agentId: this.id,
      agentType: "hft",
      side,
      type: "market",
      price: side === "buy" ? bestAsk * 1.0005 : bestBid * 0.9995,
      size,
      remainingSize: size,
      submittedAt: now,
      effectiveAt: now + config.hftLatencyMs,
    }];
  }

  onFill(fill: Fill, mid: number): void {
    this.fills++;
    const isTaker = fill.takerAgentId === this.id;
    const side  = isTaker ? fill.side : (fill.side === "buy" ? "sell" : "buy");
    const price = fill.price;
    const size  = fill.size;
    let fillPnL = 0;

    if (side === "buy") {
      this.avgCost = this.position <= 0
        ? price
        : +(((this.position * this.avgCost) + price * size) / (this.position + size)).toFixed(3);
      this.position += size;
      this.cash -= price * size;
      this.slippage += Math.max(0, price - mid) * size;
    } else {
      if (this.position > 0) {
        const closed = Math.min(size, this.position);
        fillPnL = +((price - this.avgCost) * closed).toFixed(2);
        this.realizedPnL += fillPnL;
      }
      this.position -= size;
      this.cash += price * size;
      this.slippage += Math.max(0, mid - price) * size;
    }

    this.fillPnLs.push(fillPnL);
    if (this.fillPnLs.length > 200) this.fillPnLs.shift();
  }
}
