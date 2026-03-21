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

  /** Remove a specific order by its ID from the pending queue */
  clearOrderById(orderId: string): void {
    this.pending = this.pending.filter(p => p.order.id !== orderId);
  }

  /** Remove all pending orders for a given agent */
  clearAgentOrders(agentId: string): void {
    this.pending = this.pending.filter(p => p.order.agentId !== agentId);
  }

  processTick(book: OrderBook, mid: number, currentTick: number): Fill[] {
    const now   = Date.now();
    // Sort by effectiveAt so faster agents (lower latency) get priority
    const ready = this.pending
      .filter(p => now >= p.effectiveAt)
      .sort((a, b) => a.effectiveAt - b.effectiveAt);

    this.pending = this.pending.filter(p => now < p.effectiveAt);

    const fills: Fill[] = [];
    for (const { order } of ready) {
      let newFills: Fill[];
      if (order.type === "market") {
        newFills = book.addMarketOrder(order, mid);
      } else {
        newFills = book.addLimitOrder(order);
      }
      for (const f of newFills) {
        f.tick      = currentTick;
        f.timestamp = now;
      }
      fills.push(...newFills);
    }
    return fills;
  }

  getPendingCount(): number { return this.pending.length; }
}
