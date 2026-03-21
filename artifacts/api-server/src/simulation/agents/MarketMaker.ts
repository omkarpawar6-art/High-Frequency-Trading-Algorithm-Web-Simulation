import { LimitOrder, AgentState, SimConfig, OrderBookSnapshot, Fill } from "../types.js";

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

  getState(mid: number, latencyMs: number): AgentState {
    const inventoryPnL = this.position !== 0
      ? +(this.position * (mid - this.avgCost)).toFixed(2)
      : 0;
    const totalPnL = +(this.realizedPnL + inventoryPnL).toFixed(2);

    return {
      id: this.id,
      type: this.type,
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
      mmBid: +this.lastQuoteBid.toFixed(3),
      mmAsk: +this.lastQuoteAsk.toFixed(3),
      mmSpread: +(this.lastQuoteAsk - this.lastQuoteBid).toFixed(3),
      spreadCapture: +this.spreadCapture.toFixed(2),
      adverseSelection: +this.adverseSelection.toFixed(2),
    };
  }

  /** Returns [cancelBidId, cancelAskId, newBidOrder, newAskOrder] */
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

    const mid = book.mid || 142.50;
    const inv  = this.position;

    // ── Spread formula ────────────────────────────────────────────────────
    // spread = base_spread + k1*vol + k2*|inventory|
    const halfSpread = Math.max(
      config.baseSpread,
      config.baseSpread
        + config.k1Volatility * volatility
        + config.k2Inventory * Math.abs(inv),
    );
    // inventory_bias: positive → shift quotes down (want to sell less / buy more)
    const bias = config.k3Bias * inv;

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

    return {
      cancels,
      orders: [mkOrder(bidId, "buy", bidPrice), mkOrder(askId, "sell", askPrice)],
    };
  }

  onFill(fill: Fill, mid: number, config: SimConfig): void {
    this.fills++;
    const isMaker = fill.makerAgentId === this.id;
    const side = isMaker ? (fill.side === "buy" ? "sell" : "buy") : fill.side;
    const price = fill.price;
    const size  = fill.size;

    if (side === "buy") {
      // MM bought (was maker on bid side)
      const prevPos = this.position;
      this.position += size;
      this.avgCost = prevPos === 0
        ? price
        : +(((Math.abs(prevPos) * this.avgCost) + price * size) / (Math.abs(prevPos) + size)).toFixed(3);
      this.cash -= price * size;

      // Spread capture = (mid - bidPrice) * size
      const capture = +(Math.max(0, mid - price) * size).toFixed(2);
      this.spreadCapture  += capture;
      this.realizedPnL    += capture;
    } else {
      // MM sold (was maker on ask side)
      const prevPos = this.position;
      this.position -= size;
      if (prevPos > 0 && prevPos >= size) {
        const realized = +((price - this.avgCost) * size).toFixed(2);
        this.realizedPnL += realized;
        // Spread capture = (askPrice - mid) * size
        const capture = +(Math.max(0, price - mid) * size).toFixed(2);
        this.spreadCapture += capture;
      }
      this.cash += price * size;
    }

    // Adverse selection: when inventory moves against MM
    const invSign = this.position >= 0 ? 1 : -1;
    const priceMoveAgainst = invSign === 1
      ? Math.max(0, mid - price) * -1   // long + price dropped
      : Math.max(0, price - mid);        // short + price rose
    if (priceMoveAgainst < 0) {
      this.adverseSelection += Math.abs(priceMoveAgainst * size) * 0.1;
    }

    // Forced inventory management
    if (Math.abs(this.position) > config.maxInventory) {
      const excess = Math.abs(this.position) - config.maxInventory;
      const penalty = excess * 0.005;
      this.slippage += penalty;
      this.realizedPnL -= penalty;
      this.position = this.position > 0 ? config.maxInventory : -config.maxInventory;
    }
  }
}
