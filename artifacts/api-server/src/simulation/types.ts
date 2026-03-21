export type Side = "buy" | "sell";
export type OrderType = "market" | "limit";
export type AgentType = "marketMaker" | "competingMM" | "predatoryHFT" | "hft" | "retail";

export interface LimitOrder {
  id: string;
  agentId: string;
  agentType: AgentType;
  side: Side;
  type: OrderType;
  price: number;
  size: number;
  remainingSize: number;
  submittedAt: number;
  effectiveAt: number;
  expiresAtTick?: number;
}

export interface Fill {
  id: string;
  tick: number;
  timestamp: number;
  price: number;
  size: number;
  side: Side;
  makerAgentId: string;
  makerAgentType: AgentType;
  takerAgentId: string;
  takerAgentType: AgentType;
  slippage: number;
  fillPnLForMaker?: number;   // profit/loss for the maker on this fill
}

export interface PriceLevel {
  price: number;
  size: number;
  agentTypes: AgentType[];
}

export interface OrderBookSnapshot {
  bids: PriceLevel[];
  asks: PriceLevel[];
  bestBid: number;
  bestAsk: number;
  mid: number;
  spread: number;
  bidDepth: number;
  askDepth: number;
  imbalance: number;
}

export interface PerformanceMetrics {
  sharpeRatio: number;
  winRate: number;
  avgProfitPerTrade: number;
  maxDrawdown: number;
  currentDrawdown: number;
  peakPnL: number;
  winCount: number;
  lossCount: number;
}

export interface AgentState {
  id: string;
  type: AgentType;
  displayName: string;
  latencyMs: number;
  position: number;
  cash: number;
  avgCost: number;
  realizedPnL: number;
  inventoryPnL: number;
  totalPnL: number;
  slippage: number;
  fills: number;
  fillRate: number;
  perf: PerformanceMetrics;
  // Market maker specific
  mmBid?: number;
  mmAsk?: number;
  mmSpread?: number;
  spreadCapture?: number;
  adverseSelection?: number;
  // Predatory HFT specific
  signalStrength?: number;
  activeSignals?: string[];
  predSignalHistory?: number[];
}

export interface SimConfig {
  tickIntervalMs: number;
  volatility: number;
  baseSpread: number;
  k1Volatility: number;
  k2Inventory: number;
  k3Bias: number;
  mmLatencyMs: number;
  hftLatencyMs: number;
  retailLatencyMs: number;
  numRetailTraders: number;
  numHftAgents: number;
  maxInventory: number;
  hftImbalanceThreshold: number;
  mmQuoteSize: number;
  mmQuoteRefreshTicks: number;
  // New fields
  numCompetingMMs: number;
  jumpFrequency: number;
  jumpMagnitude: number;
  volatilityClustering: number;
  predatoryAggressiveness: number;
  adverseSelectionStrength: number;
  priceImpactFactor: number;
}

export const DEFAULT_CONFIG: SimConfig = {
  tickIntervalMs: 200,
  volatility: 0.025,
  baseSpread: 0.01,
  k1Volatility: 1.5,
  k2Inventory: 0.000008,
  k3Bias: 0.000004,
  mmLatencyMs: 1,
  hftLatencyMs: 2,
  retailLatencyMs: 50,
  numRetailTraders: 3,
  numHftAgents: 2,
  maxInventory: 5000,
  hftImbalanceThreshold: 0.25,
  mmQuoteSize: 500,
  mmQuoteRefreshTicks: 2,
  numCompetingMMs: 2,
  jumpFrequency: 0.02,
  jumpMagnitude: 5.0,
  volatilityClustering: 0.82,
  predatoryAggressiveness: 0.55,
  adverseSelectionStrength: 0.9,
  priceImpactFactor: 0.000015,
};
