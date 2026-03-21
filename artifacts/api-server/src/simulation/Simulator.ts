import { SimConfig, DEFAULT_CONFIG, AgentState, Fill } from "./types.js";
import { OrderBook } from "./OrderBook.js";
import { PriceEngine } from "./PriceEngine.js";
import { ExecutionEngine } from "./ExecutionEngine.js";
import { Analytics } from "./Analytics.js";
import { MarketMaker } from "./agents/MarketMaker.js";
import { RetailTrader } from "./agents/RetailTrader.js";
import { HFTAgent } from "./agents/HFTAgent.js";
import { PredatoryHFT } from "./agents/PredatoryHFT.js";
import { CompetingMM, CMM_PROFILES } from "./agents/CompetingMM.js";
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
  isToxic: boolean;   // predatory HFT involved
}

export interface SimSnapshot {
  tick: number;
  config: SimConfig;
  midPrice: number;
  volatility: number;
  volRegime: string;
  jumpOccurred: boolean;
  jumpMagnitude: number;
  adversePressure: number;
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

  private book          = new OrderBook();
  private priceEngine   = new PriceEngine(142.50);
  private execEngine    = new ExecutionEngine();
  private analytics     = new Analytics();

  private marketMaker   = new MarketMaker();
  private predatoryHFT  = new PredatoryHFT();
  private competingMMs: CompetingMM[] = [];
  private hftAgents: HFTAgent[] = [];
  private retailTraders: RetailTrader[] = [];

  // Adverse selection / price impact accumulators
  private adversePressure = 0;
  private readonly ADVERSE_DECAY = 0.72;

  private recentTrades: Trade[] = [];
  private clients: Set<WebSocket> = new Set();

  static getInstance(): Simulator {
    if (!Simulator.instance) Simulator.instance = new Simulator();
    return Simulator.instance;
  }

  static resetInstance(): void { Simulator.instance = null; }

  private constructor() { this.initAgents(); }

  private initAgents(): void {
    const cfg = this.config;

    this.retailTraders = Array.from(
      { length: cfg.numRetailTraders },
      (_, i) => new RetailTrader(i),
    );
    this.hftAgents = Array.from(
      { length: cfg.numHftAgents },
      (_, i) => new HFTAgent(i),
    );
    this.competingMMs = CMM_PROFILES.slice(0, cfg.numCompetingMMs).map(
      p => new CompetingMM(p),
    );
    this.predatoryHFT = new PredatoryHFT();
    this.adversePressure = 0;
  }

  updateConfig(partial: Partial<SimConfig>): void {
    const needsReinit =
      (partial.numRetailTraders !== undefined && partial.numRetailTraders !== this.config.numRetailTraders) ||
      (partial.numHftAgents !== undefined && partial.numHftAgents !== this.config.numHftAgents) ||
      (partial.numCompetingMMs !== undefined && partial.numCompetingMMs !== this.config.numCompetingMMs);

    this.config = { ...this.config, ...partial };
    if (needsReinit) this.initAgents();

    if (partial.tickIntervalMs !== undefined && this.running) {
      this.stop();
      this.start();
    }
  }

  getConfig(): SimConfig { return { ...this.config }; }

  addClient(ws: WebSocket): void {
    this.clients.add(ws);
    ws.send(JSON.stringify({ type: "state", data: this.buildSnapshot() }));
  }

  removeClient(ws: WebSocket): void { this.clients.delete(ws); }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer   = setInterval(() => this.step(), this.config.tickIntervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.running = false;
  }

  private step(): void {
    this.tick++;
    const cfg = this.config;

    // ── 1. Evolve price (GARCH + jumps + accumulated pressure) ───────────
    this.priceEngine.addPressure(this.adversePressure);
    const newMid     = this.priceEngine.step(cfg.volatility, cfg.jumpFrequency, cfg.jumpMagnitude, cfg.volatilityClustering);
    const volatility = this.priceEngine.getVolatility();
    const volRegime  = this.priceEngine.getVolatilityRegime();
    const jumpOccurred = this.priceEngine.jumpOccurredThisTick;
    const jumpMagnitude = this.priceEngine.lastJumpMagnitude;

    // Decay pressure
    this.adversePressure *= this.ADVERSE_DECAY;

    const bookSnap = this.book.getSnapshot(7);
    const mid = bookSnap.mid > 0 ? bookSnap.mid : newMid;

    // ── 2. Primary MM updates quotes ──────────────────────────────────────
    const mmDecision = this.marketMaker.decideTick(this.tick, bookSnap, volatility, cfg);
    for (const id of mmDecision.cancels) {
      this.book.removeOrder(id);
      this.execEngine.clearOrderById(id);
    }
    for (const o of mmDecision.orders) this.execEngine.submit(o);

    // ── 3. Competing MMs update quotes ────────────────────────────────────
    for (const cmm of this.competingMMs) {
      const d = cmm.decideTick(this.tick, bookSnap, volatility, cfg);
      for (const id of d.cancels) {
        this.book.removeOrder(id);
        this.execEngine.clearOrderById(id);
      }
      for (const o of d.orders) this.execEngine.submit(o);
    }

    // ── 4. Predatory HFT evaluates signals ───────────────────────────────
    const predOrders = this.predatoryHFT.decideTick(
      this.tick, bookSnap,
      this.marketMaker.getLastQuoteBid(),
      this.marketMaker.getLastQuoteAsk(),
      cfg,
    );
    for (const o of predOrders) this.execEngine.submit(o);

    // ── 5. Standard HFT ──────────────────────────────────────────────────
    for (const hft of this.hftAgents) {
      const orders = hft.decideTick(this.tick, bookSnap, cfg);
      for (const o of orders) this.execEngine.submit(o);
    }

    // ── 6. Retail traders ─────────────────────────────────────────────────
    for (const rt of this.retailTraders) {
      const orders = rt.decideTick(this.tick, bookSnap, cfg);
      for (const o of orders) this.execEngine.submit(o);
    }

    // ── 7. Execute pending orders ─────────────────────────────────────────
    const fills: Fill[] = this.execEngine.processTick(this.book, mid, this.tick);

    // ── 8. Distribute fills + adverse selection ───────────────────────────
    let adverseAccum = 0;

    for (const fill of fills) {
      // Notify predatory HFT of all fills (it uses this for momentum signal)
      this.predatoryHFT.observeFill(fill);

      const isMMFill  = fill.makerAgentId === this.marketMaker.id || fill.takerAgentId === this.marketMaker.id;
      const isPredFill = fill.takerAgentId === this.predatoryHFT.id;

      if (isMMFill) this.marketMaker.onFill(fill, mid, cfg);
      if (fill.makerAgentId === this.predatoryHFT.id || isPredFill) this.predatoryHFT.onFill(fill, mid);

      for (const cmm of this.competingMMs) {
        if (fill.makerAgentId === cmm.id || fill.takerAgentId === cmm.id) {
          cmm.onFill(fill, mid, cfg);
        }
      }
      for (const hft of this.hftAgents) {
        if (fill.makerAgentId === hft.id || fill.takerAgentId === hft.id) hft.onFill(fill, mid);
      }
      for (const rt of this.retailTraders) {
        if (fill.makerAgentId === rt.id || fill.takerAgentId === rt.id) rt.onFill(fill, mid);
      }

      // ── Adverse selection: price moves against the MM after each fill ──
      // If MM sold (fill.side === "buy" → taker bought from MM) → price goes up (bad for MM's short)
      // If MM bought (fill.side === "sell" → taker sold to MM) → price goes down (bad for MM's long)
      if (fill.makerAgentId === this.marketMaker.id) {
        const direction = fill.side === "buy" ? 1 : -1;
        // Predatory flow causes stronger adverse pressure
        const flowMult = fill.takerAgentType === "predatoryHFT" ? 2.5 : 1.0;
        adverseAccum += direction * fill.size * cfg.adverseSelectionStrength * flowMult / 5000;
      }

      // Large order price impact (sweeps through multiple price levels)
      const isLargeOrder = fill.size > 300;
      if (isLargeOrder) {
        const direction = fill.side === "buy" ? 1 : -1;
        adverseAccum += direction * fill.size * cfg.priceImpactFactor;
      }

      // Record trade
      this.recentTrades.unshift({
        id: fill.id,
        tick: fill.tick,
        timestamp: fill.timestamp,
        price: fill.price,
        size: fill.size,
        side: fill.side,
        buyAgentType: fill.side === "buy" ? fill.takerAgentType : fill.makerAgentType,
        sellAgentType: fill.side === "sell" ? fill.takerAgentType : fill.makerAgentType,
        isToxic: fill.takerAgentType === "predatoryHFT" || fill.makerAgentType === "predatoryHFT",
      });
    }

    // Accumulate adverse pressure for next tick
    this.adversePressure += adverseAccum;

    this.recentTrades = this.recentTrades.slice(0, 30);

    // ── 9. Analytics ──────────────────────────────────────────────────────
    const agents = this.getAllAgentStates(mid);
    const freshBook = this.book.getSnapshot(7);
    this.analytics.update(
      this.tick, mid, volatility, freshBook.spread, fills, agents,
      volRegime, jumpMagnitude,
    );

    // ── 10. Broadcast ─────────────────────────────────────────────────────
    if (this.clients.size > 0) {
      const snap = this.buildSnapshot(jumpOccurred, jumpMagnitude, volRegime);
      const msg  = JSON.stringify({ type: "state", data: snap });
      for (const ws of this.clients) {
        try { ws.send(msg); } catch { this.clients.delete(ws); }
      }
    }
  }

  private getAllAgentStates(mid: number): AgentState[] {
    const cfg = this.config;
    return [
      this.marketMaker.getState(mid, cfg),
      this.predatoryHFT.getState(mid, cfg.mmLatencyMs * 0.3, null),
      ...this.competingMMs.map(cmm => cmm.getState(mid, cfg)),
      ...this.hftAgents.map(a => a.getState(mid, cfg.hftLatencyMs)),
      ...this.retailTraders.map(a => a.getState(mid, cfg.retailLatencyMs)),
    ];
  }

  private buildSnapshot(
    jumpOccurred = false,
    jumpMagnitude = 0,
    volRegime: string = "normal",
  ): SimSnapshot {
    const bookSnap = this.book.getSnapshot(7);
    const mid      = bookSnap.mid || this.priceEngine.getPrice();
    const agents   = this.getAllAgentStates(mid);

    return {
      tick: this.tick,
      config: { ...this.config },
      midPrice: +mid.toFixed(3),
      volatility: +this.priceEngine.getVolatility().toFixed(4),
      volRegime,
      jumpOccurred,
      jumpMagnitude: +jumpMagnitude.toFixed(4),
      adversePressure: +this.adversePressure.toFixed(5),
      orderBook: bookSnap,
      recentTrades: this.recentTrades.slice(0, 20),
      agents,
      analytics: this.analytics.getSnapshot(),
    };
  }
}
