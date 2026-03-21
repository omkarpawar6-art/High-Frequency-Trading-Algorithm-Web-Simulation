import { useEffect, useRef, useState, useCallback } from "react";
import {
  LineChart, Line, AreaChart, Area, XAxis, YAxis,
  Tooltip, ResponsiveContainer, ReferenceLine, BarChart, Bar,
} from "recharts";

// ─── Types mirroring backend ────────────────────────────────────────────────

interface PriceLevel { price: number; size: number; agentTypes: string[]; }
interface Trade { id: string; tick: number; price: number; size: number; side: "buy"|"sell"; buyAgentType: string; sellAgentType: string; }

interface AgentState {
  id: string; type: "marketMaker"|"hft"|"retail";
  latencyMs: number; position: number; cash: number; avgCost: number;
  realizedPnL: number; inventoryPnL: number; totalPnL: number;
  slippage: number; fills: number; fillRate: number;
  mmBid?: number; mmAsk?: number; mmSpread?: number;
  spreadCapture?: number; adverseSelection?: number;
}

interface SimConfig {
  tickIntervalMs: number; volatility: number;
  baseSpread: number; k1Volatility: number; k2Inventory: number; k3Bias: number;
  mmLatencyMs: number; hftLatencyMs: number; retailLatencyMs: number;
  numRetailTraders: number; numHftAgents: number;
  maxInventory: number; hftImbalanceThreshold: number;
  mmQuoteSize: number; mmQuoteRefreshTicks: number;
}

interface SimState {
  tick: number; config: SimConfig; midPrice: number; volatility: number;
  orderBook: {
    bids: PriceLevel[]; asks: PriceLevel[];
    bestBid: number; bestAsk: number; mid: number; spread: number;
    bidDepth: number; askDepth: number; imbalance: number;
  };
  recentTrades: Trade[];
  agents: AgentState[];
  analytics: {
    tick: number; midPrice: number; volatility: number;
    totalVolume: number; totalFills: number; totalSlippage: number;
    priceHistory: number[]; mmPnLHistory: number[];
    hftPnLHistory: number[]; retailPnLHistory: number[];
    spreadHistory: number[]; volumeHistory: number[];
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const fmt  = (n: number, d = 2) => n.toFixed(d);
const pclr = (v: number) => v > 0 ? "#4ade80" : v < 0 ? "#f87171" : "#94a3b8";
const agentLabel: Record<string, string> = { marketMaker: "Market Maker", hft: "HFT", retail: "Retail" };
const agentColor: Record<string, string> = { marketMaker: "#818cf8", hft: "#22d3ee", retail: "#fbbf24" };

const WS_PROTO = typeof window !== "undefined" && window.location.protocol === "https:" ? "wss:" : "ws:";
const WS_URL   = typeof window !== "undefined" ? `${WS_PROTO}//${window.location.host}/api/simulation/ws` : "";

const EMPTY_STATE: SimState = {
  tick: 0,
  config: {
    tickIntervalMs: 200, volatility: 0.025, baseSpread: 0.01,
    k1Volatility: 1.5, k2Inventory: 0.000008, k3Bias: 0.000004,
    mmLatencyMs: 1, hftLatencyMs: 2, retailLatencyMs: 50,
    numRetailTraders: 3, numHftAgents: 2,
    maxInventory: 5000, hftImbalanceThreshold: 0.25,
    mmQuoteSize: 500, mmQuoteRefreshTicks: 2,
  },
  midPrice: 142.50, volatility: 0,
  orderBook: { bids: [], asks: [], bestBid: 0, bestAsk: 0, mid: 0, spread: 0, bidDepth: 0, askDepth: 0, imbalance: 0 },
  recentTrades: [],
  agents: [],
  analytics: {
    tick: 0, midPrice: 142.50, volatility: 0, totalVolume: 0, totalFills: 0, totalSlippage: 0,
    priceHistory: [], mmPnLHistory: [], hftPnLHistory: [], retailPnLHistory: [],
    spreadHistory: [], volumeHistory: [],
  },
};

// ─── Component ──────────────────────────────────────────────────────────────

export default function StockMarket() {
  const [state, setState] = useState<SimState>(EMPTY_STATE);
  const [wsStatus, setWsStatus] = useState<"connecting"|"connected"|"disconnected">("connecting");
  const [activeChart, setActiveChart] = useState<"price"|"pnl"|"spread">("price");
  const [showControls, setShowControls] = useState(false);
  const [localConfig, setLocalConfig] = useState<SimConfig>(EMPTY_STATE.config);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connect = useCallback(() => {
    if (wsRef.current) wsRef.current.close();
    setWsStatus("connecting");
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onopen  = () => setWsStatus("connected");
    ws.onclose = () => {
      setWsStatus("disconnected");
      reconnectRef.current = setTimeout(connect, 3000);
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "state") {
          setState(msg.data);
          setLocalConfig(prev => ({ ...prev, ...msg.data.config }));
        }
      } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => {
    connect();
    return () => {
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      wsRef.current?.close();
    };
  }, [connect]);

  const sendConfig = useCallback((update: Partial<SimConfig>) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "setConfig", data: update }));
    }
  }, []);

  // ── Derived ────────────────────────────────────────────────────────────

  const mm     = state.agents.find(a => a.type === "marketMaker");
  const hfts   = state.agents.filter(a => a.type === "hft");
  const retails = state.agents.filter(a => a.type === "retail");
  const mmPnL  = mm?.totalPnL ?? 0;

  const priceData = state.analytics.priceHistory.map((p, i) => ({ i, p }));
  const pnlData   = state.analytics.mmPnLHistory.map((mm, i) => ({
    i, mm,
    hft:    state.analytics.hftPnLHistory[i]    ?? 0,
    retail: state.analytics.retailPnLHistory[i] ?? 0,
  }));
  const spreadData = state.analytics.spreadHistory.map((s, i) => ({ i, s: s * 100 })); // in cents

  const bidDepth = state.orderBook.bids.reduce((s, l) => s + l.size, 0);
  const askDepth = state.orderBook.asks.reduce((s, l) => s + l.size, 0);
  const maxDepth = Math.max(bidDepth, askDepth, 1);
  const maxBookSz = Math.max(
    ...[...state.orderBook.bids, ...state.orderBook.asks].map(l => l.size), 1
  );

  // ── Chart configs ───────────────────────────────────────────────────────

  const tooltipStyle = {
    backgroundColor: "#0f1629",
    border: "1px solid rgba(99,102,241,0.3)",
    borderRadius: 4,
    fontSize: 10,
    color: "#e2e8f0",
    padding: "4px 8px",
  };

  return (
    <div style={{
      height: "100vh", width: "100vw", display: "flex", flexDirection: "column",
      overflow: "hidden", background: "#080d1a",
      fontFamily: "'JetBrains Mono','Fira Code',monospace",
    }}>

      {/* ── TOP BAR ─────────────────────────────────────────────────── */}
      <header style={{
        flexShrink: 0, display: "flex", alignItems: "center", gap: 0,
        padding: "0 16px", height: 48, borderBottom: "1px solid rgba(99,102,241,0.2)",
        background: "#0b1022",
      }}>
        {/* Brand */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, paddingRight: 20, borderRight: "1px solid rgba(99,102,241,0.15)" }}>
          <div style={{
            width: 28, height: 28, borderRadius: 5,
            background: "linear-gradient(135deg,#4f46e5,#7c3aed)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 9, fontWeight: 800, color: "#fff",
          }}>HFT</div>
          <span style={{ fontSize: 9, fontWeight: 700, color: "#6366f1", letterSpacing: 2 }}>MICROSTRUCTURE SIM</span>
        </div>

        {/* Price */}
        <div style={{ padding: "0 20px", borderRight: "1px solid rgba(99,102,241,0.15)", display: "flex", alignItems: "baseline", gap: 8 }}>
          <span style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", letterSpacing: 2 }}>RPLX</span>
          <span style={{ fontSize: 26, fontWeight: 800, color: "#e2e8f0", letterSpacing: -1 }}>
            ${fmt(state.midPrice)}
          </span>
          <span style={{ fontSize: 10, color: "#94a3b8" }}>
            Bid <span style={{ color: "#4ade80" }}>{fmt(state.orderBook.bestBid)}</span>
            {" · "}
            Ask <span style={{ color: "#f87171" }}>{fmt(state.orderBook.bestAsk)}</span>
          </span>
        </div>

        {/* Stats row */}
        {[
          { label: "SPREAD",   val: `$${fmt(state.orderBook.spread, 4)}`, col: "#a5b4fc" },
          { label: "VOL/TICK", val: `$${fmt(state.volatility, 4)}`,       col: "#fbbf24" },
          { label: "IMBAL",    val: fmt(state.orderBook.imbalance, 3),    col: state.orderBook.imbalance > 0.1 ? "#4ade80" : state.orderBook.imbalance < -0.1 ? "#f87171" : "#94a3b8" },
          { label: "TICK",     val: state.tick.toString(),                col: "#22d3ee"  },
          { label: "VOLUME",   val: state.analytics.totalVolume.toLocaleString(), col: "#94a3b8" },
          { label: "FILLS",    val: state.analytics.totalFills.toString(), col: "#94a3b8" },
        ].map(s => (
          <div key={s.label} style={{ padding: "0 14px", borderRight: "1px solid rgba(99,102,241,0.1)", display: "flex", flexDirection: "column", gap: 1 }}>
            <span style={{ fontSize: 7, color: "rgba(255,255,255,0.25)", letterSpacing: 1.5 }}>{s.label}</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: s.col }}>{s.val}</span>
          </div>
        ))}

        {/* MM PnL highlight */}
        <div style={{ padding: "0 16px", display: "flex", flexDirection: "column", gap: 1 }}>
          <span style={{ fontSize: 7, color: "rgba(255,255,255,0.25)", letterSpacing: 1.5 }}>MM NET P&L</span>
          <span style={{ fontSize: 14, fontWeight: 800, color: pclr(mmPnL) }}>
            {mmPnL >= 0 ? "+" : ""}${fmt(Math.abs(mmPnL))}
          </span>
        </div>

        {/* WS + Controls */}
        <div style={{ marginLeft: "auto", display: "flex", gap: 10, alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 9 }}>
            <div style={{
              width: 6, height: 6, borderRadius: "50%",
              background: wsStatus === "connected" ? "#4ade80" : wsStatus === "connecting" ? "#fbbf24" : "#f87171",
              boxShadow: wsStatus === "connected" ? "0 0 4px #4ade80" : "none",
            }}/>
            <span style={{ color: "rgba(255,255,255,0.3)", textTransform: "uppercase", letterSpacing: 1 }}>{wsStatus}</span>
          </div>
          <button
            onClick={() => setShowControls(v => !v)}
            style={{
              padding: "4px 12px", background: showControls ? "rgba(99,102,241,0.3)" : "rgba(99,102,241,0.1)",
              border: "1px solid rgba(99,102,241,0.3)", borderRadius: 4,
              color: "#a5b4fc", fontSize: 9, cursor: "pointer", letterSpacing: 1,
            }}
          >⚙ CONTROLS</button>
        </div>
      </header>

      {/* ── MAIN BODY ───────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minHeight: 0 }}>

        {/* Controls Panel */}
        {showControls && (
          <ControlsPanel config={localConfig} setConfig={setLocalConfig} sendConfig={sendConfig} />
        )}

        {/* Three-column layout */}
        <div style={{ flex: 1, display: "flex", overflow: "hidden", minHeight: 0 }}>

          {/* ── LEFT: Order Book ────────────────────────────────────── */}
          <aside style={{
            flexShrink: 0, width: 200,
            borderRight: "1px solid rgba(99,102,241,0.15)",
            background: "#0b1022", display: "flex", flexDirection: "column",
          }}>
            <PanelHeader label="Level 2 · Order Book" />

            {/* Depth imbalance bar */}
            <div style={{ padding: "4px 8px 2px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 7, color: "rgba(255,255,255,0.2)", marginBottom: 2 }}>
                <span>BID {bidDepth.toLocaleString()}</span>
                <span>ASK {askDepth.toLocaleString()}</span>
              </div>
              <div style={{ height: 4, borderRadius: 2, background: "rgba(255,255,255,0.05)", overflow: "hidden", display: "flex" }}>
                <div style={{ width: `${(bidDepth / (bidDepth + askDepth || 1)) * 100}%`, background: "linear-gradient(90deg,#34d399,#22d3ee)", transition: "width 0.5s" }}/>
                <div style={{ flex: 1, background: "rgba(248,113,113,0.4)" }}/>
              </div>
            </div>

            {/* Col headers */}
            <div style={{ display: "flex", padding: "2px 8px", fontSize: 7, color: "rgba(255,255,255,0.2)", letterSpacing: 1, fontWeight: 700 }}>
              <span style={{ flex: 1 }}>PRICE</span><span>SIZE</span>
            </div>

            {/* Asks (reversed) */}
            <div style={{ flex: 1, display: "flex", flexDirection: "column-reverse", overflow: "hidden" }}>
              {state.orderBook.asks.slice(0, 7).map((a, i) => {
                const isMM = a.agentTypes.includes("marketMaker");
                const pct  = (a.size / maxBookSz) * 100;
                return (
                  <div key={`a${i}`} style={{ position: "relative", display: "flex", padding: "2px 8px", fontSize: 10, overflow: "hidden" }}>
                    <div style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: `${pct}%`, background: isMM ? "rgba(248,113,113,0.18)" : "rgba(239,68,68,0.07)" }}/>
                    {isMM && <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 2, background: "#f87171", boxShadow: "0 0 4px #f87171" }}/>}
                    <span style={{ color: isMM ? "#fca5a5" : "#f87171", zIndex: 1, flex: 1, position: "relative", fontWeight: isMM ? 700 : 400 }}>{fmt(a.price)}</span>
                    <span style={{ color: isMM ? "rgba(255,255,255,0.7)" : "rgba(255,255,255,0.35)", zIndex: 1, position: "relative", fontSize: 9 }}>{a.size.toLocaleString()}</span>
                  </div>
                );
              })}
            </div>

            {/* Spread */}
            <div style={{
              padding: "4px 8px", borderTop: "1px solid rgba(99,102,241,0.2)", borderBottom: "1px solid rgba(99,102,241,0.2)",
              background: "rgba(99,102,241,0.07)", display: "flex", justifyContent: "space-between", alignItems: "center",
            }}>
              <span style={{ fontSize: 7, color: "rgba(129,140,248,0.5)", letterSpacing: 1 }}>SPREAD</span>
              <span style={{ fontSize: 10, fontWeight: 700, color: "#a5b4fc" }}>${fmt(state.orderBook.spread, 4)}</span>
            </div>

            {/* Bids */}
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
              {state.orderBook.bids.slice(0, 7).map((b, i) => {
                const isMM = b.agentTypes.includes("marketMaker");
                const pct  = (b.size / maxBookSz) * 100;
                return (
                  <div key={`b${i}`} style={{ position: "relative", display: "flex", padding: "2px 8px", fontSize: 10, overflow: "hidden" }}>
                    <div style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: `${pct}%`, background: isMM ? "rgba(52,211,153,0.18)" : "rgba(34,197,94,0.07)" }}/>
                    {isMM && <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 2, background: "#4ade80", boxShadow: "0 0 4px #4ade80" }}/>}
                    <span style={{ color: isMM ? "#86efac" : "#4ade80", zIndex: 1, flex: 1, position: "relative", fontWeight: isMM ? 700 : 400 }}>{fmt(b.price)}</span>
                    <span style={{ color: isMM ? "rgba(255,255,255,0.7)" : "rgba(255,255,255,0.35)", zIndex: 1, position: "relative", fontSize: 9 }}>{b.size.toLocaleString()}</span>
                  </div>
                );
              })}
            </div>

            {/* Legend */}
            <div style={{ padding: "6px 8px", borderTop: "1px solid rgba(99,102,241,0.1)", fontSize: 8, color: "rgba(255,255,255,0.25)" }}>
              <span style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 2 }}>
                <span style={{ width: 2, height: 10, background: "#4ade80", display: "inline-block" }}/> MM quote
              </span>
            </div>
          </aside>

          {/* ── CENTER: Charts + Time & Sales ───────────────────────── */}
          <main style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}>

            {/* Chart tabs */}
            <div style={{
              flexShrink: 0, display: "flex", gap: 0,
              borderBottom: "1px solid rgba(99,102,241,0.15)",
              background: "#0b1022",
            }}>
              {(["price", "pnl", "spread"] as const).map(tab => (
                <button key={tab} onClick={() => setActiveChart(tab)} style={{
                  padding: "6px 16px", background: activeChart === tab ? "rgba(99,102,241,0.15)" : "transparent",
                  borderBottom: activeChart === tab ? "2px solid #6366f1" : "2px solid transparent",
                  color: activeChart === tab ? "#a5b4fc" : "rgba(255,255,255,0.3)",
                  fontSize: 9, fontWeight: 700, cursor: "pointer", letterSpacing: 1.5, border: "none",
                  fontFamily: "inherit", textTransform: "uppercase",
                }}>
                  {tab === "price" ? "Price History" : tab === "pnl" ? "Agent P&L" : "Spread"}
                </button>
              ))}
            </div>

            {/* Chart area */}
            <div style={{ flex: "0 0 220px", padding: "4px 0", background: "#080d1a" }}>
              {activeChart === "price" && (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={priceData} margin={{ top: 4, right: 12, bottom: 4, left: 50 }}>
                    <defs>
                      <linearGradient id="priceGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%"  stopColor="#6366f1" stopOpacity={0.2}/>
                        <stop offset="95%" stopColor="#6366f1" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="i" hide />
                    <YAxis domain={["auto", "auto"]} tickFormatter={v => `$${v.toFixed(2)}`}
                      tick={{ fill: "rgba(255,255,255,0.3)", fontSize: 9 }} width={48} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toFixed(3)}`, "Mid"]} />
                    <Area type="monotone" dataKey="p" stroke="#818cf8" strokeWidth={1.5}
                      fill="url(#priceGrad)" dot={false} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
              {activeChart === "pnl" && (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={pnlData} margin={{ top: 4, right: 12, bottom: 4, left: 56 }}>
                    <XAxis dataKey="i" hide />
                    <YAxis domain={["auto", "auto"]} tickFormatter={v => `$${v.toFixed(0)}`}
                      tick={{ fill: "rgba(255,255,255,0.3)", fontSize: 9 }} width={54} />
                    <Tooltip contentStyle={tooltipStyle}
                      formatter={(v: number, name: string) => [`$${v.toFixed(2)}`, agentLabel[name] ?? name]} />
                    <ReferenceLine y={0} stroke="rgba(255,255,255,0.12)" strokeDasharray="4 4" />
                    <Line type="monotone" dataKey="mm"     stroke="#818cf8" strokeWidth={1.5} dot={false} isAnimationActive={false} name="marketMaker" />
                    <Line type="monotone" dataKey="hft"    stroke="#22d3ee" strokeWidth={1.5} dot={false} isAnimationActive={false} name="hft" />
                    <Line type="monotone" dataKey="retail" stroke="#fbbf24" strokeWidth={1.5} dot={false} isAnimationActive={false} name="retail" />
                  </LineChart>
                </ResponsiveContainer>
              )}
              {activeChart === "spread" && (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={spreadData} margin={{ top: 4, right: 12, bottom: 4, left: 44 }}>
                    <defs>
                      <linearGradient id="spreadGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%"  stopColor="#fbbf24" stopOpacity={0.25}/>
                        <stop offset="95%" stopColor="#fbbf24" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="i" hide />
                    <YAxis tickFormatter={v => `${v.toFixed(1)}¢`}
                      tick={{ fill: "rgba(255,255,255,0.3)", fontSize: 9 }} width={42} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`${v.toFixed(2)}¢`, "Spread"]} />
                    <Area type="monotone" dataKey="s" stroke="#fbbf24" strokeWidth={1.5}
                      fill="url(#spreadGrad)" dot={false} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>

            {/* Time & Sales */}
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", borderTop: "1px solid rgba(99,102,241,0.15)" }}>
              <PanelHeader label="Time & Sales · Recent Trades" />
              <div style={{
                display: "flex", padding: "2px 8px", fontSize: 7,
                color: "rgba(255,255,255,0.2)", fontWeight: 700, letterSpacing: 1,
                borderBottom: "1px solid rgba(255,255,255,0.04)",
              }}>
                <span style={{ width: 44 }}>TICK</span>
                <span style={{ width: 60 }}>PRICE</span>
                <span style={{ width: 56 }}>SIZE</span>
                <span style={{ width: 40 }}>SIDE</span>
                <span style={{ flex: 1 }}>BUYER</span>
                <span>SELLER</span>
              </div>
              <div style={{ flex: 1, overflow: "auto" }}>
                {state.recentTrades.map(t => (
                  <div key={t.id} style={{
                    display: "flex", padding: "2px 8px", fontSize: 9, alignItems: "center",
                    borderBottom: "1px solid rgba(255,255,255,0.02)",
                  }}>
                    <span style={{ width: 44, color: "rgba(255,255,255,0.2)" }}>{t.tick}</span>
                    <span style={{ width: 60, color: t.side === "buy" ? "#4ade80" : "#f87171", fontWeight: 600 }}>{fmt(t.price)}</span>
                    <span style={{ width: 56, color: "rgba(255,255,255,0.5)" }}>{t.size.toLocaleString()}</span>
                    <span style={{ width: 40 }}>
                      <span style={{
                        padding: "0 4px", borderRadius: 2, fontSize: 7, fontWeight: 700,
                        background: t.side === "buy" ? "rgba(74,222,128,0.12)" : "rgba(248,113,113,0.12)",
                        color: t.side === "buy" ? "#4ade80" : "#f87171",
                        border: `1px solid ${t.side === "buy" ? "rgba(74,222,128,0.3)" : "rgba(248,113,113,0.3)"}`,
                      }}>{t.side.toUpperCase()}</span>
                    </span>
                    <span style={{ flex: 1, fontSize: 8, color: agentColor[t.buyAgentType] ?? "#94a3b8" }}>{agentLabel[t.buyAgentType] ?? t.buyAgentType}</span>
                    <span style={{ fontSize: 8, color: agentColor[t.sellAgentType] ?? "#94a3b8" }}>{agentLabel[t.sellAgentType] ?? t.sellAgentType}</span>
                  </div>
                ))}
              </div>
            </div>
          </main>

          {/* ── RIGHT: Agent Dashboard ───────────────────────────────── */}
          <aside style={{
            flexShrink: 0, width: 295,
            borderLeft: "1px solid rgba(99,102,241,0.15)",
            background: "#0b1022", display: "flex", flexDirection: "column", overflow: "auto",
          }}>

            {/* ·· Market Maker ·· */}
            <PanelHeader label="▶ Market Maker" color="#818cf8" />
            {mm ? (
              <div style={{ padding: "8px 12px", borderBottom: "1px solid rgba(99,102,241,0.1)" }}>
                {/* Quote display */}
                <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                  <QuoteBox label="MM BID" price={mm.mmBid ?? 0} color="#4ade80" />
                  <QuoteBox label="MM ASK" price={mm.mmAsk ?? 0} color="#f87171" />
                  <QuoteBox label="SPREAD" price={mm.mmSpread ?? 0} color="#a5b4fc" prefix="$" digits={4} />
                </div>

                {/* Pricing formula display */}
                <div style={{
                  padding: "6px 8px", background: "rgba(99,102,241,0.07)", borderRadius: 4,
                  marginBottom: 8, fontSize: 8, color: "rgba(129,140,248,0.7)",
                  border: "1px solid rgba(99,102,241,0.15)",
                }}>
                  <div style={{ marginBottom: 2, color: "rgba(255,255,255,0.25)", letterSpacing: 1, fontSize: 7 }}>SPREAD FORMULA</div>
                  <div>bid = mid − <span style={{ color: "#a5b4fc" }}>spread/2</span> − <span style={{ color: "#fbbf24" }}>inv_bias</span></div>
                  <div>ask = mid + <span style={{ color: "#a5b4fc" }}>spread/2</span> − <span style={{ color: "#fbbf24" }}>inv_bias</span></div>
                  <div style={{ marginTop: 3 }}>
                    spread = base + k₁·vol + k₂·|inv|
                  </div>
                </div>

                <StatGrid2 rows={[
                  ["Latency",    `${mm.latencyMs} ms`],
                  ["Position",   `${mm.position > 0 ? "+" : ""}${mm.position} shares`, pclr(mm.position)],
                  ["Avg Cost",   `$${fmt(mm.avgCost, 3)}`],
                  ["Fills",      mm.fills.toString()],
                  ["Fill Rate",  `${mm.fillRate}%`],
                ]} />

                <div style={{ borderTop: "1px solid rgba(255,255,255,0.06)", marginTop: 6, paddingTop: 6 }}>
                  <StatGrid2 rows={[
                    ["Spread Capture",  `+$${fmt(mm.spreadCapture ?? 0)}`, "#4ade80"],
                    ["Inventory P&L",   `${(mm.inventoryPnL ?? 0) >= 0 ? "+" : ""}$${fmt(Math.abs(mm.inventoryPnL))}`, pclr(mm.inventoryPnL)],
                    ["Adverse Select.", `-$${fmt(mm.adverseSelection ?? 0)}`, "#f87171"],
                    ["Realized P&L",    `${mm.realizedPnL >= 0 ? "+" : ""}$${fmt(Math.abs(mm.realizedPnL))}`, pclr(mm.realizedPnL)],
                  ]} />
                  <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4, paddingTop: 4, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: "rgba(255,255,255,0.5)" }}>NET P&L</span>
                    <span style={{ fontSize: 14, fontWeight: 800, color: pclr(mm.totalPnL) }}>
                      {mm.totalPnL >= 0 ? "+" : ""}${fmt(Math.abs(mm.totalPnL))}
                    </span>
                  </div>
                </div>

                {/* Inventory bar */}
                <InvBar position={mm.position} maxInventory={state.config.maxInventory} />
              </div>
            ) : <div style={{ padding: 12, fontSize: 10, color: "rgba(255,255,255,0.2)" }}>Connecting…</div>}

            {/* ·· HFT Agents ·· */}
            <PanelHeader label="▶ HFT Agents" color="#22d3ee" />
            {hfts.map(hft => (
              <div key={hft.id} style={{ padding: "8px 12px", borderBottom: "1px solid rgba(99,102,241,0.08)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ fontSize: 9, color: "#22d3ee", fontWeight: 700 }}>{hft.id.toUpperCase()}</span>
                  <span style={{ fontSize: 9, fontWeight: 700, color: pclr(hft.totalPnL) }}>
                    {hft.totalPnL >= 0 ? "+" : ""}${fmt(Math.abs(hft.totalPnL))}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {[
                    ["Lat", `${hft.latencyMs} ms`],
                    ["Pos", `${hft.position > 0 ? "+" : ""}${hft.position}`],
                    ["Fills", hft.fills.toString()],
                    ["Realized", `$${fmt(hft.realizedPnL)}`],
                    ["Inv P&L", `$${fmt(hft.inventoryPnL)}`],
                    ["Slippage", `-$${fmt(hft.slippage)}`],
                  ].map(([l, v]) => (
                    <div key={l} style={{ fontSize: 8 }}>
                      <span style={{ color: "rgba(255,255,255,0.2)" }}>{l} </span>
                      <span style={{ color: "rgba(255,255,255,0.65)" }}>{v}</span>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 6, height: 3, background: "rgba(255,255,255,0.05)", borderRadius: 2, overflow: "hidden" }}>
                  <div style={{
                    height: "100%",
                    width: `${Math.abs(hft.position) / 800 * 100}%`,
                    background: hft.position >= 0 ? "#22d3ee" : "#f87171",
                    maxWidth: "100%",
                  }}/>
                </div>
              </div>
            ))}

            {/* ·· Retail Traders ·· */}
            <PanelHeader label="▶ Retail Traders" color="#fbbf24" />
            {retails.map(rt => (
              <div key={rt.id} style={{ padding: "6px 12px", borderBottom: "1px solid rgba(99,102,241,0.06)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 3 }}>
                  <span style={{ fontSize: 9, color: "#fbbf24", fontWeight: 700 }}>{rt.id.toUpperCase()}</span>
                  <span style={{ fontSize: 9, fontWeight: 700, color: pclr(rt.totalPnL) }}>
                    {rt.totalPnL >= 0 ? "+" : ""}${fmt(Math.abs(rt.totalPnL))}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {[
                    ["Lat", `${rt.latencyMs}ms`],
                    ["Pos", `${rt.position > 0 ? "+" : ""}${rt.position}`],
                    ["Fills", rt.fills.toString()],
                    ["Slip", `-$${fmt(rt.slippage)}`],
                  ].map(([l, v]) => (
                    <div key={l} style={{ fontSize: 8 }}>
                      <span style={{ color: "rgba(255,255,255,0.2)" }}>{l} </span>
                      <span style={{ color: "rgba(255,255,255,0.55)" }}>{v}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}

            {/* ·· Global Analytics ·· */}
            <PanelHeader label="▶ Market Analytics" color="#94a3b8" />
            <div style={{ padding: "8px 12px" }}>
              <StatGrid2 rows={[
                ["Total Volume",  state.analytics.totalVolume.toLocaleString() + " shares"],
                ["Total Fills",   state.analytics.totalFills.toString()],
                ["Avg Spread",    state.analytics.spreadHistory.length > 0
                  ? `$${fmt((state.analytics.spreadHistory.reduce((a,b) => a+b,0)/state.analytics.spreadHistory.length), 5)}`
                  : "—"],
                ["MM Latency",    `${state.config.mmLatencyMs} ms`],
                ["HFT Latency",   `${state.config.hftLatencyMs} ms`],
                ["Retail Latency", `${state.config.retailLatencyMs} ms`],
                ["HFT Quote",     "0.125 µs  "],
                ["Exec Time",     "1.000 µs  "],
              ]} />
            </div>

          </aside>
        </div>
      </div>
    </div>
  );
}

// ─── Sub-components ─────────────────────────────────────────────────────────

function PanelHeader({ label, color = "rgba(255,255,255,0.25)" }: { label: string; color?: string }) {
  return (
    <div style={{
      padding: "4px 12px", borderBottom: "1px solid rgba(99,102,241,0.15)",
      fontSize: 9, fontWeight: 700, color, letterSpacing: 1.5,
      textTransform: "uppercase", background: "rgba(99,102,241,0.04)", flexShrink: 0,
    }}>{label}</div>
  );
}

function QuoteBox({ label, price, color, prefix = "$", digits = 2 }: { label: string; price: number; color: string; prefix?: string; digits?: number }) {
  return (
    <div style={{
      flex: 1, padding: "4px 6px", background: `${color}11`,
      border: `1px solid ${color}33`, borderRadius: 4, textAlign: "center",
    }}>
      <div style={{ fontSize: 7, color: "rgba(255,255,255,0.3)", letterSpacing: 1, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 11, fontWeight: 800, color }}>{prefix}{price.toFixed(digits)}</div>
    </div>
  );
}

function StatGrid2({ rows }: { rows: [string, string, string?][] }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {rows.map(([l, v, c]) => (
        <div key={l} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 8, color: "rgba(255,255,255,0.28)" }}>{l}</span>
          <span style={{ fontSize: 9, fontWeight: 600, color: c ?? "rgba(255,255,255,0.6)" }}>{v}</span>
        </div>
      ))}
    </div>
  );
}

function InvBar({ position, maxInventory }: { position: number; maxInventory: number }) {
  const pct = Math.max(-1, Math.min(1, position / maxInventory));
  const isLong = pct >= 0;
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 7, color: "rgba(255,255,255,0.2)", marginBottom: 2 }}>
        <span>SHORT {-maxInventory.toLocaleString()}</span>
        <span style={{ color: isLong ? "#4ade80" : "#f87171", fontWeight: 700 }}>
          {Math.abs(Math.round(pct * 100))}% {isLong ? "LONG" : "SHORT"}
          {Math.abs(pct) > 0.8 && " ⚠"}
        </span>
        <span>LONG {maxInventory.toLocaleString()}</span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: "rgba(255,255,255,0.05)", position: "relative", overflow: "hidden" }}>
        <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: 1, background: "rgba(255,255,255,0.15)" }}/>
        <div style={{
          position: "absolute", top: 0, bottom: 0,
          left: isLong ? "50%" : `${(0.5 + pct / 2) * 100}%`,
          width: `${Math.abs(pct) * 50}%`,
          background: isLong ? "linear-gradient(90deg,#34d399,#22d3ee)" : "linear-gradient(90deg,#f87171,#f472b6)",
          transition: "all 0.3s",
        }}/>
      </div>
    </div>
  );
}

function ControlsPanel({ config, setConfig, sendConfig }: {
  config: SimConfig;
  setConfig: React.Dispatch<React.SetStateAction<SimConfig>>;
  sendConfig: (u: Partial<SimConfig>) => void;
}) {
  const onChange = <K extends keyof SimConfig>(key: K, value: SimConfig[K]) => {
    setConfig(c => ({ ...c, [key]: value }));
    sendConfig({ [key]: value } as Partial<SimConfig>);
  };

  return (
    <div style={{
      flexShrink: 0, padding: "10px 16px",
      borderBottom: "1px solid rgba(99,102,241,0.2)",
      background: "#0d1428", display: "flex", flexWrap: "wrap", gap: 14,
    }}>
      {[
        { label: "Volatility",          key: "volatility"         as const, min: 0.002, max: 0.15,  step: 0.001, fmt: (v: number) => `$${v.toFixed(3)}` },
        { label: "Base Half-Spread",    key: "baseSpread"         as const, min: 0.001, max: 0.05,  step: 0.001, fmt: (v: number) => `$${v.toFixed(3)}` },
        { label: "k₁ Vol Sensitivity",  key: "k1Volatility"       as const, min: 0,     max: 6,     step: 0.1,   fmt: (v: number) => v.toFixed(1) },
        { label: "k₂ Inv Sensitivity",  key: "k2Inventory"        as const, min: 0,     max: 0.00005, step: 0.000001, fmt: (v: number) => v.toExponential(2) },
        { label: "MM Latency (ms)",     key: "mmLatencyMs"        as const, min: 0.1,   max: 10,    step: 0.1,   fmt: (v: number) => `${v} ms` },
        { label: "HFT Latency (ms)",    key: "hftLatencyMs"       as const, min: 0.5,   max: 30,    step: 0.5,   fmt: (v: number) => `${v} ms` },
        { label: "Retail Latency (ms)", key: "retailLatencyMs"    as const, min: 5,     max: 500,   step: 5,     fmt: (v: number) => `${v} ms` },
        { label: "Tick Speed (ms)",     key: "tickIntervalMs"     as const, min: 50,    max: 2000,  step: 50,    fmt: (v: number) => `${v} ms` },
        { label: "HFT Imbal Thresh",    key: "hftImbalanceThreshold" as const, min: 0.05, max: 0.9, step: 0.05, fmt: (v: number) => v.toFixed(2) },
        { label: "MM Quote Size",       key: "mmQuoteSize"        as const, min: 100,   max: 5000,  step: 100,   fmt: (v: number) => `${v}` },
      ].map(s => (
        <div key={s.key} style={{ minWidth: 150 }}>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
            <span style={{ fontSize: 8, color: "rgba(255,255,255,0.35)", letterSpacing: 0.5 }}>{s.label}</span>
            <span style={{ fontSize: 8, fontWeight: 700, color: "#a5b4fc" }}>{s.fmt(config[s.key] as number)}</span>
          </div>
          <input
            type="range" min={s.min} max={s.max} step={s.step}
            value={config[s.key] as number}
            onChange={e => onChange(s.key, +e.target.value as SimConfig[typeof s.key])}
            style={{ width: "100%", accentColor: "#6366f1", cursor: "pointer" }}
          />
        </div>
      ))}
    </div>
  );
}
