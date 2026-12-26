import { useEffect, useRef, useState, useCallback } from "react";
import {
  LineChart, Line, AreaChart, Area,
  BarChart, Bar,
  XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine,
} from "recharts";

// ─── Types ────────────────────────────────────────────────────────────────────
interface PerformanceMetrics {
  sharpeRatio: number; winRate: number; avgProfitPerTrade: number;
  maxDrawdown: number; currentDrawdown: number; peakPnL: number;
  winCount: number; lossCount: number;
}

interface AgentState {
  id: string;
  type: "marketMaker" | "competingMM" | "predatoryHFT" | "hft" | "retail";
  displayName: string;
  latencyMs: number; position: number; cash: number; avgCost: number;
  realizedPnL: number; inventoryPnL: number; totalPnL: number;
  slippage: number; fills: number; fillRate: number;
  perf: PerformanceMetrics;
  mmBid?: number; mmAsk?: number; mmSpread?: number;
  spreadCapture?: number; adverseSelection?: number;
  signalStrength?: number; activeSignals?: string[];
  predSignalHistory?: number[];
}

interface SimSnapshot {
  tick: number; midPrice: number; volatility: number;
  volRegime: "low" | "normal" | "high" | "extreme";
  jumpOccurred: boolean; jumpMagnitude: number; adversePressure: number;
  orderBook: {
    bids: { price: number; size: number; agentTypes: string[] }[];
    asks: { price: number; size: number; agentTypes: string[] }[];
    bestBid: number; bestAsk: number; mid: number; spread: number;
    bidDepth: number; askDepth: number; imbalance: number;
  };
  recentTrades: {
    id: string; tick: number; price: number; size: number;
    side: "buy" | "sell"; buyAgentType: string; sellAgentType: string;
    isToxic: boolean;
  }[];
  agents: AgentState[];
  analytics: {
    totalVolume: number; totalFills: number;
    priceHistory: number[]; mmPnLHistory: number[];
    compMMPnLHistory: number[]; predHFTPnLHistory: number[];
    hftPnLHistory: number[]; retailPnLHistory: number[];
    spreadHistory: number[]; volumeHistory: number[];
  };
  config: Record<string, number>;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const fmt2 = (n: number) => n.toFixed(2);
const fmt3 = (n: number) => n.toFixed(3);
const fmtK = (n: number) => {
  const abs = Math.abs(n);
  const s = abs >= 1000 ? `${(n / 1000).toFixed(1)}k` : n.toFixed(0);
  return n >= 0 ? s : s;
};
const pnlColor = (v: number) => v > 0 ? "#10b981" : v < 0 ? "#f87171" : "#64748b";

const VOL_REGIME: Record<string, { label: string; color: string; bg: string }> = {
  low:     { label: "LOW VOL",   color: "#60a5fa", bg: "#1e3a5f" },
  normal:  { label: "NORMAL",    color: "#10b981", bg: "#052e16" },
  high:    { label: "HIGH VOL",  color: "#f59e0b", bg: "#451a03" },
  extreme: { label: "EXTREME!",  color: "#ef4444", bg: "#450a0a" },
};

const AGENT_COLOR: Record<string, string> = {
  marketMaker:  "#818cf8",
  competingMM:  "#67e8f9",
  predatoryHFT: "#f87171",
  hft:          "#34d399",
  retail:       "#94a3b8",
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function PerfCard({ perf, compact = false }: { perf: PerformanceMetrics; compact?: boolean }) {
  return (
    <div className={`grid grid-cols-2 mt-1.5 ${compact ? "gap-1" : "gap-1.5"}`}>
      {[
        { label: "Sharpe",     val: perf.sharpeRatio === 0 ? "—" : perf.sharpeRatio.toFixed(2),    color: perf.sharpeRatio >= 0 ? "#10b981" : "#f87171" },
        { label: "Win%",       val: perf.winRate     === 0 ? "—" : `${perf.winRate}%`,              color: perf.winRate >= 50 ? "#10b981" : "#f87171" },
        { label: "Avg P/Trd",  val: perf.avgProfitPerTrade === 0 ? "—" : `$${perf.avgProfitPerTrade.toFixed(2)}`, color: pnlColor(perf.avgProfitPerTrade) },
        { label: "Max DD",     val: perf.maxDrawdown === 0 ? "—" : `$${fmtK(perf.maxDrawdown)}`,   color: "#f59e0b" },
      ].map(({ label, val, color }) => (
        <div key={label} className="bg-[#0a1020] rounded px-2 py-1">
          <div className="text-[9px] text-slate-600 uppercase tracking-wider">{label}</div>
          <div className="text-[11px] font-bold" style={{ color }}>{val}</div>
        </div>
      ))}
    </div>
  );
}

function InventoryBar({ position, maxInventory }: { position: number; maxInventory: number }) {
  const pct   = Math.min(1, Math.abs(position) / Math.max(1, maxInventory));
  const color = pct > 0.8 ? "#ef4444" : pct > 0.5 ? "#f59e0b" : "#10b981";
  return (
    <div className="mt-1.5">
      <div className="flex justify-between text-[10px] mb-0.5">
        <span className="text-slate-500">Inventory</span>
        <span style={{ color }} className="font-bold">
          {position >= 0 ? "L" : "S"} {Math.abs(position)} ({(pct * 100).toFixed(0)}%)
        </span>
      </div>
      <div className="h-1.5 bg-[#0f172a] rounded overflow-hidden">
        <div className="h-full rounded transition-all" style={{ width: `${pct * 100}%`, background: color }} />
      </div>
    </div>
  );
}

function SignalBar({ value }: { value: number }) {
  const pct   = Math.min(100, Math.abs(value) * 100);
  const color = value > 0 ? "#10b981" : value < 0 ? "#f87171" : "#475569";
  return (
    <div className="flex items-center gap-2 mt-1">
      <div className="text-[9px] text-slate-500 w-10 shrink-0">Signal</div>
      <div className="flex-1 h-2 bg-[#0f172a] rounded relative overflow-hidden">
        <div className="absolute left-1/2 top-0 bottom-0 w-px bg-slate-700" />
        <div className="absolute top-0 h-full rounded transition-all"
          style={{ left: value >= 0 ? "50%" : `${50 - pct / 2}%`, width: `${pct / 2}%`, background: color }} />
      </div>
      <div className="text-[10px] font-bold w-12 text-right" style={{ color }}>
        {value >= 0 ? "+" : ""}{value.toFixed(3)}
      </div>
    </div>
  );
}

function Sparkline({ data, color }: { data: number[]; color: string }) {
  if (data.length < 3) return <div style={{ height: 28 }} />;
  return (
    <ResponsiveContainer width="100%" height={28}>
      <LineChart data={data.map((v, i) => ({ i, v }))}>
        <Line type="monotone" dataKey="v" stroke={color} strokeWidth={1} dot={false} />
        <ReferenceLine y={0} stroke="#334155" strokeDasharray="2 2" />
      </LineChart>
    </ResponsiveContainer>
  );
}

// ─── Initial Config ───────────────────────────────────────────────────────────
const INIT: Record<string, number> = {
  volatility: 0.025, baseSpread: 0.01, k1Volatility: 1.5,
  k2Inventory: 0.000008, k3Bias: 0.000004,
  mmLatencyMs: 1, hftLatencyMs: 2, retailLatencyMs: 50,
  numRetailTraders: 3, numHftAgents: 2, maxInventory: 5000,
  hftImbalanceThreshold: 0.25, mmQuoteSize: 500, mmQuoteRefreshTicks: 2,
  tickIntervalMs: 200, numCompetingMMs: 2,
  jumpFrequency: 0.02, jumpMagnitude: 5.0,
  volatilityClustering: 0.82, predatoryAggressiveness: 0.55,
  adverseSelectionStrength: 0.9, priceImpactFactor: 0.000015,
};

// ─── Main Component ───────────────────────────────────────────────────────────
export default function StockMarket() {
  const [snap, setSnap]             = useState<SimSnapshot | null>(null);
  const [wsStatus, setWsStatus]     = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [showControls, setShowControls] = useState(false);
  const [chartTab, setChartTab]     = useState<"price" | "pnl" | "spread" | "volume">("price");
  const [showCompMMs, setShowCompMMs] = useState(true);
  const [showHFTs, setShowHFTs]     = useState(true);
  const [showRetail, setShowRetail] = useState(false);
  const [jumpFlash, setJumpFlash]   = useState(false);
  const [cfg, setCfg]               = useState<Record<string, number>>(INIT);

  const wsRef        = useRef<WebSocket | null>(null);
  const jumpTimer    = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connect = useCallback(() => {
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${window.location.host}/api/simulation/ws`);
    wsRef.current = ws;
    ws.onopen  = () => setWsStatus("connected");
    ws.onclose = () => { setWsStatus("disconnected"); setTimeout(connect, 2000); };
    ws.onerror = () => ws.close();
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "state") {
          const data = msg.data as SimSnapshot;
          setSnap(data);
          if (data.jumpOccurred) {
            setJumpFlash(true);
            if (jumpTimer.current) clearTimeout(jumpTimer.current);
            jumpTimer.current = setTimeout(() => setJumpFlash(false), 900);
          }
        }
      } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => { connect(); return () => wsRef.current?.close(); }, [connect]);

  const sendCfg = useCallback((patch: Record<string, number>) => {
    const next = { ...cfg, ...patch };
    setCfg(next);
    wsRef.current?.send(JSON.stringify({ type: "setConfig", data: patch }));
  }, [cfg]);

  if (!snap) {
    return (
      <div className="h-screen flex items-center justify-center bg-[#080d1a] text-slate-400 font-mono text-sm">
        {wsStatus === "connecting" ? "Connecting to simulation engine…" : "Reconnecting…"}
      </div>
    );
  }

  const { orderBook: book, agents, analytics, recentTrades } = snap;
  const mm      = agents.find(a => a.type === "marketMaker");
  const predHFT = agents.find(a => a.type === "predatoryHFT");
  const compMMs = agents.filter(a => a.type === "competingMM");
  const hfts    = agents.filter(a => a.type === "hft");
  const retails = agents.filter(a => a.type === "retail");

  const vr    = VOL_REGIME[snap.volRegime] ?? VOL_REGIME.normal;
  const maxInv = cfg.maxInventory ?? 5000;

  // Chart data
  const priceData  = analytics.priceHistory.map((v, i) => ({ i, price: v }));
  const pnlData    = analytics.mmPnLHistory.map((v, i) => ({
    i, mm: v,
    compMM:  analytics.compMMPnLHistory[i]  ?? 0,
    predHFT: analytics.predHFTPnLHistory[i] ?? 0,
    hft:     analytics.hftPnLHistory[i]     ?? 0,
    retail:  analytics.retailPnLHistory[i]  ?? 0,
  }));
  const spreadData = analytics.spreadHistory.map((v, i) => ({ i, spread: v }));
  const volData    = analytics.volumeHistory.map((v, i) => ({ i, vol: v }));

  const Slider = (
    label: string, key: string, min: number, max: number, step: number,
    disp?: (v: number) => string,
  ) => {
    const val = cfg[key] ?? INIT[key] ?? 0;
    return (
      <div className="flex items-center gap-2" key={key}>
        <div className="text-[10px] text-slate-400 w-36 shrink-0">{label}</div>
        <input type="range" min={min} max={max} step={step} value={val}
          className="flex-1 h-1 accent-indigo-500"
          onChange={e => sendCfg({ [key]: parseFloat(e.target.value) })} />
        <div className="text-[10px] text-indigo-300 w-16 text-right font-bold">
          {disp ? disp(val) : String(val)}
        </div>
      </div>
    );
  };

  return (
    <div className="h-screen flex flex-col select-none font-mono text-xs" style={{ background: "#080d1a", color: "#e2e8f0" }}>

      {/* ══ TOP BAR ══════════════════════════════════════════════════════════ */}
      <div
        className="flex items-center gap-3 px-3 py-1.5 border-b flex-shrink-0"
        style={{ borderColor: "#1a2240", background: jumpFlash ? "#200808" : "#080d1a", transition: "background 0.2s" }}
      >
        <div className="text-indigo-400 font-bold tracking-widest text-sm shrink-0">HFT·SIM</div>
        <div className="w-px h-4 bg-slate-700 shrink-0" />

        <span><span className="text-slate-500 text-[10px]">MID </span><span className="text-white font-bold">${fmt3(snap.midPrice)}</span></span>
        <span><span className="text-slate-500 text-[10px]">BID </span><span className="text-emerald-400 font-bold">{fmt3(book.bestBid)}</span></span>
        <span><span className="text-slate-500 text-[10px]">ASK </span><span className="text-rose-400 font-bold">{fmt3(book.bestAsk)}</span></span>
        <span><span className="text-slate-500 text-[10px]">SPD </span><span className="text-amber-300 font-bold">{fmt3(book.spread)}</span></span>

        <div className="w-px h-4 bg-slate-700 shrink-0" />
        <div className="px-2 py-0.5 rounded text-[10px] font-bold tracking-widest" style={{ background: vr.bg, color: vr.color }}>{vr.label}</div>

        {jumpFlash && (
          <div className="px-2 py-0.5 rounded text-[10px] font-bold tracking-widest bg-red-900 text-red-300 animate-pulse shrink-0">
            ⚡ NEWS SHOCK
          </div>
        )}

        <div className="w-px h-4 bg-slate-700 shrink-0" />
        <span><span className="text-slate-500 text-[10px]">VOL </span><span className="text-cyan-300">{(snap.volatility * 100).toFixed(3)}%</span></span>
        <span>
          <span className="text-slate-500 text-[10px]">IMB </span>
          <span style={{ color: book.imbalance > 0 ? "#34d399" : "#f87171" }}>
            {book.imbalance > 0 ? "+" : ""}{(book.imbalance * 100).toFixed(1)}%
          </span>
        </span>
        <span>
          <span className="text-slate-500 text-[10px]">PRES </span>
          <span style={{ color: Math.abs(snap.adversePressure) > 0.005 ? "#f59e0b" : "#475569" }}>
            {snap.adversePressure > 0 ? "+" : ""}{(snap.adversePressure * 1e4).toFixed(1)}bp
          </span>
        </span>

        <div className="ml-auto flex items-center gap-3 shrink-0">
          <span><span className="text-slate-500 text-[10px]">TICK </span><span className="text-slate-300">{snap.tick.toLocaleString()}</span></span>
          <span><span className="text-slate-500 text-[10px]">VOL </span><span className="text-slate-300">{fmtK(analytics.totalVolume)}</span></span>
          <div className={`w-2 h-2 rounded-full ${wsStatus === "connected" ? "bg-emerald-500" : "bg-red-500"}`} />
          <button
            className="px-2 py-0.5 rounded text-[10px] border border-indigo-800 text-indigo-400 hover:border-indigo-500 hover:text-indigo-300"
            onClick={() => setShowControls(!showControls)}
          >
            {showControls ? "▲ CLOSE" : "▼ CONFIG"}
          </button>
        </div>
      </div>

      {/* ══ CONTROLS ═════════════════════════════════════════════════════════ */}
      {showControls && (
        <div className="flex-shrink-0 border-b px-4 py-3 grid grid-cols-3 gap-x-8 gap-y-1.5" style={{ borderColor: "#1a2240", background: "#060b17" }}>
          <div className="space-y-1.5">
            <div className="text-[10px] text-indigo-400 uppercase tracking-widest font-bold mb-1">Price Engine</div>
            {Slider("Volatility",          "volatility",            0.005, 0.10, 0.005, v => `${(v*100).toFixed(2)}%`)}
            {Slider("GARCH Clustering",    "volatilityClustering",  0.3,  0.97, 0.01,  v => v.toFixed(2))}
            {Slider("Jump Frequency",      "jumpFrequency",         0,    0.10, 0.005, v => `${(v*100).toFixed(1)}%`)}
            {Slider("Jump Magnitude",      "jumpMagnitude",         1.5,  12,   0.5,   v => `${v.toFixed(1)}×σ`)}
            {Slider("Adverse Selection",   "adverseSelectionStrength", 0, 3, 0.1, v => v.toFixed(2))}
          </div>
          <div className="space-y-1.5">
            <div className="text-[10px] text-indigo-400 uppercase tracking-widest font-bold mb-1">Market Maker</div>
            {Slider("Base Spread $",       "baseSpread",       0.002, 0.05, 0.001, v => `$${fmt3(v)}`)}
            {Slider("k₁ Vol Sensitivity",  "k1Volatility",     0.1,  6.0,  0.1,   v => v.toFixed(1))}
            {Slider("k₂ Inv Sensitivity",  "k2Inventory",      0,    0.00005, 0.000001, v => v.toExponential(1))}
            {Slider("MM Quote Size",        "mmQuoteSize",      100,  2000, 100,   v => fmtK(v))}
            {Slider("MM Latency ms",        "mmLatencyMs",      0.1,  10,   0.1,   v => `${v}ms`)}
          </div>
          <div className="space-y-1.5">
            <div className="text-[10px] text-indigo-400 uppercase tracking-widest font-bold mb-1">Agents & Competition</div>
            {Slider("Pred. Aggressiveness","predatoryAggressiveness", 0, 1, 0.05, v => `${(v*100).toFixed(0)}%`)}
            {Slider("# Competing MMs",     "numCompetingMMs",  0, 3, 1, v => v.toFixed(0))}
            {Slider("HFT Latency ms",      "hftLatencyMs",     0.5, 20, 0.5,   v => `${v}ms`)}
            {Slider("Retail Latency ms",   "retailLatencyMs",  10,  500, 10,  v => `${v}ms`)}
            {Slider("Tick Interval ms",    "tickIntervalMs",   50,  1000, 50, v => `${v}ms`)}
          </div>
        </div>
      )}

      {/* ══ BODY ═════════════════════════════════════════════════════════════ */}
      <div className="flex flex-1 overflow-hidden">

        {/* ── ORDER BOOK (left) ──────────────────────────────────────────── */}
        <div className="w-52 flex-shrink-0 border-r flex flex-col overflow-hidden" style={{ borderColor: "#1a2240" }}>
          <div className="px-2 py-1 border-b text-[10px] text-slate-600 uppercase tracking-widest font-bold flex justify-between shrink-0" style={{ borderColor: "#1a2240" }}>
            <span>Order Book</span>
            <span>{fmt3(book.spread)} spd</span>
          </div>

          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Asks — reversed so best ask nearest mid */}
            <div className="flex-1 flex flex-col justify-end px-1 pb-0.5 overflow-hidden">
              {[...book.asks].reverse().map((lvl, i) => {
                const hasMM  = lvl.agentTypes.includes("marketMaker");
                const hasCMM = lvl.agentTypes.includes("competingMM");
                const maxD   = Math.max(...book.asks.map(l => l.size), 1);
                return (
                  <div key={`ask-${i}`} className="flex items-center gap-1 py-px px-1 text-[11px] relative"
                    style={hasMM ? { borderLeft: "2px solid #818cf8" } : hasCMM ? { borderLeft: "2px solid #67e8f9" } : {}}>
                    <div className="absolute inset-y-0 right-0 bg-rose-900 opacity-20" style={{ width: `${(lvl.size / maxD * 100).toFixed(0)}%` }} />
                    <span className="text-rose-400 font-bold w-16">{fmt3(lvl.price)}</span>
                    <span className="text-slate-500 text-right flex-1">{fmtK(lvl.size)}</span>
                  </div>
                );
              })}
            </div>

            {/* Mid */}
            <div className="text-center py-1 font-bold text-[12px] text-indigo-300 border-y bg-[#0a1020]" style={{ borderColor: "#1a2240" }}>
              ${fmt3(book.mid)}
            </div>

            {/* Bids */}
            <div className="flex-1 overflow-hidden px-1 pt-0.5">
              {book.bids.map((lvl, i) => {
                const hasMM  = lvl.agentTypes.includes("marketMaker");
                const hasCMM = lvl.agentTypes.includes("competingMM");
                const maxD   = Math.max(...book.bids.map(l => l.size), 1);
                return (
                  <div key={`bid-${i}`} className="flex items-center gap-1 py-px px-1 text-[11px] relative"
                    style={hasMM ? { borderLeft: "2px solid #818cf8" } : hasCMM ? { borderLeft: "2px solid #67e8f9" } : {}}>
                    <div className="absolute inset-y-0 right-0 bg-emerald-900 opacity-20" style={{ width: `${(lvl.size / maxD * 100).toFixed(0)}%` }} />
                    <span className="text-emerald-400 font-bold w-16">{fmt3(lvl.price)}</span>
                    <span className="text-slate-500 text-right flex-1">{fmtK(lvl.size)}</span>
                  </div>
                );
              })}
            </div>

            {/* Depth imbalance */}
            <div className="px-2 py-1 border-t shrink-0" style={{ borderColor: "#1a2240" }}>
              <div className="text-[9px] text-slate-600 mb-0.5">Depth imbalance</div>
              <div className="h-1.5 flex rounded overflow-hidden">
                <div className="bg-emerald-500 transition-all duration-300" style={{ width: `${Math.max(0, 50 + book.imbalance * 50)}%` }} />
                <div className="flex-1 bg-rose-600" />
              </div>
            </div>
          </div>

          {/* Time & Sales */}
          <div className="border-t shrink-0" style={{ borderColor: "#1a2240" }}>
            <div className="px-2 py-0.5 text-[9px] text-slate-600 uppercase tracking-widest font-bold">Time & Sales</div>
            <div className="overflow-y-auto" style={{ maxHeight: 160 }}>
              {recentTrades.map(t => (
                <div key={t.id} className="flex items-center gap-1 px-2 py-px text-[10px]"
                  style={{ background: t.isToxic ? "#1a0808" : "transparent" }}>
                  <span className="text-slate-700 w-7 shrink-0">#{t.tick}</span>
                  <span className="font-bold w-14 shrink-0" style={{ color: t.side === "buy" ? "#34d399" : "#f87171" }}>{fmt3(t.price)}</span>
                  <span className="text-slate-500 w-10 shrink-0">{fmtK(t.size)}</span>
                  {t.isToxic && <span className="text-red-500 text-[9px]">⚡</span>}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── CHARTS (center) ────────────────────────────────────────────── */}
        <div className="flex-1 flex flex-col overflow-hidden border-r" style={{ borderColor: "#1a2240" }}>
          <div className="flex border-b shrink-0" style={{ borderColor: "#1a2240" }}>
            {(["price", "pnl", "spread", "volume"] as const).map(tab => (
              <button key={tab}
                className={`px-4 py-1.5 text-[10px] uppercase tracking-widest border-b-2 transition-colors ${chartTab === tab ? "border-indigo-500 text-indigo-300" : "border-transparent text-slate-600 hover:text-slate-400"}`}
                onClick={() => setChartTab(tab)}>
                {tab}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-hidden p-2">
            {chartTab === "price" && (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={priceData} margin={{ top: 4, right: 8, bottom: 0, left: 42 }}>
                  <defs>
                    <linearGradient id="pg" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor="#818cf8" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#818cf8" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="i" hide />
                  <YAxis domain={["auto","auto"]} tick={{ fontSize: 10, fill: "#475569" }} tickFormatter={v => `$${v.toFixed(1)}`} width={44} />
                  <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", fontSize: 11 }}
                    formatter={(v: number) => [`$${fmt3(v)}`, "Price"]} />
                  <Area type="monotone" dataKey="price" stroke="#818cf8" strokeWidth={1.5} fill="url(#pg)" dot={false} />
                </AreaChart>
              </ResponsiveContainer>
            )}

            {chartTab === "pnl" && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={pnlData} margin={{ top: 4, right: 8, bottom: 0, left: 52 }}>
                  <XAxis dataKey="i" hide />
                  <YAxis tick={{ fontSize: 10, fill: "#475569" }} tickFormatter={v => `$${fmtK(v)}`} width={54} />
                  <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", fontSize: 11 }}
                    formatter={(v: number, name: string) => [`$${fmt2(v)}`, name]} />
                  <ReferenceLine y={0} stroke="#334155" strokeDasharray="3 3" />
                  <Line type="monotone" dataKey="mm"      name="Primary MM"    stroke="#818cf8" strokeWidth={2}   dot={false} />
                  <Line type="monotone" dataKey="compMM"  name="Competing MMs" stroke="#67e8f9" strokeWidth={1}   dot={false} />
                  <Line type="monotone" dataKey="predHFT" name="Pred HFT"      stroke="#f87171" strokeWidth={1.5} dot={false} strokeDasharray="4 2" />
                  <Line type="monotone" dataKey="hft"     name="HFT"           stroke="#34d399" strokeWidth={1}   dot={false} />
                  <Line type="monotone" dataKey="retail"  name="Retail"        stroke="#64748b" strokeWidth={1}   dot={false} />
                </LineChart>
              </ResponsiveContainer>
            )}

            {chartTab === "spread" && (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={spreadData} margin={{ top: 4, right: 8, bottom: 0, left: 50 }}>
                  <defs>
                    <linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor="#f59e0b" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="i" hide />
                  <YAxis tick={{ fontSize: 10, fill: "#475569" }} tickFormatter={v => `$${v.toFixed(4)}`} width={52} />
                  <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", fontSize: 11 }}
                    formatter={(v: number) => [`$${fmt3(v)}`, "Spread"]} />
                  <Area type="monotone" dataKey="spread" stroke="#f59e0b" strokeWidth={1.5} fill="url(#sg)" dot={false} />
                </AreaChart>
              </ResponsiveContainer>
            )}

            {chartTab === "volume" && (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={volData} margin={{ top: 4, right: 8, bottom: 0, left: 40 }}>
                  <XAxis dataKey="i" hide />
                  <YAxis tick={{ fontSize: 10, fill: "#475569" }} tickFormatter={v => fmtK(v)} width={42} />
                  <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #1e293b", fontSize: 11 }}
                    formatter={(v: number) => [fmtK(v), "Volume"]} />
                  <Bar dataKey="vol" fill="#6366f1" opacity={0.8} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* PnL legend bar */}
          {chartTab === "pnl" && (
            <div className="flex gap-4 px-4 py-1 border-t shrink-0 text-[10px]" style={{ borderColor: "#1a2240" }}>
              {[
                { label: "Primary MM",   color: "#818cf8", pnl: mm?.totalPnL ?? 0 },
                { label: "Pred HFT",     color: "#f87171", pnl: predHFT?.totalPnL ?? 0 },
                { label: "Comp MMs",     color: "#67e8f9", pnl: compMMs.reduce((s,a)=>s+a.totalPnL,0) },
                { label: "HFT",          color: "#34d399", pnl: hfts.reduce((s,a)=>s+a.totalPnL,0) },
                { label: "Retail",       color: "#64748b", pnl: retails.reduce((s,a)=>s+a.totalPnL,0) },
              ].map(({ label, color, pnl }) => (
                <div key={label} className="flex items-center gap-1">
                  <div className="w-3 h-0.5" style={{ background: color }} />
                  <span className="text-slate-500">{label}</span>
                  <span className="font-bold" style={{ color: pnlColor(pnl) }}>{pnl >= 0 ? "+" : ""}${fmtK(pnl)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ── RIGHT PANEL ────────────────────────────────────────────────── */}
        <div className="w-[296px] flex-shrink-0 overflow-y-auto flex flex-col">

          {/* ▸ Primary Market Maker */}
          {mm && (
            <div className="border-b p-3 shrink-0" style={{ borderColor: "#1a2240" }}>
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full" style={{ background: AGENT_COLOR.marketMaker }} />
                  <span className="text-[11px] font-bold text-indigo-300 uppercase tracking-wider">Primary MM</span>
                </div>
                <span className="text-[10px] text-slate-600">{mm.latencyMs}ms lat</span>
              </div>

              {/* Quotes */}
              <div className="grid grid-cols-3 gap-1 mb-2 text-center text-[11px]">
                <div className="bg-[#0a1528] rounded p-1">
                  <div className="text-[9px] text-slate-600">BID</div>
                  <div className="font-bold text-emerald-400">{fmt3(mm.mmBid ?? 0)}</div>
                </div>
                <div className="bg-[#0f172a] rounded p-1">
                  <div className="text-[9px] text-slate-600">SPD</div>
                  <div className="font-bold text-amber-300">{fmt3(mm.mmSpread ?? 0)}</div>
                </div>
                <div className="bg-[#0a1528] rounded p-1">
                  <div className="text-[9px] text-slate-600">ASK</div>
                  <div className="font-bold text-rose-400">{fmt3(mm.mmAsk ?? 0)}</div>
                </div>
              </div>

              {/* P&L breakdown */}
              <div className="space-y-0.5 text-[10px]">
                <div className="flex justify-between"><span className="text-slate-500">Spread Capture</span><span className="text-emerald-400 font-bold">+${fmtK(mm.spreadCapture ?? 0)}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Adverse Selection</span><span className="text-rose-400">-${fmtK(mm.adverseSelection ?? 0)}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Inventory P&L</span><span style={{ color: pnlColor(mm.inventoryPnL) }}>{mm.inventoryPnL >= 0 ? "+" : ""}${fmt2(mm.inventoryPnL)}</span></div>
                <div className="flex justify-between font-bold border-t pt-0.5" style={{ borderColor: "#1a2240" }}>
                  <span className="text-slate-400">Net P&L</span>
                  <span style={{ color: pnlColor(mm.totalPnL) }}>{mm.totalPnL >= 0 ? "+" : ""}${fmtK(mm.totalPnL)}</span>
                </div>
                <div className="flex justify-between text-[9px] text-slate-600">
                  <span>Fills: {mm.fills} ({mm.fillRate}%)</span>
                  <span>Slippage: ${fmt2(mm.slippage)}</span>
                </div>
              </div>

              <InventoryBar position={mm.position} maxInventory={maxInv} />
              <PerfCard perf={mm.perf} />

              <div className="mt-2 rounded px-2 py-1.5 text-[9px] text-slate-500 leading-4" style={{ background: "#060b17" }}>
                {"spread = base + k₁·σ + k₂·|inv|·P"}
                <br />{"bias = k₃·inv · B  (shift quotes to unwind)"}
              </div>
            </div>
          )}

          {/* ▸ Predatory HFT */}
          {predHFT && (
            <div className="border-b p-3 shrink-0" style={{ borderColor: "#1a2240", background: "#0f0707" }}>
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full animate-pulse" style={{ background: AGENT_COLOR.predatoryHFT }} />
                  <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: AGENT_COLOR.predatoryHFT }}>⚡ Predatory HFT</span>
                </div>
                <span className="text-[10px] text-slate-600">{predHFT.latencyMs.toFixed(2)}ms</span>
              </div>

              <SignalBar value={predHFT.signalStrength ?? 0} />

              {predHFT.activeSignals && predHFT.activeSignals.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1">
                  {predHFT.activeSignals.map((sig, i) => (
                    <span key={i} className="px-1 py-px rounded text-[9px] font-bold" style={{ background: "#200a0a", color: "#f87171" }}>{sig}</span>
                  ))}
                </div>
              )}

              {predHFT.predSignalHistory && predHFT.predSignalHistory.length > 5 && (
                <div className="mt-1">
                  <Sparkline data={predHFT.predSignalHistory} color="#f87171" />
                </div>
              )}

              <div className="space-y-0.5 text-[10px] mt-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-500">Position</span>
                  <span style={{ color: pnlColor(predHFT.position) }}>{predHFT.position >= 0 ? "L" : "S"} {Math.abs(predHFT.position)}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span className="text-slate-400">Net P&L</span>
                  <span style={{ color: pnlColor(predHFT.totalPnL) }}>{predHFT.totalPnL >= 0 ? "+" : ""}${fmtK(predHFT.totalPnL)}</span>
                </div>
                <div className="flex justify-between text-[9px] text-slate-600">
                  <span>Fills: {predHFT.fills}</span>
                  <span>W/L: {predHFT.perf.winCount}/{predHFT.perf.lossCount}</span>
                </div>
              </div>
              <PerfCard perf={predHFT.perf} compact />
            </div>
          )}

          {/* ▸ Competing MMs */}
          <div className="border-b shrink-0" style={{ borderColor: "#1a2240" }}>
            <button
              className="w-full flex items-center justify-between px-3 py-1.5 text-[10px] text-slate-500 uppercase tracking-widest hover:text-slate-300"
              onClick={() => setShowCompMMs(!showCompMMs)}
            >
              <span><span className="font-bold" style={{ color: AGENT_COLOR.competingMM }}>Competing MMs</span><span className="ml-2 text-slate-700">({compMMs.length})</span></span>
              <span>{showCompMMs ? "▲" : "▼"}</span>
            </button>
            {showCompMMs && compMMs.map(cmm => (
              <div key={cmm.id} className="px-3 pb-2 border-t text-[10px]" style={{ borderColor: "#1a2240" }}>
                <div className="flex items-center justify-between mt-1.5 mb-1">
                  <div className="flex items-center gap-1.5">
                    <div className="w-1.5 h-1.5 rounded-full" style={{ background: AGENT_COLOR.competingMM }} />
                    <span className="font-bold text-cyan-300">{cmm.displayName}</span>
                  </div>
                  <span className="text-[9px] text-slate-600">{cmm.latencyMs}ms</span>
                </div>
                <div className="grid grid-cols-3 text-[9px] mb-1">
                  <span className="text-emerald-400">B {fmt3(cmm.mmBid ?? 0)}</span>
                  <span className="text-center text-amber-300">{fmt3(cmm.mmSpread ?? 0)}</span>
                  <span className="text-right text-rose-400">A {fmt3(cmm.mmAsk ?? 0)}</span>
                </div>
                <div className="flex justify-between text-[9px]">
                  <span className="text-slate-600">Pos: <span className="text-slate-400">{cmm.position >= 0 ? "L" : "S"}{Math.abs(cmm.position)}</span></span>
                  <span className="text-slate-600">F: <span className="text-slate-400">{cmm.fills}</span></span>
                  <span className="font-bold" style={{ color: pnlColor(cmm.totalPnL) }}>{cmm.totalPnL >= 0 ? "+" : ""}${fmtK(cmm.totalPnL)}</span>
                </div>
                <div className="flex justify-between text-[9px] mt-0.5 text-slate-600">
                  <span>Win%: <span style={{ color: cmm.perf.winRate >= 50 ? "#10b981" : "#f87171" }}>{cmm.perf.winRate || "—"}%</span></span>
                  <span>MaxDD: <span className="text-amber-400">${fmtK(cmm.perf.maxDrawdown)}</span></span>
                  <span>Sprd: <span className="text-slate-400">{fmtK(cmm.spreadCapture ?? 0)}</span></span>
                </div>
              </div>
            ))}
          </div>

          {/* ▸ Standard HFT */}
          <div className="border-b shrink-0" style={{ borderColor: "#1a2240" }}>
            <button
              className="w-full flex items-center justify-between px-3 py-1.5 text-[10px] text-slate-500 uppercase tracking-widest hover:text-slate-300"
              onClick={() => setShowHFTs(!showHFTs)}
            >
              <span><span className="font-bold" style={{ color: AGENT_COLOR.hft }}>HFT Agents</span><span className="ml-2 text-slate-700">({hfts.length})</span></span>
              <span>{showHFTs ? "▲" : "▼"}</span>
            </button>
            {showHFTs && hfts.map(hft => (
              <div key={hft.id} className="px-3 pb-2 border-t text-[10px]" style={{ borderColor: "#1a2240" }}>
                <div className="flex items-center justify-between mt-1.5 mb-1">
                  <div className="flex items-center gap-1.5">
                    <div className="w-1.5 h-1.5 rounded-full" style={{ background: AGENT_COLOR.hft }} />
                    <span className="font-bold text-emerald-300">{hft.displayName}</span>
                  </div>
                  <span className="text-[9px] text-slate-600">{hft.latencyMs}ms</span>
                </div>
                <div className="flex justify-between text-[9px]">
                  <span className="text-slate-600">Pos: <span style={{ color: pnlColor(hft.position) }}>{hft.position >= 0 ? "L" : "S"}{Math.abs(hft.position)}</span></span>
                  <span className="text-slate-600">F: {hft.fills}</span>
                  <span className="font-bold" style={{ color: pnlColor(hft.totalPnL) }}>{hft.totalPnL >= 0 ? "+" : ""}${fmtK(hft.totalPnL)}</span>
                </div>
              </div>
            ))}
          </div>

          {/* ▸ Retail */}
          <div className="border-b shrink-0" style={{ borderColor: "#1a2240" }}>
            <button
              className="w-full flex items-center justify-between px-3 py-1.5 text-[10px] text-slate-500 uppercase tracking-widest hover:text-slate-300"
              onClick={() => setShowRetail(!showRetail)}
            >
              <span><span className="font-bold" style={{ color: AGENT_COLOR.retail }}>Retail</span><span className="ml-2 text-slate-700">({retails.length})</span></span>
              <span>{showRetail ? "▲" : "▼"}</span>
            </button>
            {showRetail && retails.map(rt => (
              <div key={rt.id} className="px-3 pb-1 border-t text-[9px] flex justify-between mt-1" style={{ borderColor: "#1a2240" }}>
                <span className="text-slate-500">{rt.displayName}</span>
                <span style={{ color: pnlColor(rt.totalPnL) }}>{rt.totalPnL >= 0 ? "+" : ""}${fmtK(rt.totalPnL)}</span>
              </div>
            ))}
          </div>

          {/* ▸ Market Summary */}
          <div className="p-3 shrink-0">
            <div className="text-[10px] text-slate-500 uppercase tracking-widest font-bold mb-2">Market Summary</div>
            <div className="space-y-0.5 text-[10px]">
              <div className="flex justify-between"><span className="text-slate-500">Total Volume</span><span>{fmtK(analytics.totalVolume)}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Total Fills</span><span>{analytics.totalFills.toLocaleString()}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Realized Vol</span><span style={{ color: vr.color }}>{(snap.volatility * 100).toFixed(3)}%</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Vol Regime</span><span style={{ color: vr.color }}>{snap.volRegime.toUpperCase()}</span></div>
              <div className="flex justify-between"><span className="text-slate-500">Adverse Press</span><span className="text-amber-400">{(snap.adversePressure * 1e4).toFixed(2)} bp</span></div>
            </div>

            {/* P&L summary mini-bars */}
            <div className="mt-3 space-y-1">
              <div className="text-[9px] text-slate-600 uppercase tracking-widest mb-1">P&L by Class</div>
              {[
                { label: "Primary MM",  color: AGENT_COLOR.marketMaker,  pnl: mm?.totalPnL ?? 0 },
                { label: "Pred HFT",   color: AGENT_COLOR.predatoryHFT, pnl: predHFT?.totalPnL ?? 0 },
                { label: "Comp MMs",   color: AGENT_COLOR.competingMM,  pnl: compMMs.reduce((s,a)=>s+a.totalPnL,0) },
                { label: "HFT",        color: AGENT_COLOR.hft,          pnl: hfts.reduce((s,a)=>s+a.totalPnL,0) },
                { label: "Retail",     color: AGENT_COLOR.retail,       pnl: retails.reduce((s,a)=>s+a.totalPnL,0) },
              ].map(({ label, color, pnl }) => (
                <div key={label} className="flex items-center gap-1.5 text-[10px]">
                  <div className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
                  <span className="text-slate-500 w-20 shrink-0">{label}</span>
                  <div className="flex-1 h-1 bg-[#0f172a] rounded overflow-hidden">
                    <div className="h-full rounded" style={{ width: `${Math.min(100, Math.abs(pnl) / 500)}%`, background: pnl >= 0 ? "#10b981" : "#ef4444", opacity: 0.8 }} />
                  </div>
                  <span className="text-right w-14 font-bold" style={{ color: pnlColor(pnl) }}>{pnl >= 0 ? "+" : ""}${fmtK(pnl)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
