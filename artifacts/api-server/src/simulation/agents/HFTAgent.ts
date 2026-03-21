import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill } from "../types.js";

let orderId = 0;
const newId = (idx: number) => `hft-${idx}-${++orderId}`;

export class HFTAgent {
  readonly id: string;
  readonly type = "hft" as const;

  private position  = 0;
  private cash      = 0;
  private avgCost   = 0;
  private realizedPnL = 0;
  private fills = 0;
  private totalOrders = 0;
  private slippage = 0;
  private lastMid  = 0;
  private cooldown = 0;     // ticks before next trade
  private recentPrices: number[] = [];
  private idx: number;

  constructor(idx: number) {
    this.idx = idx;
    this.id  = `hft-${idx}`;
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
    this.recentPrices.push(book.mid);
    if (this.recentPrices.length > 20) this.recentPrices.shift();

    if (this.cooldown > 0) { this.cooldown--; return []; }
    if (tick % 2 !== this.idx % 2) return [];

    const { imbalance, bestBid, bestAsk, mid } = book;

    // Strategy 1: Order imbalance → anticipate direction
    const imbalanceSig = Math.abs(imbalance) > config.hftImbalanceThreshold;

    // Strategy 2: Short-term mean reversion (price stretched too far from recent avg)
    let meanRevSide: "buy" | "sell" | null = null;
    if (this.recentPrices.length >= 10) {
      const avg = this.recentPrices.slice(-10).reduce((a, b) => a + b, 0) / 10;
      const deviation = (mid - avg) / avg;
      if (deviation > 0.0008) meanRevSide = "sell";   // overextended high → sell
      else if (deviation < -0.0008) meanRevSide = "buy"; // overextended low → buy
    }

    // Strategy 3: Inventory liquidation — if position getting extreme, offset
    const maxPos = 800;
    let liquidateSide: "buy" | "sell" | null = null;
    if (this.position > maxPos) liquidateSide = "sell";
    if (this.position < -maxPos) liquidateSide = "buy";

    let side: "buy" | "sell" | null = null;

    if (liquidateSide) {
      side = liquidateSide;
    } else if (imbalanceSig) {
      side = imbalance > 0 ? "buy" : "sell"; // bid-heavy → price likely rises → buy
    } else if (meanRevSide) {
      side = meanRevSide;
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

    if (side === "buy") {
      this.avgCost = this.position === 0 || this.position < 0
        ? price
        : +(((this.position * this.avgCost) + price * size) / (this.position + size)).toFixed(3);
      this.position += size;
      this.cash -= price * size;
      this.slippage += Math.max(0, price - mid) * size;
    } else {
      if (this.position > 0) {
        const closed = Math.min(size, this.position);
        this.realizedPnL += +((price - this.avgCost) * closed).toFixed(2);
      }
      this.position -= size;
      this.cash += price * size;
      this.slippage += Math.max(0, mid - price) * size;
    }
  }
}
