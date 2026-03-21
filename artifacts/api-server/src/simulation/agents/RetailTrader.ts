import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill, PerformanceMetrics } from "../types.js";

let orderId = 0;
const newId = (idx: number) => `retail-${idx}-${++orderId}`;

export class RetailTrader {
  readonly type = "retail" as const;
  readonly id: string;

  private position  = 0;
  private cash      = 0;
  private avgCost   = 0;
  private realizedPnL = 0;
  private fills = 0;
  private totalOrders = 0;
  private slippage = 0;
  private nextTradeTick: number;
  private lastPrices: number[] = [];
  private idx: number;
  private fillPnLs: number[] = [];
  private peakPnL = 0;
  private maxDrawdown = 0;

  constructor(idx: number) {
    this.idx = idx;
    this.id  = `retail-${idx}`;
    this.nextTradeTick = Math.floor(Math.random() * 10);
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
      displayName: `Retail ${this.idx}`,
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
    this.lastPrices.push(book.mid);
    if (this.lastPrices.length > 10) this.lastPrices.shift();

    if (tick < this.nextTradeTick) return [];

    let momentumBias = 0;
    if (this.lastPrices.length >= 5) {
      const old = this.lastPrices[this.lastPrices.length - 5];
      const now = this.lastPrices[this.lastPrices.length - 1];
      momentumBias = now > old ? 0.15 : now < old ? -0.15 : 0;
    }

    const rand = Math.random();
    const side: "buy" | "sell" = rand < 0.5 + momentumBias ? "buy" : "sell";
    const size  = Math.floor(50 + Math.random() * 450);
    const now   = Date.now();

    this.nextTradeTick = tick + Math.floor(8 + Math.random() * 25);
    this.totalOrders++;

    return [{
      id: newId(this.idx),
      agentId: this.id,
      agentType: "retail",
      side,
      type: "market",
      price: side === "buy" ? book.bestAsk * 1.001 : book.bestBid * 0.999,
      size,
      remainingSize: size,
      submittedAt: now,
      effectiveAt: now + config.retailLatencyMs,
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
        const realized = (price - this.avgCost) * Math.min(size, this.position);
        fillPnL = +realized.toFixed(2);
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
