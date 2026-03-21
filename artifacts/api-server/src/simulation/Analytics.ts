import { Fill, AgentState } from "./types.js";

const MAX_HISTORY = 200;

export class Analytics {
  tick = 0;
  midPrice = 142.50;
  volatility = 0;
  totalVolume = 0;
  totalFills = 0;
  totalSlippage = 0;

  priceHistory: number[]   = [];
  mmPnLHistory: number[]   = [];
  hftPnLHistory: number[]  = [];
  retailPnLHistory: number[] = [];
  spreadHistory: number[]  = [];
  volumeHistory: number[]  = [];

  update(
    tick: number,
    midPrice: number,
    volatility: number,
    spread: number,
    fills: Fill[],
    agents: AgentState[],
  ): void {
    this.tick      = tick;
    this.midPrice  = midPrice;
    this.volatility = volatility;

    this.priceHistory.push(+midPrice.toFixed(3));
    if (this.priceHistory.length > MAX_HISTORY) this.priceHistory.shift();

    this.spreadHistory.push(+spread.toFixed(4));
    if (this.spreadHistory.length > MAX_HISTORY) this.spreadHistory.shift();

    const tickVol = fills.reduce((s, f) => s + f.size, 0);
    this.volumeHistory.push(tickVol);
    if (this.volumeHistory.length > MAX_HISTORY) this.volumeHistory.shift();

    this.totalVolume  += tickVol;
    this.totalFills   += fills.length;
    this.totalSlippage += fills.reduce((s, f) => s + f.slippage, 0);

    const mm     = agents.find(a => a.type === "marketMaker");
    const hfts   = agents.filter(a => a.type === "hft");
    const retails = agents.filter(a => a.type === "retail");

    this.mmPnLHistory.push(+(mm?.totalPnL ?? 0));
    if (this.mmPnLHistory.length > MAX_HISTORY) this.mmPnLHistory.shift();

    const hftNet = hfts.reduce((s, a) => s + a.totalPnL, 0);
    this.hftPnLHistory.push(+hftNet.toFixed(2));
    if (this.hftPnLHistory.length > MAX_HISTORY) this.hftPnLHistory.shift();

    const retNet = retails.reduce((s, a) => s + a.totalPnL, 0);
    this.retailPnLHistory.push(+retNet.toFixed(2));
    if (this.retailPnLHistory.length > MAX_HISTORY) this.retailPnLHistory.shift();
  }

  getSnapshot() {
    return {
      tick: this.tick,
      midPrice: this.midPrice,
      volatility: this.volatility,
      totalVolume: this.totalVolume,
      totalFills: this.totalFills,
      totalSlippage: +this.totalSlippage.toFixed(4),
      priceHistory: this.priceHistory,
      mmPnLHistory: this.mmPnLHistory,
      hftPnLHistory: this.hftPnLHistory,
      retailPnLHistory: this.retailPnLHistory,
      spreadHistory: this.spreadHistory,
      volumeHistory: this.volumeHistory,
    };
  }
}
