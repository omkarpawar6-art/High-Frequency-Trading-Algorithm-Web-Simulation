import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill } from "../types.js";

let orderId = 0;
const newId = (idx: number) => `retail-${idx}-${++orderId}`;

export class RetailTrader {
  readonly id: string;
  readonly type = "retail" as const;

  private position  = 0;
  private cash      = 0;
  private avgCost   = 0;
  private realizedPnL  = 0;
  private fills = 0;
  private totalOrders = 0;
  private slippage = 0;
  private nextTradeTick: number;
  private lastPrices: number[] = [];
  private idx: number;

  constructor(idx: number) {
    this.idx = idx;
    this.id  = `retail-${idx}`;
    this.nextTradeTick = Math.floor(Math.random() * 10);
  }

  getState(mid: number, latencyMs: number): AgentState {
    const inventoryPnL = this.position !== 0 && this.avgCost > 0
      ? +(this.position * (mid - this.avgCost)).toFixed(2)
      : 0;
    return {
      id: this.id,
      type: this.type,
      latencyMs,
      position: this.position,
      cash: +this.cash.toFixed(2),
      avgCost: +this.avgCost.toFixed(3),
      realizedPnL: +this.realizedPnL.toFixed(2),
      inventoryPnL,
      totalPnL: +(this.realizedPnL + inventoryPnL).toFixed(2),
      slippage: +this.slippage.toFixed(2),
      fills: this.fills,
      fillRate: this.totalOrders > 0 ? +((this.fills / this.totalOrders) * 100).toFixed(1) : 0,
    };
  }

  decideTick(
    tick: number,
    book: OrderBookSnapshot,
    config: SimConfig,
  ): LimitOrder[] {
    this.lastPrices.push(book.mid);
    if (this.lastPrices.length > 10) this.lastPrices.shift();

    if (tick < this.nextTradeTick) return [];

    // Momentum signal: if last 5 ticks went up → slight buy bias
    let momentumBias = 0;
    if (this.lastPrices.length >= 5) {
      const old = this.lastPrices[this.lastPrices.length - 5];
      const now = this.lastPrices[this.lastPrices.length - 1];
      momentumBias = now > old ? 0.15 : now < old ? -0.15 : 0;
    }

    const rand = Math.random();
    let side: "buy" | "sell";
    if (rand < 0.5 + momentumBias) {
      side = "buy";
    } else {
      side = "sell";
    }

    const size = Math.floor(50 + Math.random() * 450);
    const now = Date.now();

    this.nextTradeTick = tick + Math.floor(8 + Math.random() * 25);
    this.totalOrders++;

    return [{
      id: newId(this.idx),
      agentId: this.id,
      agentType: "retail",
      side,
      type: "market",
      price: side === "buy" ? book.bestAsk * 1.001 : book.bestBid * 0.999, // market price
      size,
      remainingSize: size,
      submittedAt: now,
      effectiveAt: now + config.retailLatencyMs,
    }];
  }

  onFill(fill: Fill, mid: number): void {
    this.fills++;
    const side = fill.takerAgentId === this.id ? fill.side : (fill.side === "buy" ? "sell" : "buy");
    const price = fill.price;
    const size  = fill.size;

    if (side === "buy") {
      this.avgCost = this.position === 0
        ? price
        : +(((this.position * this.avgCost) + price * size) / (this.position + size)).toFixed(3);
      this.position += size;
      this.cash -= price * size;
      this.slippage += Math.max(0, price - mid) * size;
    } else {
      if (this.position > 0) {
        const realized = (price - this.avgCost) * Math.min(size, this.position);
        this.realizedPnL += +realized.toFixed(2);
      }
      this.position -= size;
      this.cash += price * size;
      this.slippage += Math.max(0, mid - price) * size;
    }
  }
}
