import { SimConfig, DEFAULT_CONFIG, AgentState, Fill } from "./types.js";
import { OrderBook } from "./OrderBook.js";
import { PriceEngine } from "./PriceEngine.js";
import { ExecutionEngine } from "./ExecutionEngine.js";
import { Analytics } from "./Analytics.js";
import { MarketMaker } from "./agents/MarketMaker.js";
import { RetailTrader } from "./agents/RetailTrader.js";
import { HFTAgent } from "./agents/HFTAgent.js";
import type { WebSocket } from "ws";

interface Trade {
  id: string;
  tick: number;
  timestamp: number;
  price: number;
  size: number;
  side: "buy" | "sell";
  buyAgentType: string;
  sellAgentType: string;
}

export interface SimSnapshot {
  tick: number;
  config: SimConfig;
  midPrice: number;
  volatility: number;
  orderBook: ReturnType<OrderBook["getSnapshot"]>;
  recentTrades: Trade[];
  agents: AgentState[];
  analytics: ReturnType<Analytics["getSnapshot"]>;
}

export class Simulator {
  private static instance: Simulator | null = null;

  private config: SimConfig = { ...DEFAULT_CONFIG };
  private tick = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  private book           = new OrderBook();
  private priceEngine    = new PriceEngine(142.50);
  private execEngine     = new ExecutionEngine();
  private analytics      = new Analytics();
  private marketMaker    = new MarketMaker();
  private retailTraders: RetailTrader[] = [];
  private hftAgents: HFTAgent[] = [];

  private recentTrades: Trade[] = [];
  private clients: Set<WebSocket> = new Set();

  static getInstance(): Simulator {
    if (!Simulator.instance) Simulator.instance = new Simulator();
    return Simulator.instance;
  }

  private constructor() {
    this.initAgents();
  }

  private initAgents(): void {
    this.retailTraders = Array.from(
      { length: this.config.numRetailTraders },
      (_, i) => new RetailTrader(i),
    );
    this.hftAgents = Array.from(
      { length: this.config.numHftAgents },
      (_, i) => new HFTAgent(i),
    );
  }

  updateConfig(partial: Partial<SimConfig>): void {
    const needsReinit =
      partial.numRetailTraders !== undefined &&
      partial.numRetailTraders !== this.config.numRetailTraders ||
      partial.numHftAgents !== undefined &&
      partial.numHftAgents !== this.config.numHftAgents;

    this.config = { ...this.config, ...partial };

    if (needsReinit) this.initAgents();

    // Update tick interval if changed
    if (partial.tickIntervalMs !== undefined && this.running) {
      this.stop();
      this.start();
    }
  }

  getConfig(): SimConfig { return { ...this.config }; }

  addClient(ws: WebSocket): void {
    this.clients.add(ws);
    // Send current state immediately
    const snap = this.buildSnapshot();
    ws.send(JSON.stringify({ type: "state", data: snap }));
  }

  removeClient(ws: WebSocket): void {
    this.clients.delete(ws);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => this.step(), this.config.tickIntervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.running = false;
  }

  private step(): void {
    this.tick++;
    const cfg = this.config;

    // 1. Evolve price
    const newMid = this.priceEngine.step(cfg.volatility);
    const volatility = this.priceEngine.getVolatility();
    const bookSnap = this.book.getSnapshot(7);
    const mid = bookSnap.mid > 0 ? bookSnap.mid : newMid;

    // 2. Market maker updates quotes
    const mmDecision = this.marketMaker.decideTick(this.tick, bookSnap, volatility, cfg);
    for (const id of mmDecision.cancels) {
      this.book.removeOrder(id);
      this.execEngine.clearAgentOrders(id);
    }
    for (const order of mmDecision.orders) {
      this.execEngine.submit(order);
    }

    // 3. HFT decisions
    for (const hft of this.hftAgents) {
      const orders = hft.decideTick(this.tick, bookSnap, cfg);
      for (const o of orders) this.execEngine.submit(o);
    }

    // 4. Retail decisions
    for (const rt of this.retailTraders) {
      const orders = rt.decideTick(this.tick, bookSnap, cfg);
      for (const o of orders) this.execEngine.submit(o);
    }

    // 5. Process pending orders
    const fills: Fill[] = this.execEngine.processTick(this.book, mid, this.tick);

    // 6. Distribute fills to agents
    for (const fill of fills) {
      const isMMMaker  = fill.makerAgentId === this.marketMaker.id;
      const isMMTaker  = fill.takerAgentId === this.marketMaker.id;

      if (isMMMaker || isMMTaker) {
        this.marketMaker.onFill(fill, mid, cfg);
      }

      for (const hft of this.hftAgents) {
        if (fill.makerAgentId === hft.id || fill.takerAgentId === hft.id) {
          hft.onFill(fill, mid);
        }
      }

      for (const rt of this.retailTraders) {
        if (fill.makerAgentId === rt.id || fill.takerAgentId === rt.id) {
          rt.onFill(fill, mid);
        }
      }

      // Record trade
      const trade: Trade = {
        id: fill.id,
        tick: fill.tick,
        timestamp: fill.timestamp,
        price: fill.price,
        size: fill.size,
        side: fill.side,
        buyAgentType: fill.side === "buy" ? fill.takerAgentType : fill.makerAgentType,
        sellAgentType: fill.side === "sell" ? fill.takerAgentType : fill.makerAgentType,
      };
      this.recentTrades.unshift(trade);
    }
    this.recentTrades = this.recentTrades.slice(0, 30);

    // 7. Analytics
    const agents = this.getAllAgentStates(mid);
    const freshSnap = this.book.getSnapshot(7);
    this.analytics.update(this.tick, mid, volatility, freshSnap.spread, fills, agents);

    // 8. Broadcast
    if (this.clients.size > 0) {
      const snap = this.buildSnapshot();
      const msg  = JSON.stringify({ type: "state", data: snap });
      for (const ws of this.clients) {
        try { ws.send(msg); } catch { this.clients.delete(ws); }
      }
    }
  }

  private getAllAgentStates(mid: number): AgentState[] {
    return [
      this.marketMaker.getState(mid, this.config.mmLatencyMs),
      ...this.hftAgents.map(a => a.getState(mid, this.config.hftLatencyMs)),
      ...this.retailTraders.map(a => a.getState(mid, this.config.retailLatencyMs)),
    ];
  }

  private buildSnapshot(): SimSnapshot {
    const bookSnap = this.book.getSnapshot(7);
    const mid = bookSnap.mid || this.priceEngine.getPrice();
    const agents = this.getAllAgentStates(mid);

    return {
      tick: this.tick,
      config: { ...this.config },
      midPrice: +mid.toFixed(3),
      volatility: +this.priceEngine.getVolatility().toFixed(4),
      orderBook: bookSnap,
      recentTrades: this.recentTrades.slice(0, 20),
      agents,
      analytics: this.analytics.getSnapshot(),
    };
  }
}
