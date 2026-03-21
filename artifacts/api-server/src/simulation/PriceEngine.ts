/**
 * Jump-diffusion price engine with GARCH volatility clustering.
 *
 * Price follows:  dP = σ_t * dW + J * dN + pressure
 *
 * σ²_t = ω + α * ε²_{t-1} + β * σ²_{t-1}   (GARCH)
 * dN ~ Poisson(λ)                              (jump arrival)
 * J  ~ N(0, jumpSigma)                         (jump size)
 */
export class PriceEngine {
  private fundamental: number;
  private garchVariance: number;
  private lastEpsilon = 0;

  // GARCH parameters
  private readonly omega = 0.000003;
  private readonly alpha = 0.10;           // shock persistence
  private beta: number;                    // variance persistence (config)

  // Price history for vol calculation
  private returns: number[] = [];

  // Adverse selection / impact pressure (injected externally)
  private pendingPressure = 0;

  // Jump shock for UI flagging
  public lastJumpMagnitude = 0;
  public jumpOccurredThisTick = false;

  private initialPrice: number;

  constructor(initialPrice: number) {
    this.initialPrice = initialPrice;
    this.fundamental  = initialPrice;
    this.garchVariance = 0.025 ** 2;
    this.beta = 0.82;
  }

  private randn(): number {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Called by Simulator to inject adverse selection / price impact */
  addPressure(dp: number): void {
    this.pendingPressure += dp;
  }

  step(baseVol: number, jumpFreq: number, jumpMag: number, garchBeta: number): number {
    this.beta = garchBeta;
    this.jumpOccurredThisTick = false;

    const prev = this.fundamental;

    // ── GARCH variance update ─────────────────────────────────────────────
    this.garchVariance = this.omega
      + this.alpha * this.lastEpsilon ** 2
      + this.beta  * this.garchVariance;

    // Clamp to prevent explosion
    this.garchVariance = Math.max(
      (baseVol * 0.3) ** 2,
      Math.min((baseVol * 8) ** 2, this.garchVariance),
    );

    const sigma = Math.sqrt(this.garchVariance);

    // ── Diffusion component ───────────────────────────────────────────────
    const dW = this.randn();
    const diffusion = sigma * dW;
    this.lastEpsilon = diffusion;

    // ── Jump component ────────────────────────────────────────────────────
    let jump = 0;
    if (Math.random() < jumpFreq) {
      const jumpSigma = sigma * jumpMag;
      jump = jumpSigma * this.randn();
      this.lastJumpMagnitude = Math.abs(jump);
      this.jumpOccurredThisTick = true;
    } else {
      this.lastJumpMagnitude = 0;
    }

    // ── Mean reversion toward initial price ───────────────────────────────
    const meanRevStrength = 0.001;
    const meanReversion = -meanRevStrength * (this.fundamental - this.initialPrice);

    // ── Adverse pressure ──────────────────────────────────────────────────
    const pressure = this.pendingPressure;
    this.pendingPressure = 0;

    this.fundamental = Math.max(
      50,
      this.fundamental + diffusion + jump + meanReversion + pressure,
    );

    // Log return for realized vol
    const ret = (this.fundamental - prev) / prev;
    this.returns.push(ret);
    if (this.returns.length > 40) this.returns.shift();

    return this.fundamental;
  }

  getPrice(): number { return this.fundamental; }

  /** Realized volatility: rolling std of returns × price (in $ per tick) */
  getVolatility(): number {
    const r = this.returns.slice(-20);
    if (r.length < 3) return 0.025;
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    const var_ = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
    return Math.sqrt(var_) * this.fundamental;
  }

  getGarchSigma(): number { return Math.sqrt(this.garchVariance); }

  getVolatilityRegime(): "low" | "normal" | "high" | "extreme" {
    const vol = this.getVolatility();
    if (vol < 0.012) return "low";
    if (vol < 0.03)  return "normal";
    if (vol < 0.08)  return "high";
    return "extreme";
  }
}
