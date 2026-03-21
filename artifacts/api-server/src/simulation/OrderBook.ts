import { LimitOrder, Fill, OrderBookSnapshot, PriceLevel, AgentType, Side } from "./types.js";

let fillIdCounter = 0;
const newFillId = () => `fill-${++fillIdCounter}`;

interface BookLevel {
  price: number;
  orders: LimitOrder[];
}

export class OrderBook {
  private bids: Map<number, LimitOrder[]> = new Map(); // price (×100) → orders
  private asks: Map<number, LimitOrder[]> = new Map();
  private orderIndex: Map<string, LimitOrder> = new Map();

  private toKey(price: number): number {
    return Math.round(price * 100);
  }

  addLimitOrder(order: LimitOrder): Fill[] {
    const fills: Fill[] = [];
    const opposite = order.side === "buy" ? this.asks : this.bids;
    const sorted = this.getSortedLevels(order.side === "buy" ? "ask" : "bid");

    let remaining = order.remainingSize;

    for (const level of sorted) {
      if (remaining <= 0) break;
      const crossable =
        order.side === "buy"
          ? order.price >= level.price
          : order.price <= level.price;
      if (!crossable) break;

      const levelOrders = opposite.get(this.toKey(level.price)) ?? [];
      for (const maker of [...levelOrders]) {
        if (remaining <= 0) break;
        const fillSize = Math.min(remaining, maker.remainingSize);

        fills.push({
          id: newFillId(),
          tick: 0,
          timestamp: Date.now(),
          price: level.price,
          size: fillSize,
          side: order.side,
          makerAgentId: maker.agentId,
          makerAgentType: maker.agentType,
          takerAgentId: order.agentId,
          takerAgentType: order.agentType,
          slippage: 0,
        });

        maker.remainingSize -= fillSize;
        remaining -= fillSize;

        if (maker.remainingSize <= 0) {
          this.removeOrder(maker.id);
        }
      }
    }

    order.remainingSize = remaining;
    if (remaining > 0 && order.type === "limit") {
      this.addToBook(order);
    }

    return fills;
  }

  addMarketOrder(order: LimitOrder, mid: number): Fill[] {
    const fills: Fill[] = [];
    const opposite = order.side === "buy" ? this.asks : this.bids;
    const sorted = this.getSortedLevels(order.side === "buy" ? "ask" : "bid");

    let remaining = order.remainingSize;

    for (const level of sorted) {
      if (remaining <= 0) break;
      const levelOrders = opposite.get(this.toKey(level.price)) ?? [];
      for (const maker of [...levelOrders]) {
        if (remaining <= 0) break;
        const fillSize = Math.min(remaining, maker.remainingSize);

        const slippage = Math.abs(level.price - mid);

        fills.push({
          id: newFillId(),
          tick: 0,
          timestamp: Date.now(),
          price: level.price,
          size: fillSize,
          side: order.side,
          makerAgentId: maker.agentId,
          makerAgentType: maker.agentType,
          takerAgentId: order.agentId,
          takerAgentType: order.agentType,
          slippage,
        });

        maker.remainingSize -= fillSize;
        remaining -= fillSize;

        if (maker.remainingSize <= 0) {
          this.removeOrder(maker.id);
        }
      }
    }

    return fills;
  }

  private addToBook(order: LimitOrder): void {
    const book = order.side === "buy" ? this.bids : this.asks;
    const key = this.toKey(order.price);
    if (!book.has(key)) book.set(key, []);
    book.get(key)!.push(order);
    this.orderIndex.set(order.id, order);
  }

  removeOrder(orderId: string): boolean {
    const order = this.orderIndex.get(orderId);
    if (!order) return false;
    const book = order.side === "buy" ? this.bids : this.asks;
    const key = this.toKey(order.price);
    const levels = book.get(key);
    if (levels) {
      const idx = levels.findIndex(o => o.id === orderId);
      if (idx !== -1) levels.splice(idx, 1);
      if (levels.length === 0) book.delete(key);
    }
    this.orderIndex.delete(orderId);
    return true;
  }

  cancelOrdersForAgent(agentId: string): void {
    for (const [id, order] of [...this.orderIndex.entries()]) {
      if (order.agentId === agentId) this.removeOrder(id);
    }
  }

  getSnapshot(depth = 7): OrderBookSnapshot {
    const bidLevels = this.getSortedLevels("bid").slice(0, depth);
    const askLevels = this.getSortedLevels("ask").slice(0, depth);

    const bids: PriceLevel[] = bidLevels.map(l => ({
      price: l.price,
      size: l.orders.reduce((s, o) => s + o.remainingSize, 0),
      agentTypes: [...new Set(l.orders.map(o => o.agentType))],
    }));

    const asks: PriceLevel[] = askLevels.map(l => ({
      price: l.price,
      size: l.orders.reduce((s, o) => s + o.remainingSize, 0),
      agentTypes: [...new Set(l.orders.map(o => o.agentType))],
    }));

    const bestBid = bids[0]?.price ?? 0;
    const bestAsk = asks[0]?.price ?? 0;
    const mid = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : bestBid || bestAsk;
    const spread = Math.max(0, bestAsk - bestBid);

    const bidDepth = bids.reduce((s, l) => s + l.size, 0);
    const askDepth = asks.reduce((s, l) => s + l.size, 0);
    const total = bidDepth + askDepth;
    const imbalance = total > 0 ? (bidDepth - askDepth) / total : 0;

    return { bids, asks, bestBid, bestAsk, mid, spread, bidDepth, askDepth, imbalance };
  }

  private getSortedLevels(side: "bid" | "ask"): { price: number; orders: LimitOrder[] }[] {
    const book = side === "bid" ? this.bids : this.asks;
    const entries: { price: number; orders: LimitOrder[] }[] = [];
    for (const [key, orders] of book.entries()) {
      const live = orders.filter(o => o.remainingSize > 0);
      if (live.length > 0) entries.push({ price: key / 100, orders: live });
    }
    return side === "bid"
      ? entries.sort((a, b) => b.price - a.price)
      : entries.sort((a, b) => a.price - b.price);
  }
}
