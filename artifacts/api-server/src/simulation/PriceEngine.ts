/**
 * Stochastic price engine using an Ornstein-Uhlenbeck mean-reverting
 * process layered on top of a slow random walk. This keeps prices bounded
 * while still exhibiting realistic volatility and momentum.
 */
export class PriceEngine {
  private fundamental: number;
  private current: number;
  private returns: number[] = [];
  private readonly mu = 0.002;        // mean-reversion strength
  private readonly drift = 0.0;       // slight upward drift

  constructor(initialPrice: number) {
    this.fundamental = initialPrice;
    this.current = initialPrice;
  }

  /** Box-Muller transform for standard normal samples */
  private randn(): number {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  step(volatility: number): number {
    const prev = this.fundamental;

    // Slow random walk for the fundamental
    const dW = this.randn();
    const jump = volatility * dW + this.drift;

    // OU mean reversion toward initial price to prevent runaway
    const meanReversion = -this.mu * (this.fundamental - 142.50);

    this.fundamental = Math.max(50, this.fundamental + jump + meanReversion);

    // Log return for volatility calculation
    const ret = (this.fundamental - prev) / prev;
    this.returns.push(ret);
    if (this.returns.length > 30) this.returns.shift();

    this.current = this.fundamental;
    return this.current;
  }

  getPrice(): number { return this.current; }

  /** Rolling 20-tick realized volatility in $ per tick */
  getVolatility(): number {
    const r = this.returns.slice(-20);
    if (r.length < 2) return 0.02;
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    const variance = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
    return Math.sqrt(variance) * this.current;
  }

  getPriceHistory(n: number): number[] {
    return Array(n).fill(this.current); // populated externally
  }
}
