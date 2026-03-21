import { LimitOrder, Fill } from "./types.js";
import { OrderBook } from "./OrderBook.js";

interface PendingOrder {
  order: LimitOrder;
  effectiveAt: number;
}

export class ExecutionEngine {
  private pending: PendingOrder[] = [];

  submit(order: LimitOrder): void {
    this.pending.push({ order, effectiveAt: order.effectiveAt });
  }

  processTick(book: OrderBook, mid: number, currentTick: number): Fill[] {
    const now = Date.now();
    const ready = this.pending.filter(p => now >= p.effectiveAt);
    this.pending = this.pending.filter(p => now < p.effectiveAt);

    const fills: Fill[] = [];
    for (const { order } of ready) {
      let newFills: Fill[];
      if (order.type === "market") {
        newFills = book.addMarketOrder(order, mid);
      } else {
        newFills = book.addLimitOrder(order);
      }
      // Stamp tick on fills
      for (const f of newFills) {
        f.tick = currentTick;
        f.timestamp = now;
      }
      fills.push(...newFills);
    }
    return fills;
  }

  clearAgentOrders(agentId: string): void {
    this.pending = this.pending.filter(p => p.order.agentId !== agentId);
  }

  getPendingCount(): number { return this.pending.length; }
}
