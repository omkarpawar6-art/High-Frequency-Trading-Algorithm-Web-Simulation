/**
 * Predatory HFT Agent
 *
 * Observes market maker quotes, recent fill momentum, and order book imbalance
 * to detect directional signals. Acts faster than market makers (configurable
 * sub-ms latency) and attempts to trade ahead of expected price moves,
 * effectively picking off stale MM quotes.
 */
import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill, PerformanceMetrics } from "../types.js";

let orderId = 0;
const newId = () => `pred-${++orderId}`;

interface Signal {
  name: string;
  value: number;  // -1 to +1
  weight: number;
}

export class PredatoryHFT {
  readonly id = "pred-0";
  readonly type = "predatoryHFT" as const;

  private position  = 0;
  private cash      = 0;
  private avgCost   = 0;
  private realizedPnL = 0;
  private fills = 0;
  private totalOrders = 0;
  private slippage = 0;

  // Signal tracking
  private lastMmBid  = 0;
  private lastMmAsk  = 0;
  private recentFillSides: ("buy" | "sell")[] = [];  // last 10 fills
  private signalHistory: number[] = [];               // composite signals for sparkline
  private activeSignals: string[] = [];
  private lastSignal = 0;

  // Position management
  private holdingTick = 0;
  private positionOpenedAt = 0;
  private readonly MAX_HOLD_TICKS = 6;
  private readonly MAX_POSITION = 600;
  private readonly PROFIT_TARGET = 80;
  private readonly STOP_LOSS = -60;

  // Performance tracking
  private fillPnLs: number[] = [];
  private peakPnL = 0;
  private maxDrawdown = 0;
  private cooldown = 0;

  observeFill(fill: Fill): void {
    this.recentFillSides.push(fill.side);
    if (this.recentFillSides.length > 12) this.recentFillSides.shift();
  }

  getState(mid: number, latencyMs: number, analytics: Analytics | null): AgentState {
    const inventoryPnL = this.position !== 0 && this.avgCost > 0
      ? +(this.position * (mid - this.avgCost)).toFixed(2)
      : 0;
    const totalPnL = +(this.realizedPnL + inventoryPnL).toFixed(2);

    const wins   = this.fillPnLs.filter(p => p > 0).length;
    const losses = this.fillPnLs.filter(p => p < 0).length;
    const winRate = (wins + losses) > 0 ? +(wins / (wins + losses) * 100).toFixed(1) : 0;
    const avgPnL  = this.fillPnLs.length > 0
      ? +(this.fillPnLs.reduce((a, b) => a + b, 0) / this.fillPnLs.length).toFixed(3)
      : 0;

    const peak = Math.max(this.peakPnL, totalPnL);
    if (totalPnL > this.peakPnL) this.peakPnL = totalPnL;
    const curDD = Math.max(0, +(peak - totalPnL).toFixed(2));
    if (curDD > this.maxDrawdown) this.maxDrawdown = curDD;

    const perf: PerformanceMetrics = {
      sharpeRatio: 0,    // computed in Analytics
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
      displayName: "Predatory HFT",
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
      signalStrength: +this.lastSignal.toFixed(3),
      activeSignals: [...this.activeSignals],
      predSignalHistory: this.signalHistory.slice(-60),
    };
  }

  decideTick(
    tick: number,
    book: OrderBookSnapshot,
    mmBid: number,
    mmAsk: number,
    config: SimConfig,
  ): LimitOrder[] {
    if (this.cooldown > 0) { this.cooldown--; return []; }

    // ── Position management: forced exit after max hold ──────────────────
    if (this.position !== 0 && tick - this.positionOpenedAt >= this.MAX_HOLD_TICKS) {
      return this.liquidate(tick, book, config);
    }

    const signals: Signal[] = [];

    // ── Signal 1: Momentum from recent fills ─────────────────────────────
    if (this.recentFillSides.length >= 5) {
      const recent = this.recentFillSides.slice(-8);
      const buys  = recent.filter(s => s === "buy").length;
      const sells = recent.filter(s => s === "sell").length;
      const momentum = (buys - sells) / recent.length;   // -1 to +1
      signals.push({ name: "MOM", value: momentum, weight: 0.35 });
    }

    // ── Signal 2: Order book imbalance ───────────────────────────────────
    signals.push({ name: "IMB", value: book.imbalance, weight: 0.30 });

    // ── Signal 3: MM quote fade (predicting direction from MM behavior) ──
    if (this.lastMmBid > 0 && this.lastMmAsk > 0) {
      const bidMove = mmBid - this.lastMmBid;   // MM raised bid → bullish
      const askMove = mmAsk - this.lastMmAsk;   // MM raised ask → bullish
      const quoteDrift = (bidMove + askMove) / 2;
      const fadeNorm = Math.max(-1, Math.min(1, quoteDrift / 0.02));
      signals.push({ name: "FADE", value: fadeNorm, weight: 0.20 });
    }

    // ── Signal 4: Spread compression (high activity → directional move) ──
    if (book.spread < 0.015 && this.recentFillSides.length >= 3) {
      const recentBuys = this.recentFillSides.slice(-3).filter(s => s === "buy").length;
      const compressSignal = (recentBuys / 3) * 2 - 1;
      signals.push({ name: "COMP", value: compressSignal, weight: 0.15 });
    }

    // ── Composite ────────────────────────────────────────────────────────
    const totalWeight = signals.reduce((s, sg) => s + sg.weight, 0);
    const composite = totalWeight > 0
      ? signals.reduce((s, sg) => s + sg.value * sg.weight, 0) / totalWeight
      : 0;

    this.lastSignal = composite;
    this.signalHistory.push(+composite.toFixed(3));
    if (this.signalHistory.length > 80) this.signalHistory.shift();

    // Active signal names
    this.activeSignals = signals
      .filter(sg => Math.abs(sg.value) > 0.2)
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
      .map(sg => `${sg.name}:${sg.value > 0 ? "+" : ""}${sg.value.toFixed(2)}`);

    // ── Trade decision ───────────────────────────────────────────────────
    const threshold = 1.1 - config.predatoryAggressiveness * 0.7; // ~0.4 at full agg
    const doTrade = Math.abs(composite) > threshold;

    if (!doTrade) return [];

    // Don't add to a losing position
    const side: "buy" | "sell" = composite > 0 ? "buy" : "sell";
    if (side === "buy"  && this.position < 0)  return this.liquidate(tick, book, config);
    if (side === "sell" && this.position > 0)  return this.liquidate(tick, book, config);
    if (Math.abs(this.position) >= this.MAX_POSITION) return [];

    const intensity = Math.min(1, Math.abs(composite) / 0.6);
    const size = Math.floor(100 + intensity * 300);

    this.lastMmBid = mmBid;
    this.lastMmAsk = mmAsk;
    this.totalOrders++;
    this.cooldown = 2;
    if (this.position === 0) this.positionOpenedAt = tick;

    const now = Date.now();
    return [{
      id: newId(),
      agentId: this.id,
      agentType: "predatoryHFT",
      side,
      type: "market",
      price: side === "buy" ? book.bestAsk * 1.0005 : book.bestBid * 0.9995,
      size,
      remainingSize: size,
      submittedAt: now,
      effectiveAt: now + config.mmLatencyMs * 0.3,  // faster than MM
    }];
  }

  private liquidate(tick: number, book: OrderBookSnapshot, config: SimConfig): LimitOrder[] {
    if (this.position === 0) return [];
    const side: "buy" | "sell" = this.position > 0 ? "sell" : "buy";
    const size = Math.abs(this.position);
    this.cooldown = 4;
    this.totalOrders++;
    const now = Date.now();
    return [{
      id: newId(),
      agentId: this.id,
      agentType: "predatoryHFT",
      side,
      type: "market",
      price: side === "buy" ? book.bestAsk * 1.001 : book.bestBid * 0.999,
      size,
      remainingSize: size,
      submittedAt: now,
      effectiveAt: now + config.mmLatencyMs * 0.3,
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
      const prevPos  = this.position;
      this.avgCost   = prevPos <= 0
        ? price
        : +(((prevPos * this.avgCost) + price * size) / (prevPos + size)).toFixed(3);
      this.position += size;
      this.cash -= price * size;
      this.slippage += Math.max(0, price - mid) * size;
    } else {
      if (this.position > 0) {
        const closed = Math.min(size, this.position);
        fillPnL = +((price - this.avgCost) * closed).toFixed(2);
        this.realizedPnL += fillPnL;
      } else if (this.position < 0) {
        // Closing short
        const closed = Math.min(size, Math.abs(this.position));
        fillPnL = +((this.avgCost - price) * closed).toFixed(2);
        this.realizedPnL += fillPnL;
      }
      this.position -= size;
      this.cash += price * size;
      this.slippage += Math.max(0, mid - price) * size;
    }

    this.fillPnLs.push(fillPnL);
    if (this.fillPnLs.length > 300) this.fillPnLs.shift();
  }
}

// Dummy Analytics type to satisfy import (avoids circular dep)
// eslint-disable-next-line @typescript-eslint/no-empty-interface
interface Analytics {}
