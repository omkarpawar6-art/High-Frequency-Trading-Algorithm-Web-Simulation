/**
 * Primary Market Maker Agent (mm-0)
 *
 * Continuously posts bid and ask quotes using a dynamic spread formula.
 * Tracks inventory risk and applies bias to reduce one-sided exposure.
 * Subject to adverse selection from predatory HFT and competing MMs.
 */
import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill, PerformanceMetrics } from "../types.js";

let orderId = 0;
const newId = () => `mm-${++orderId}`;

export class MarketMaker {
  readonly id = "mm-0";
  readonly type = "marketMaker" as const;

  private position  = 0;
  private cash      = 0;
  private avgCost   = 142.50;
  private realizedPnL  = 0;
  private spreadCapture = 0;
  private adverseSelection = 0;
  private fills = 0;
  private totalOrders = 0;
  private slippage = 0;

  private activeBidId?: string;
  private activeAskId?: string;
  private lastQuoteBid = 0;
  private lastQuoteAsk = 0;
  private lastQuoteTick = -999;

  // Adverse fill tracking (for adaptive spread widening)
  private recentFillPnLs: number[] = [];   // per-fill PnL for winRate
  private adverseFillCount = 0;
  private adaptivePressure = 1.0;          // multiplier: >1 = widening under pressure

  // Performance
  private fillPnLs: number[] = [];
  private peakPnL = 0;
  private maxDrawdown = 0;

  getState(mid: number, config: SimConfig, perfMetrics?: PerformanceMetrics): AgentState {
    const inventoryPnL = this.position !== 0
      ? +(this.position * (mid - this.avgCost)).toFixed(2)
      : 0;
    const totalPnL = +(this.realizedPnL + inventoryPnL).toFixed(2);

    const wins   = this.fillPnLs.filter(p => p > 0).length;
    const losses = this.fillPnLs.filter(p => p < 0).length;
    const total  = wins + losses;
    const winRate = total > 0 ? +(wins / total * 100).toFixed(1) : 0;
    const avgPnL  = total > 0
      ? +(this.fillPnLs.reduce((a, b) => a + b, 0) / total).toFixed(3)
      : 0;

    const peak    = Math.max(this.peakPnL, totalPnL);
    if (totalPnL > this.peakPnL) this.peakPnL = totalPnL;
    const curDD   = Math.max(0, +(peak - totalPnL).toFixed(2));
    if (curDD > this.maxDrawdown) this.maxDrawdown = curDD;

    const perf: PerformanceMetrics = perfMetrics ?? {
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
      displayName: "Primary MM",
      latencyMs: config.mmLatencyMs,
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
      adverseSelection: +this.adverseSelection.toFixed(2),
    };
  }

  getActiveBidId()  { return this.activeBidId; }
  getActiveAskId()  { return this.activeAskId; }
  getLastQuoteBid() { return this.lastQuoteBid; }
  getLastQuoteAsk() { return this.lastQuoteAsk; }

  decideTick(
    tick: number,
    book: OrderBookSnapshot,
    volatility: number,
    config: SimConfig,
  ): { cancels: string[]; orders: LimitOrder[] } {
    if (tick - this.lastQuoteTick < config.mmQuoteRefreshTicks) {
      return { cancels: [], orders: [] };
    }
    this.lastQuoteTick = tick;

    // Decay adaptive pressure toward 1 slowly
    this.adaptivePressure = Math.max(1.0, this.adaptivePressure * 0.96);

    const mid = book.mid || 142.50;
    const inv  = this.position;
    const invRatio = Math.abs(inv) / config.maxInventory;

    // ── Inventory pressure: widen spread more aggressively ───────────────
    // When inventory > 60% of max, double the spread widening coefficient
    const invPressureMult = invRatio > 0.6
      ? 1 + (invRatio - 0.6) * 5
      : 1;

    const halfSpread = Math.max(
      config.baseSpread,
      (config.baseSpread
        + config.k1Volatility * volatility
        + config.k2Inventory * Math.abs(inv) * invPressureMult)
      * this.adaptivePressure,
    );

    // Bias shifts both bid and ask toward reducing inventory
    // Strong bias when inventory is large
    const biasMult = invRatio > 0.5 ? 2.0 : 1.0;
    const bias = config.k3Bias * inv * biasMult;

    const bidPrice = Math.round((mid - halfSpread - bias) * 100) / 100;
    const askPrice = Math.round((mid + halfSpread - bias) * 100) / 100;

    if (bidPrice >= askPrice) return { cancels: [], orders: [] };

    const now = Date.now();
    const bidId = newId();
    const askId = newId();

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
      agentType: "marketMaker",
      side,
      type: "limit",
      price,
      size: config.mmQuoteSize,
      remainingSize: config.mmQuoteSize,
      submittedAt: now,
      effectiveAt: now + config.mmLatencyMs,
      expiresAtTick: tick + config.mmQuoteRefreshTicks * 3,
    });

    return { cancels, orders: [mkOrder(bidId, "buy", bidPrice), mkOrder(askId, "sell", askPrice)] };
  }

  onFill(fill: Fill, mid: number, config: SimConfig): void {
    this.fills++;
    const isMaker = fill.makerAgentId === this.id;
    const side  = isMaker ? (fill.side === "buy" ? "sell" : "buy") : fill.side;
    const price = fill.price;
    const size  = fill.size;

    let fillPnL = 0;

    if (side === "buy") {
      // MM bought (passive bid side was hit)
      const prevPos = this.position;
      this.position += size;
      this.avgCost = prevPos <= 0
        ? price
        : +(((Math.abs(prevPos) * this.avgCost) + price * size) / (Math.abs(prevPos) + size)).toFixed(3);
      this.cash -= price * size;

      const capture = +(Math.max(0, mid - price) * size).toFixed(2);
      this.spreadCapture += capture;
      this.realizedPnL   += capture;
      fillPnL = capture;

      // Track adverse selection: if price drops after we bought
      // (This is handled externally via pressure, but track count here)
      const adverseRisk = fill.takerAgentType === "predatoryHFT" ? 2 : 1;
      this.adverseFillCount += adverseRisk;

    } else {
      // MM sold (passive ask side was hit)
      const prevPos = this.position;
      this.position -= size;
      this.cash += price * size;

      const capture = +(Math.max(0, price - mid) * size).toFixed(2);
      this.spreadCapture += capture;

      if (Math.abs(prevPos) >= size && prevPos > 0) {
        const realized = +((price - this.avgCost) * size).toFixed(2);
        this.realizedPnL += realized;
        fillPnL = realized;
      } else {
        this.realizedPnL += capture;
        fillPnL = capture;
      }

      const adverseRisk = fill.takerAgentType === "predatoryHFT" ? 2 : 1;
      this.adverseFillCount += adverseRisk;
    }

    // Adverse selection tracking
    this.adverseSelection += fill.slippage * size * 0.01;

    // Adaptive spread: if getting hit by predatory flow, widen
    if (fill.takerAgentType === "predatoryHFT") {
      this.adaptivePressure = Math.min(3.0, this.adaptivePressure + 0.15);
    }

    this.fillPnLs.push(fillPnL);
    if (this.fillPnLs.length > 500) this.fillPnLs.shift();

    // Forced inventory clamp
    if (Math.abs(this.position) > config.maxInventory) {
      const excess  = Math.abs(this.position) - config.maxInventory;
      const penalty = excess * 0.006;
      this.slippage += penalty;
      this.realizedPnL -= penalty;
      this.position = this.position > 0 ? config.maxInventory : -config.maxInventory;
    }
  }
}
