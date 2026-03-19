import { useEffect, useRef, useState, useCallback } from "react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface OrderBookEntry {
  price: number;
  size: number;
  total: number;
}

interface OrderParticle {
  id: number;
  type: "hft" | "retail";
  side: "buy" | "sell";
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  price: number;
  size: number;
  speed: number;
  progress: number;
  // front-run pairing
  isFrontRunner: boolean;
  frontRunPairId?: number;  // retail id that this HFT is racing
  frontRunHftId?: number;   // hft id that is racing this retail order
  slippage: number;         // retail only: how much worse the fill is
}

interface DetectionFlash {
  id: number;
  serverIdx: number;
  born: number;
}

interface MatchFlash {
  id: number;
  x: number;
  y: number;
  side: "buy" | "sell";
  born: number;
  isFrontRun: boolean;
}

interface TradeEntry {
  id: number;
  time: string;
  tag: string;
  msg: string;
  color: string;
  tagColor: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const TICKER = "RPLX";
const INITIAL_PRICE = 142.50;
const FRONT_RUN_CHANCE = 0.72;    // 72% of retail orders get front-run
const SLIPPAGE_PER_FRONTRUN = 0.02; // $0.02 average slippage per front-run

const HFT_SERVERS = [
  { id: 0, x: 9,  y: 16, side: "left"  as const },
  { id: 1, x: 9,  y: 44, side: "left"  as const },
  { id: 2, x: 9,  y: 70, side: "left"  as const },
  { id: 3, x: 88, y: 24, side: "right" as const },
  { id: 4, x: 88, y: 54, side: "right" as const },
];

const RETAIL_TRADERS = [
  { id: 0, x: 4,  y: 32, side: "left"  as const },
  { id: 1, x: 4,  y: 57, side: "left"  as const },
  { id: 2, x: 92, y: 38, side: "right" as const },
  { id: 3, x: 92, y: 64, side: "right" as const },
];

let _idCounter = 0;
const newId = () => _idCounter++;

// ─── Order Book generation ────────────────────────────────────────────────────

function buildBook(mid: number, spread = 0.10): { bids: OrderBookEntry[]; asks: OrderBookEntry[] } {
  const bids: OrderBookEntry[] = [];
  const asks: OrderBookEntry[] = [];
  let bt = 0, at = 0;
  for (let i = 0; i < 5; i++) {
    const bp = +(mid - spread / 2 - i * 0.05 - Math.random() * 0.04).toFixed(2);
    const bs = Math.floor(100 + Math.random() * 1200);
    bt += bs;
    bids.push({ price: bp, size: bs, total: bt });

    const ap = +(mid + spread / 2 + i * 0.05 + Math.random() * 0.04).toFixed(2);
    const as_ = Math.floor(100 + Math.random() * 1200);
    at += as_;
    asks.push({ price: ap, size: as_, total: at });
  }
  return { bids, asks };
}

function easeInOut(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function getPos(p: OrderParticle) {
  const e = easeInOut(Math.min(p.progress, 1));
  return {
    x: p.startX + (p.endX - p.startX) * e,
    y: p.startY + (p.endY - p.startY) * e,
  };
}

function fmtTime() {
  return new Date().toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function StockMarket() {
  const [price, setPrice]           = useState(INITIAL_PRICE);
  const [priceDir, setPriceDir]     = useState<"up" | "down" | "flat">("flat");
  const [hiLo, setHiLo]             = useState({ hi: INITIAL_PRICE, lo: INITIAL_PRICE });
  const [book, setBook]             = useState(() => buildBook(INITIAL_PRICE));
  const [particles, setParticles]   = useState<OrderParticle[]>([]);
  const [detFlashes, setDetFlashes] = useState<DetectionFlash[]>([]);
  const [matchFlashes, setMatchFlashes] = useState<MatchFlash[]>([]);
  const [tradeLog, setTradeLog]     = useState<TradeEntry[]>([]);
  const [stats, setStats]           = useState({
    hftOrders: 0, retailOrders: 0, frontRuns: 0,
    totalSlippage: 0, volume: 0,
  });

  const containerRef  = useRef<HTMLDivElement>(null);
  const rafRef        = useRef(0);
  const lastTRef      = useRef(0);
  const priceRef      = useRef(INITIAL_PRICE);
  const hiRef         = useRef(INITIAL_PRICE);
  const loRef         = useRef(INITIAL_PRICE);

  // ── particle creation helpers ──────────────────────────────────────────────

  const getContainerCenter = useCallback(() => {
    const r = containerRef.current?.getBoundingClientRect();
    if (!r) return { cx: 400, cy: 300, w: 800, h: 600 };
    return { cx: r.width / 2, cy: r.height / 2, w: r.width, h: r.height };
  }, []);

  const spawnRetailOrder = useCallback((side: "buy" | "sell") => {
    const { cx, cy, w, h } = getContainerCenter();
    const trader = RETAIL_TRADERS[Math.floor(Math.random() * RETAIL_TRADERS.length)];

    const startX = (trader.x / 100) * w + (trader.side === "left" ? 20 : -20);
    const startY = (trader.y / 100) * h + 8;
    const endX   = cx + (Math.random() - 0.5) * 18;
    const endY   = cy + (Math.random() - 0.5) * 18;

    const retailSpeed   = 0.7 + Math.random() * 0.5;
    const retailPrice   = +(priceRef.current + (side === "buy" ? 0.03 : -0.03)).toFixed(2);
    const retailSize    = Math.floor(50 + Math.random() * 350);
    const willFrontRun  = Math.random() < FRONT_RUN_CHANCE;
    const slip          = willFrontRun ? +(SLIPPAGE_PER_FRONTRUN + Math.random() * 0.02).toFixed(2) : 0;
    const retailId      = newId();

    const retailParticle: OrderParticle = {
      id:              retailId,
      type:            "retail",
      side,
      startX, startY, endX, endY,
      price:           willFrontRun ? +(retailPrice + slip * (side === "buy" ? 1 : -1)).toFixed(2) : retailPrice,
      size:            retailSize,
      speed:           retailSpeed,
      progress:        0,
      isFrontRunner:   false,
      frontRunHftId:   willFrontRun ? retailId + 1 : undefined,
      slippage:        slip,
    };

    setParticles(prev => [...prev.slice(-80), retailParticle]);

    // If front-running: launch HFT counterpart immediately
    if (willFrontRun) {
      // Pick closest HFT server
      const server = HFT_SERVERS[Math.floor(Math.random() * HFT_SERVERS.length)];
      const hftStartX = (server.x / 100) * w + (server.side === "left" ? 30 : -30);
      const hftStartY = (server.y / 100) * h + 20;

      const hftId     = retailId + 1;
      const hftSpeed  = 3.8 + Math.random() * 2.0;  // 4-6x faster than retail
      const hftPrice  = retailPrice; // HFT gets best price
      const hftSize   = Math.floor(500 + Math.random() * 3500);

      const hftParticle: OrderParticle = {
        id:            hftId,
        type:          "hft",
        side,                              // same side — front-running
        startX:        hftStartX,
        startY:        hftStartY,
        endX,
        endY,
        price:         hftPrice,
        size:          hftSize,
        speed:         hftSpeed,
        progress:      0.04,               // tiny head start (co-located)
        isFrontRunner: true,
        frontRunPairId: retailId,
        slippage:      0,
      };

      // Detection flash near the detecting server
      const flashId = newId();
      setDetFlashes(prev => [...prev.slice(-10), { id: flashId, serverIdx: server.id, born: Date.now() }]);

      setTimeout(() => {
        setParticles(prev => [...prev.slice(-80), hftParticle]);
      }, 20); // tiny delay so retail particle is visibly "first" to set off
    }

    setStats(prev => ({ ...prev, retailOrders: prev.retailOrders + 1 }));
  }, [getContainerCenter]);

  const spawnHftOrder = useCallback((side: "buy" | "sell") => {
    const { cx, cy, w, h } = getContainerCenter();
    const server = HFT_SERVERS[Math.floor(Math.random() * HFT_SERVERS.length)];

    const startX = (server.x / 100) * w + (server.side === "left" ? 30 : -30);
    const startY = (server.y / 100) * h + 20;
    const endX   = cx + (Math.random() - 0.5) * 22;
    const endY   = cy + (Math.random() - 0.5) * 22;

    const particle: OrderParticle = {
      id:            newId(),
      type:          "hft",
      side,
      startX, startY, endX, endY,
      price:         +(priceRef.current + (side === "buy" ? 0.01 : -0.01)).toFixed(2),
      size:          Math.floor(200 + Math.random() * 2000),
      speed:         3.0 + Math.random() * 1.5,
      progress:      0,
      isFrontRunner: false,
      slippage:      0,
    };

    setParticles(prev => [...prev.slice(-80), particle]);
    setStats(prev => ({ ...prev, hftOrders: prev.hftOrders + 1 }));
  }, [getContainerCenter]);

  // ── spawning timers ──────────────────────────────────────────────────────

  useEffect(() => {
    let hftT: ReturnType<typeof setTimeout>;
    let retT: ReturnType<typeof setTimeout>;

    const loopHft = () => {
      spawnHftOrder(Math.random() > 0.5 ? "buy" : "sell");
      hftT = setTimeout(loopHft, 160 + Math.random() * 200);
    };
    const loopRet = () => {
      spawnRetailOrder(Math.random() > 0.5 ? "buy" : "sell");
      retT = setTimeout(loopRet, 1000 + Math.random() * 1600);
    };

    hftT = setTimeout(loopHft, 400);
    retT = setTimeout(loopRet, 700);
    return () => { clearTimeout(hftT); clearTimeout(retT); };
  }, [spawnHftOrder, spawnRetailOrder]);

  // ── order execution ──────────────────────────────────────────────────────

  const executeOrder = useCallback((p: OrderParticle, cx: number, cy: number) => {
    const isFrontRun = p.isFrontRunner;
    const isRetailMatched = p.type === "retail" && (p.frontRunHftId !== undefined);

    // Price impact
    const impact = p.type === "hft" ? 0.008 : 0.018;
    const delta  = p.side === "buy" ? impact : -impact;
    const noise  = (Math.random() - 0.5) * 0.004;
    const newPrice = Math.max(50, +(priceRef.current + delta + noise).toFixed(2));

    setPriceDir(newPrice > priceRef.current ? "up" : newPrice < priceRef.current ? "down" : "flat");
    priceRef.current = newPrice;

    if (newPrice > hiRef.current) { hiRef.current = newPrice; setHiLo(h => ({ ...h, hi: newPrice })); }
    if (newPrice < loRef.current) { loRef.current = newPrice; setHiLo(h => ({ ...h, lo: newPrice })); }

    setPrice(newPrice);

    // Spread tightens when HFT is very active (market-making)
    const spread = isFrontRun ? 0.06 : p.type === "hft" ? 0.08 : 0.12;
    setBook(buildBook(newPrice, spread));

    // Match flash at exchange
    const mf: MatchFlash = {
      id: newId(), x: cx, y: cy,
      side: p.side,
      born: Date.now(),
      isFrontRun,
    };
    setMatchFlashes(prev => [...prev.slice(-8), mf]);

    // Trade log entry
    const time = fmtTime();
    if (isFrontRun) {
      setTradeLog(prev => [{
        id: newId(), time,
        tag:      "⚡FRNT",
        msg:      `HFT ${p.side.toUpperCase()} ${p.size.toLocaleString()} @ $${p.price.toFixed(2)}`,
        color:    p.side === "buy" ? "#22d3ee" : "#f472b6",
        tagColor: "#f59e0b",
      }, ...prev.slice(0, 13)]);
      setStats(prev => ({
        ...prev,
        hftOrders:    prev.hftOrders + 1,
        frontRuns:    prev.frontRuns + 1,
        volume:       prev.volume + p.size,
      }));
    } else if (isRetailMatched) {
      setTradeLog(prev => [{
        id: newId(), time,
        tag:      "↩MTCH",
        msg:      `RET ${p.side.toUpperCase()} ${p.size} @ $${p.price.toFixed(2)} slip -$${p.slippage.toFixed(2)}`,
        color:    "#94a3b8",
        tagColor: "#ef4444",
      }, ...prev.slice(0, 13)]);
      setStats(prev => ({
        ...prev,
        totalSlippage: +(prev.totalSlippage + p.slippage).toFixed(2),
        volume:        prev.volume + p.size,
      }));
    } else if (p.type === "retail") {
      setTradeLog(prev => [{
        id: newId(), time,
        tag:      "RET",
        msg:      `${p.side.toUpperCase()} ${p.size} @ $${p.price.toFixed(2)} ✓`,
        color:    p.side === "buy" ? "#86efac" : "#fca5a5",
        tagColor: "#64748b",
      }, ...prev.slice(0, 13)]);
      setStats(prev => ({ ...prev, volume: prev.volume + p.size }));
    } else {
      setStats(prev => ({ ...prev, volume: prev.volume + p.size }));
    }
  }, []);

  // ── animation loop ────────────────────────────────────────────────────────

  useEffect(() => {
    const tick = (t: number) => {
      const dt = Math.min(t - lastTRef.current, 50);
      lastTRef.current = t;

      const { cx, cy } = (() => {
        const r = containerRef.current?.getBoundingClientRect();
        return r ? { cx: r.width / 2, cy: r.height / 2 } : { cx: 400, cy: 300 };
      })();

      setParticles(prev => {
        const next: OrderParticle[] = [];
        for (const p of prev) {
          const step = p.speed * (dt / 16) / 100;
          const newProg = p.progress + step;
          if (newProg >= 1) {
            executeOrder(p, cx, cy);
          } else {
            next.push({ ...p, progress: newProg });
          }
        }
        return next;
      });

      // Age out flashes
      const now = Date.now();
      setDetFlashes(prev => prev.filter(f => now - f.born < 800));
      setMatchFlashes(prev => prev.filter(f => now - f.born < 600));

      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [executeOrder]);

  // ── derived ──────────────────────────────────────────────────────────────

  const priceChangeAbs = (price - INITIAL_PRICE);
  const priceChangePct = (priceChangeAbs / INITIAL_PRICE) * 100;
  const priceUp = priceChangeAbs >= 0;
  const maxBid  = book.bids[book.bids.length - 1]?.total || 1;
  const maxAsk  = book.asks[book.asks.length - 1]?.total || 1;
  const frontRunPct = stats.retailOrders > 0
    ? ((stats.frontRuns / stats.retailOrders) * 100).toFixed(0)
    : "0";

  // Bid/ask imbalance (0–1, 0.5 = balanced)
  const totalBid = book.bids[book.bids.length - 1]?.total || 1;
  const totalAsk = book.asks[book.asks.length - 1]?.total || 1;
  const imbalance = totalBid / (totalBid + totalAsk);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden" style={{ background: "hsl(220,20%,5%)" }}>

      {/* ── HEADER ──────────────────────────────────────────────────────────── */}
      <header style={{
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 20,
        padding: "8px 20px",
        borderBottom: "1px solid rgba(99,102,241,0.2)",
        background: "hsl(220,20%,6%)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{
            width: 32, height: 32, borderRadius: 6,
            background: "linear-gradient(135deg, #4f46e5, #7c3aed)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 11, fontWeight: 700, color: "#fff", letterSpacing: 1,
          }}>EX</div>
          <span style={{ fontSize: 11, fontWeight: 600, color: "#818cf8", letterSpacing: 3, textTransform: "uppercase" }}>
            ReplyX Exchange
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginLeft: 12 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: "rgba(255,255,255,0.5)", letterSpacing: 2 }}>{TICKER}</span>
          <span
            key={price}
            style={{
              fontSize: 30, fontWeight: 800, fontFamily: "monospace", letterSpacing: -1,
              color: priceDir === "up" ? "#34d399" : priceDir === "down" ? "#f87171" : "#e2e8f0",
              transition: "color 0.4s",
            }}
          >
            ${price.toFixed(2)}
          </span>
          <span style={{
            fontSize: 13, fontWeight: 600, fontFamily: "monospace",
            color: priceUp ? "#34d399" : "#f87171",
          }}>
            {priceUp ? "+" : ""}{priceChangeAbs.toFixed(2)}&nbsp;({priceUp ? "+" : ""}{priceChangePct.toFixed(2)}%)
          </span>
        </div>

        <div style={{ marginLeft: "auto", display: "flex", gap: 24, fontSize: 11, color: "rgba(255,255,255,0.4)" }}>
          <span>HFT: <b style={{ color: "#22d3ee" }}>{stats.hftOrders.toLocaleString()}</b></span>
          <span>Retail: <b style={{ color: "#fbbf24" }}>{stats.retailOrders}</b></span>
          <span>Front-runs: <b style={{ color: "#f59e0b" }}>{stats.frontRuns} ({frontRunPct}%)</b></span>
          <span>Slip: <b style={{ color: "#ef4444" }}>-${stats.totalSlippage.toFixed(2)}</b></span>
          <span>Vol: <b style={{ color: "rgba(255,255,255,0.6)" }}>{stats.volume.toLocaleString()}</b></span>
        </div>
      </header>

      {/* ── BODY ────────────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", overflow: "hidden", minHeight: 0 }}>

        {/* ── ORDER BOOK ──────────────────────────────────────────────────── */}
        <aside style={{
          flexShrink: 0, width: 196,
          borderRight: "1px solid rgba(99,102,241,0.15)",
          background: "hsl(220,20%,6%)",
          display: "flex", flexDirection: "column", overflow: "hidden",
        }}>
          <div style={{ padding: "6px 12px", borderBottom: "1px solid rgba(99,102,241,0.15)" }}>
            <span style={{ fontSize: 10, fontWeight: 600, color: "rgba(255,255,255,0.4)", letterSpacing: 2, textTransform: "uppercase" }}>
              Level 2 · Order Book
            </span>
          </div>

          {/* Bid/Ask imbalance bar */}
          <div style={{ padding: "4px 8px 2px" }}>
            <div style={{ height: 4, borderRadius: 2, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
              <div style={{
                height: "100%",
                width: `${imbalance * 100}%`,
                background: "linear-gradient(90deg, #22d3ee, #34d399)",
                borderRadius: 2,
                transition: "width 0.4s",
              }} />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 2, fontSize: 9, color: "rgba(255,255,255,0.25)" }}>
              <span>BID {(imbalance * 100).toFixed(0)}%</span>
              <span>ASK {((1 - imbalance) * 100).toFixed(0)}%</span>
            </div>
          </div>

          {/* Column headers */}
          <div style={{ display: "flex", justifyContent: "space-between", padding: "2px 10px", fontSize: 9, color: "rgba(255,255,255,0.25)", fontWeight: 700, letterSpacing: 1 }}>
            <span>PRICE</span><span>SIZE</span><span>TOTAL</span>
          </div>

          {/* Asks – reversed (lowest ask at bottom, closest to spread) */}
          <div style={{ display: "flex", flexDirection: "column-reverse", flex: 1, overflow: "hidden" }}>
            {book.asks.map((ask, i) => {
              const depth = (ask.total / maxAsk) * 100;
              return (
                <div key={`a${i}`} style={{ position: "relative", display: "flex", justifyContent: "space-between", padding: "2px 10px", fontSize: 11, fontFamily: "monospace", overflow: "hidden" }}>
                  <div style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: `${depth}%`, background: "rgba(239,68,68,0.08)" }} />
                  <span style={{ color: "#f87171", zIndex: 1, position: "relative" }}>{ask.price.toFixed(2)}</span>
                  <span style={{ color: "rgba(255,255,255,0.55)", zIndex: 1, position: "relative" }}>{ask.size}</span>
                  <span style={{ color: "rgba(255,255,255,0.25)", zIndex: 1, position: "relative" }}>{ask.total}</span>
                </div>
              );
            })}
          </div>

          {/* Spread row */}
          <div style={{
            display: "flex", justifyContent: "space-between", alignItems: "center",
            padding: "4px 10px",
            borderTop: "1px solid rgba(99,102,241,0.2)",
            borderBottom: "1px solid rgba(99,102,241,0.2)",
            background: "rgba(99,102,241,0.06)",
          }}>
            <span style={{ fontSize: 9, color: "rgba(129,140,248,0.6)", letterSpacing: 1 }}>SPREAD</span>
            <span style={{ fontSize: 11, fontFamily: "monospace", fontWeight: 700, color: "#a5b4fc" }}>
              ${Math.max(0, (book.asks[0]?.price ?? 0) - (book.bids[0]?.price ?? 0)).toFixed(2)}
            </span>
          </div>

          {/* Bids */}
          <div style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
            {book.bids.map((bid, i) => {
              const depth = (bid.total / maxBid) * 100;
              return (
                <div key={`b${i}`} style={{ position: "relative", display: "flex", justifyContent: "space-between", padding: "2px 10px", fontSize: 11, fontFamily: "monospace", overflow: "hidden" }}>
                  <div style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: `${depth}%`, background: "rgba(34,197,94,0.08)" }} />
                  <span style={{ color: "#4ade80", zIndex: 1, position: "relative" }}>{bid.price.toFixed(2)}</span>
                  <span style={{ color: "rgba(255,255,255,0.55)", zIndex: 1, position: "relative" }}>{bid.size}</span>
                  <span style={{ color: "rgba(255,255,255,0.25)", zIndex: 1, position: "relative" }}>{bid.total}</span>
                </div>
              );
            })}
          </div>
        </aside>

        {/* ── ARENA ───────────────────────────────────────────────────────── */}
        <main ref={containerRef} style={{
          flex: 1, position: "relative", overflow: "hidden",
          backgroundImage: "linear-gradient(rgba(99,102,241,0.035) 1px,transparent 1px),linear-gradient(90deg,rgba(99,102,241,0.035) 1px,transparent 1px)",
          backgroundSize: "32px 32px",
        }}>
          {/* HFT Servers */}
          {HFT_SERVERS.map((s, si) => {
            const isDetecting = detFlashes.some(f => f.serverIdx === s.id && Date.now() - f.born < 800);
            return <HFTServerEl key={s.id} x={s.x} y={s.y} detecting={isDetecting} idx={si} />;
          })}

          {/* Retail Traders */}
          {RETAIL_TRADERS.map(t => (
            <RetailTraderEl key={t.id} x={t.x} y={t.y} />
          ))}

          {/* Exchange Hub */}
          <ExchangeHub price={price} priceDir={priceDir} />

          {/* SVG overlay: connection lines between front-run pairs */}
          <svg
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 12 }}
          >
            {particles
              .filter(p => p.isFrontRunner && p.frontRunPairId !== undefined)
              .map(hft => {
                const retail = particles.find(r => r.id === hft.frontRunPairId);
                if (!retail) return null;
                const hp = getPos(hft);
                const rp = getPos(retail);
                return (
                  <line
                    key={`link-${hft.id}`}
                    x1={hp.x} y1={hp.y} x2={rp.x} y2={rp.y}
                    stroke="rgba(245,158,11,0.35)"
                    strokeWidth={1}
                    strokeDasharray="4 4"
                  />
                );
              })}
          </svg>

          {/* Order particles */}
          {particles.map(p => <OrderParticleEl key={p.id} particle={p} />)}

          {/* Match flashes at exchange */}
          {matchFlashes.map(mf => {
            const age = (Date.now() - mf.born) / 600;
            const opacity = Math.max(0, 1 - age);
            const scale = 1 + age * 2.5;
            const color = mf.isFrontRun
              ? `rgba(245,158,11,${opacity * 0.7})`
              : mf.side === "buy"
                ? `rgba(52,211,153,${opacity * 0.6})`
                : `rgba(248,113,113,${opacity * 0.6})`;
            return (
              <div key={mf.id} style={{
                position: "absolute",
                left: mf.x,
                top: mf.y,
                width: 80, height: 80,
                transform: `translate(-50%,-50%) scale(${scale})`,
                borderRadius: "50%",
                border: `2px solid ${color}`,
                pointerEvents: "none",
                zIndex: 18,
              }} />
            );
          })}

          {/* Legend */}
          <div style={{
            position: "absolute", bottom: 10, left: "50%", transform: "translateX(-50%)",
            display: "flex", gap: 20, fontSize: 9, color: "rgba(255,255,255,0.3)",
            background: "rgba(0,0,0,0.3)", padding: "4px 12px", borderRadius: 20,
          }}>
            <LegendItem color="rgba(0,255,200,0.6)" shape="rect" label="HFT Server" />
            <LegendItem color="rgba(251,191,36,0.6)" shape="square" label="Retail Trader" />
            <LegendItem color="#00ffb4" shape="dot" label="HFT Order" />
            <LegendItem color="#fbbf24" shape="dot" label="Retail Order" />
            <LegendItem color="rgba(245,158,11,0.7)" shape="line" label="Front-run link" />
          </div>
        </main>

        {/* ── TRADE LOG ───────────────────────────────────────────────────── */}
        <aside style={{
          flexShrink: 0, width: 220,
          borderLeft: "1px solid rgba(99,102,241,0.15)",
          background: "hsl(220,20%,6%)",
          display: "flex", flexDirection: "column", overflow: "hidden",
        }}>
          <div style={{ padding: "6px 12px", borderBottom: "1px solid rgba(99,102,241,0.15)" }}>
            <span style={{ fontSize: 10, fontWeight: 600, color: "rgba(255,255,255,0.4)", letterSpacing: 2, textTransform: "uppercase" }}>
              Time &amp; Sales
            </span>
          </div>

          <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            {tradeLog.map(entry => (
              <div key={entry.id} style={{
                display: "flex", alignItems: "center", gap: 5,
                padding: "3px 8px",
                borderBottom: "1px solid rgba(255,255,255,0.03)",
                fontSize: 10, fontFamily: "monospace",
              }}>
                <span style={{ color: "rgba(255,255,255,0.25)", flexShrink: 0 }}>{entry.time}</span>
                <span style={{
                  flexShrink: 0, padding: "0 4px", borderRadius: 2,
                  fontSize: 9, fontWeight: 700, letterSpacing: 0.5,
                  background: `${entry.tagColor}22`,
                  color: entry.tagColor,
                  border: `1px solid ${entry.tagColor}44`,
                }}>{entry.tag}</span>
                <span style={{ color: entry.color, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.msg}</span>
              </div>
            ))}
          </div>

          {/* Stats panel */}
          <div style={{ borderTop: "1px solid rgba(99,102,241,0.15)", padding: "10px 12px" }}>
            <div style={{ fontSize: 9, fontWeight: 700, color: "rgba(255,255,255,0.25)", letterSpacing: 2, marginBottom: 8, textTransform: "uppercase" }}>
              Market Stats
            </div>
            <StatRow label="Open"        value={`$${INITIAL_PRICE.toFixed(2)}`}         color="rgba(255,255,255,0.5)" />
            <StatRow label="Last"        value={`$${price.toFixed(2)}`}                  color={priceUp ? "#4ade80" : "#f87171"} />
            <StatRow label="Hi"          value={`$${hiLo.hi.toFixed(2)}`}                color="#4ade80" />
            <StatRow label="Lo"          value={`$${hiLo.lo.toFixed(2)}`}                color="#f87171" />
            <StatRow label="Front-run %"  value={`${frontRunPct}%`}                      color="#f59e0b" />
            <StatRow label="Total Slip"  value={`-$${stats.totalSlippage.toFixed(2)}`}   color="#ef4444" />
            <StatRow label="HFT ratio"   value={`${stats.hftOrders + stats.retailOrders > 0 ? ((stats.hftOrders / (stats.hftOrders + stats.retailOrders)) * 100).toFixed(0) : 0}%`} color="#22d3ee" />
          </div>

          {/* Explainer */}
          <div style={{
            borderTop: "1px solid rgba(99,102,241,0.1)",
            padding: "8px 12px",
            fontSize: 9, color: "rgba(255,255,255,0.22)", lineHeight: 1.5,
          }}>
            <b style={{ color: "#f59e0b" }}>⚡FRNT</b> — HFT detects retail order and races to exchange first, locking in best price.<br />
            <b style={{ color: "#ef4444" }}>↩MTCH</b> — Retail order fills against the HFT at a worse price (slippage).
          </div>
        </aside>
      </div>
    </div>
  );
}

// ─── Sub-components ────────────────────────────────────────────────────────────

function HFTServerEl({ x, y, detecting, idx }: { x: number; y: number; detecting: boolean; idx: number }) {
  return (
    <div style={{
      position: "absolute",
      left: `${x}%`,
      top: `${y}%`,
      width: 30, height: 76,
      transform: "translate(-50%, -50%)",
      background: "linear-gradient(180deg, hsl(185,60%,11%) 0%, hsl(185,70%,8%) 100%)",
      border: detecting
        ? "1px solid rgba(245,158,11,0.9)"
        : "1px solid rgba(0,255,200,0.32)",
      borderRadius: 3,
      display: "flex", flexDirection: "column", alignItems: "center",
      padding: "5px 3px 4px",
      gap: 3,
      zIndex: 10,
      boxShadow: detecting
        ? "0 0 16px 4px rgba(245,158,11,0.5), 0 0 6px 2px rgba(245,158,11,0.4), inset 0 0 10px rgba(245,158,11,0.1)"
        : "0 0 8px 2px rgba(0,255,200,0.22), 0 0 20px 4px rgba(0,255,200,0.1), inset 0 0 8px rgba(0,255,200,0.08)",
      transition: "box-shadow 0.15s, border-color 0.15s",
    }}>
      {/* Top label */}
      <div style={{ fontSize: 6, color: detecting ? "rgba(245,158,11,0.9)" : "rgba(0,255,200,0.45)", fontFamily: "monospace", letterSpacing: 1 }}>
        {detecting ? "SCAN" : "HFT"}
      </div>
      {/* LEDs */}
      <div style={{ display: "flex", gap: 3 }}>
        {[0, 1, 2].map(i => (
          <div key={i} style={{
            width: 5, height: 5, borderRadius: "50%",
            background: detecting ? "#f59e0b" : (i === 0 ? "#00ffb4" : i === 1 ? "#00c8ff" : "#ff9900"),
            boxShadow: detecting
              ? "0 0 5px #f59e0b"
              : `0 0 4px ${i === 0 ? "#00ffb4" : i === 1 ? "#00c8ff" : "#ff9900"}`,
            animation: `hft-led-blink ${0.6 + i * 0.2}s ease-in-out infinite`,
            animationDelay: `${i * 0.18 + idx * 0.07}s`,
          }} />
        ))}
      </div>
      {/* Rack lines */}
      {[0, 1, 2, 3, 4].map(i => (
        <div key={i} style={{
          width: "78%", height: 2,
          background: detecting ? "rgba(245,158,11,0.2)" : "rgba(0,255,200,0.12)",
          borderRadius: 1,
        }} />
      ))}
      {/* Co-location badge */}
      <div style={{ marginTop: "auto", fontSize: 5, color: "rgba(0,255,200,0.3)", fontFamily: "monospace", letterSpacing: 0.5 }}>
        COLOC
      </div>
    </div>
  );
}

function RetailTraderEl({ x, y }: { x: number; y: number }) {
  return (
    <div style={{
      position: "absolute",
      left: `${x}%`,
      top: `${y}%`,
      width: 26, height: 26,
      transform: "translate(-50%, -50%)",
      background: "rgba(251,191,36,0.08)",
      border: "1px solid rgba(251,191,36,0.35)",
      borderRadius: 4,
      display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center",
      zIndex: 10,
      gap: 1,
    }}>
      <div style={{ fontSize: 11, lineHeight: 1 }}>👤</div>
      <div style={{ fontSize: 6, color: "rgba(251,191,36,0.5)", fontFamily: "monospace" }}>RET</div>
    </div>
  );
}

function ExchangeHub({ price, priceDir }: { price: number; priceDir: "up" | "down" | "flat" }) {
  const ringColor = priceDir === "up" ? "rgba(52,211,153,0.55)" : priceDir === "down" ? "rgba(248,113,113,0.55)" : "rgba(99,102,241,0.55)";
  return (
    <div className="exchange-hub" style={{
      position: "absolute",
      left: "50%", top: "50%",
      transform: "translate(-50%, -50%)",
      width: 110, height: 110,
      borderRadius: "50%",
      background: "radial-gradient(circle, hsl(245,55%,14%) 0%, hsl(245,55%,8%) 55%, transparent 100%)",
      border: `2px solid ${ringColor}`,
      display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center",
      zIndex: 20,
      boxShadow: `0 0 0 0 ${ringColor}, 0 0 30px 6px rgba(99,102,241,0.2)`,
      transition: "border-color 0.3s",
    }}>
      <div style={{ fontSize: 8, color: "rgba(99,102,241,0.6)", fontFamily: "monospace", letterSpacing: 2.5, marginBottom: 3 }}>
        EXCHANGE
      </div>
      <div style={{
        fontSize: 15, fontWeight: 800, fontFamily: "monospace",
        color: priceDir === "up" ? "#34d399" : priceDir === "down" ? "#f87171" : "#a5b4fc",
        transition: "color 0.3s",
      }}>
        ${price.toFixed(2)}
      </div>
      <div style={{ fontSize: 7, color: "rgba(99,102,241,0.45)", fontFamily: "monospace", letterSpacing: 1.5, marginTop: 3 }}>
        MATCHING
      </div>
    </div>
  );
}

function OrderParticleEl({ particle: p }: { particle: OrderParticle }) {
  const { x, y } = getPos(p);
  const fade = p.progress > 0.85 ? (1 - p.progress) / 0.15 : 1;

  const isHFT     = p.type === "hft";
  const isBuy     = p.side === "buy";
  const isFR      = p.isFrontRunner;

  const size  = isFR ? 6 : isHFT ? 5 : 5;
  const color = isFR
    ? (isBuy ? "#f59e0b" : "#f472b6")
    : isHFT
      ? (isBuy ? "#00ffb4" : "#ff4466")
      : (isBuy ? "#fbbf24" : "#fb923c");

  const glow  = isFR
    ? `0 0 8px 3px ${color}aa`
    : isHFT
      ? `0 0 6px 2px ${color}88`
      : `0 0 3px 1px ${color}66`;

  return (
    <div style={{
      position: "absolute",
      left: x - size / 2,
      top:  y - size / 2,
      width: size, height: size,
      borderRadius: isHFT ? 2 : "50%",
      background: color,
      boxShadow: glow,
      opacity: fade,
      pointerEvents: "none",
      zIndex: isFR ? 17 : isHFT ? 16 : 15,
    }} />
  );
}

function StatRow({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
      <span style={{ fontSize: 10, color: "rgba(255,255,255,0.3)" }}>{label}</span>
      <span style={{ fontSize: 10, fontFamily: "monospace", fontWeight: 600, color }}>{value}</span>
    </div>
  );
}

function LegendItem({ color, shape, label }: { color: string; shape: "rect" | "square" | "dot" | "line"; label: string }) {
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
      {shape === "rect"   && <span style={{ display: "inline-block", width: 8, height: 16, background: `${color}22`, border: `1px solid ${color}`, borderRadius: 1 }} />}
      {shape === "square" && <span style={{ display: "inline-block", width: 10, height: 10, background: `${color}22`, border: `1px solid ${color}`, borderRadius: 2 }} />}
      {shape === "dot"    && <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: "50%", background: color }} />}
      {shape === "line"   && <span style={{ display: "inline-block", width: 14, height: 1, borderTop: `1.5px dashed ${color}` }} />}
      {label}
    </span>
  );
}
