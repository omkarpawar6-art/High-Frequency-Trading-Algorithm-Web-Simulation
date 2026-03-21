export type Side = "buy" | "sell";
export type OrderType = "market" | "limit";
export type AgentType = "marketMaker" | "hft" | "retail";

export interface LimitOrder {
  id: string;
  agentId: string;
  agentType: AgentType;
  side: Side;
  type: OrderType;
  price: number;          // for limit orders
  size: number;
  remainingSize: number;
  submittedAt: number;    // wall-clock ms
  effectiveAt: number;    // wall-clock ms after latency
  expiresAtTick?: number; // for MM quotes
}

export interface Fill {
  id: string;
  tick: number;
  timestamp: number;
  price: number;
  size: number;
  side: Side;             // taker side
  makerAgentId: string;
  makerAgentType: AgentType;
  takerAgentId: string;
  takerAgentType: AgentType;
  slippage: number;       // abs deviation from mid at time of fill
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
  imbalance: number;      // (bidDepth - askDepth) / (bidDepth + askDepth)
}

export interface AgentState {
  id: string;
  type: AgentType;
  latencyMs: number;
  position: number;       // net shares (+ = long, - = short)
  cash: number;
  avgCost: number;
  realizedPnL: number;    // spread captures + closed positions
  inventoryPnL: number;   // mark-to-market on open position
  totalPnL: number;
  slippage: number;
  fills: number;
  fillRate: number;
  // Market maker specific
  mmBid?: number;
  mmAsk?: number;
  mmSpread?: number;
  spreadCapture?: number;
  adverseSelection?: number;
}

export interface SimConfig {
  tickIntervalMs: number;
  volatility: number;         // $ std dev per tick
  baseSpread: number;         // $ base half-spread
  k1Volatility: number;       // spread *= (1 + k1 * vol)
  k2Inventory: number;        // spread += k2 * |inventory|
  k3Bias: number;             // inventory_bias = k3 * inventory
  mmLatencyMs: number;
  hftLatencyMs: number;
  retailLatencyMs: number;
  numRetailTraders: number;
  numHftAgents: number;
  maxInventory: number;
  hftImbalanceThreshold: number;
  mmQuoteSize: number;
  mmQuoteRefreshTicks: number;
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
};
