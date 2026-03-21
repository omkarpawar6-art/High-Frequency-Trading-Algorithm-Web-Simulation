import { Fill, AgentState, PerformanceMetrics } from "./types.js";

const MAX_HISTORY = 300;
const ZERO_PERF: PerformanceMetrics = {
  sharpeRatio: 0, winRate: 0, avgProfitPerTrade: 0,
  maxDrawdown: 0, currentDrawdown: 0, peakPnL: 0,
  winCount: 0, lossCount: 0,
};

export class Analytics {
  tick = 0;
  midPrice = 142.50;
  volatility = 0;
  totalVolume = 0;
  totalFills = 0;
  totalSlippage = 0;
  volRegime: "low" | "normal" | "high" | "extreme" = "normal";
  lastJump = 0;

  priceHistory:        number[] = [];
  mmPnLHistory:        number[] = [];
  compMMPnLHistory:    number[] = [];
  predHFTPnLHistory:   number[] = [];
  hftPnLHistory:       number[] = [];
  retailPnLHistory:    number[] = [];
  spreadHistory:       number[] = [];
  volumeHistory:       number[] = [];

  // Per-agent performance tracking
  private agentPnLHistory  = new Map<string, number[]>();   // rolling PnL series
  private agentFillPnLs    = new Map<string, number[]>();   // per-fill profit
  private agentPeakPnL     = new Map<string, number>();
  private agentMaxDrawdown = new Map<string, number>();

  computePerf(agentId: string, currentPnL: number, fillPnLsThisTick: number[]): PerformanceMetrics {
    // Update fill tracking
    const fp = this.agentFillPnLs.get(agentId) ?? [];
    fp.push(...fillPnLsThisTick);
    if (fp.length > 500) fp.splice(0, fp.length - 500);
    this.agentFillPnLs.set(agentId, fp);

    // Update PnL series
    const hist = this.agentPnLHistory.get(agentId) ?? [];
    hist.push(+currentPnL.toFixed(3));
    if (hist.length > MAX_HISTORY) hist.shift();
    this.agentPnLHistory.set(agentId, hist);

    // Sharpe: annualized from tick returns
    let sharpeRatio = 0;
    if (hist.length >= 10) {
      const rets = hist.slice(1).map((v, i) => v - hist[i]);
      const meanR = rets.reduce((a, b) => a + b, 0) / rets.length;
      const varR  = rets.reduce((a, b) => a + (b - meanR) ** 2, 0) / rets.length;
      const stdR  = Math.sqrt(varR);
      // Annualize: ~252 trading days × ~390 ticks/day (at 1000ms/tick)
      const ticksPerYear = 252 * 390;
      sharpeRatio = stdR > 0.001 ? +(meanR / stdR * Math.sqrt(ticksPerYear)).toFixed(2) : 0;
    }

    // Win/loss
    const wins   = fp.filter(p => p > 0).length;
    const losses = fp.filter(p => p < 0).length;
    const total  = fp.length;
    const winRate = total > 0 ? +((wins / total) * 100).toFixed(1) : 0;
    const avgProfitPerTrade = total > 0
      ? +(fp.reduce((a, b) => a + b, 0) / total).toFixed(3)
      : 0;

    // Drawdown
    const peak = Math.max(this.agentPeakPnL.get(agentId) ?? currentPnL, currentPnL);
    this.agentPeakPnL.set(agentId, peak);
    const currentDrawdown = Math.max(0, +(peak - currentPnL).toFixed(2));
    const maxDD  = Math.max(this.agentMaxDrawdown.get(agentId) ?? 0, currentDrawdown);
    this.agentMaxDrawdown.set(agentId, maxDD);

    return {
      sharpeRatio,
      winRate,
      avgProfitPerTrade,
      maxDrawdown: +maxDD.toFixed(2),
      currentDrawdown,
      peakPnL: +peak.toFixed(2),
      winCount: wins,
      lossCount: losses,
    };
  }

  update(
    tick: number,
    midPrice: number,
    volatility: number,
    spread: number,
    fills: Fill[],
    agents: AgentState[],
    volRegime: "low" | "normal" | "high" | "extreme",
    jumpMagnitude: number,
  ): void {
    this.tick       = tick;
    this.midPrice   = midPrice;
    this.volatility = volatility;
    this.volRegime  = volRegime;
    this.lastJump   = jumpMagnitude;

    this.priceHistory.push(+midPrice.toFixed(3));
    if (this.priceHistory.length > MAX_HISTORY) this.priceHistory.shift();

    this.spreadHistory.push(+spread.toFixed(4));
    if (this.spreadHistory.length > MAX_HISTORY) this.spreadHistory.shift();

    const tickVol = fills.reduce((s, f) => s + f.size, 0);
    this.volumeHistory.push(tickVol);
    if (this.volumeHistory.length > MAX_HISTORY) this.volumeHistory.shift();

    this.totalVolume   += tickVol;
    this.totalFills    += fills.length;
    this.totalSlippage += fills.reduce((s, f) => s + f.slippage, 0);

    const mm        = agents.find(a => a.type === "marketMaker");
    const compMMs   = agents.filter(a => a.type === "competingMM");
    const predHFT   = agents.filter(a => a.type === "predatoryHFT");
    const hfts      = agents.filter(a => a.type === "hft");
    const retails   = agents.filter(a => a.type === "retail");

    const push = (arr: number[], v: number) => {
      arr.push(+v.toFixed(2));
      if (arr.length > MAX_HISTORY) arr.shift();
    };

    push(this.mmPnLHistory,      mm?.totalPnL ?? 0);
    push(this.compMMPnLHistory,  compMMs.reduce((s, a) => s + a.totalPnL, 0));
    push(this.predHFTPnLHistory, predHFT.reduce((s, a) => s + a.totalPnL, 0));
    push(this.hftPnLHistory,     hfts.reduce((s, a) => s + a.totalPnL, 0));
    push(this.retailPnLHistory,  retails.reduce((s, a) => s + a.totalPnL, 0));
  }

  getZeroPerf() { return { ...ZERO_PERF }; }

  getSnapshot() {
    return {
      tick: this.tick,
      midPrice: this.midPrice,
      volatility: this.volatility,
      volRegime: this.volRegime,
      lastJump: this.lastJump,
      totalVolume: this.totalVolume,
      totalFills: this.totalFills,
      totalSlippage: +this.totalSlippage.toFixed(4),
      priceHistory: this.priceHistory,
      mmPnLHistory: this.mmPnLHistory,
      compMMPnLHistory: this.compMMPnLHistory,
      predHFTPnLHistory: this.predHFTPnLHistory,
      hftPnLHistory: this.hftPnLHistory,
      retailPnLHistory: this.retailPnLHistory,
      spreadHistory: this.spreadHistory,
      volumeHistory: this.volumeHistory,
    };
  }
}
