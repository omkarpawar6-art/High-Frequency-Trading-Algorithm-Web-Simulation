import { useEffect, useRef, useState, useCallback } from "react";

// ─── Types ─────────────────────────────────────────────────────────────────

interface OrderBookEntry { price: number; size: number; total: number; isHft?: boolean; }
interface OrderParticle {
  id: number;
  type: "hft-quote" | "retail";
  side: "buy" | "sell";
  startX: number; startY: number;
  endX: number;   endY: number;
  price: number;  size: number;
  speed: number;  progress: number;
}
interface FillRecord {
  id: number; time: string;
  side: "buy" | "sell";
  size: number;
  hitPrice: number;      // price retail order arrived at
  execPrice: number;     // price HFT filled at (hft bid/ask)
  spreadPnL: number;     // HFT profit from spread
  execUsec: number;      // simulated exec latency µs
  adverseMove: number;   // adverse selection cost
}
interface FloatingLabel { id: number; x: number; y: number; value: number; born: number; }
interface QuoteFlash   { id: number; side: "bid" | "ask"; born: number; }

// ─── Constants ──────────────────────────────────────────────────────────────

const TICKER        = "RPLX";
const INIT_PRICE    = 142.50;
const HALF_SPREAD   = 0.01;        // HFT quotes 1¢ away from mid → $0.02 total spread
const QUOTE_LATENCY = 0.125;       // µs – co-located quote update
const EXEC_LATENCY  = 1.0;         // µs – order execution
const RTT_LATENCY   = 2.25;        // µs – round-trip
const MAX_INV       = 6000;        // max position before forced unwind
const EQUITY_POINTS = 80;

const HFT_SERVERS = [
  { id: 0, x: 9,  y: 15, side: "left"  as const },
  { id: 1, x: 9,  y: 44, side: "left"  as const },
  { id: 2, x: 9,  y: 72, side: "left"  as const },
  { id: 3, x: 88, y: 24, side: "right" as const },
  { id: 4, x: 88, y: 55, side: "right" as const },
];

const RETAIL_TRADERS = [
  { id: 0, x: 3,  y: 30, side: "left"  as const },
  { id: 1, x: 3,  y: 58, side: "left"  as const },
  { id: 2, x: 93, y: 38, side: "right" as const },
  { id: 3, x: 93, y: 65, side: "right" as const },
];

let _id = 0;
const nid = () => _id++;

function ease(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}
function getPos(p: OrderParticle) {
  const e = ease(Math.min(p.progress, 1));
  return { x: p.startX + (p.endX - p.startX) * e, y: p.startY + (p.endY - p.startY) * e };
}
function fmt(n: number, d = 2) { return n.toFixed(d); }
function fmtTime() {
  return new Date().toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
function buildBook(mid: number, position: number): { bids: OrderBookEntry[]; asks: OrderBookEntry[] } {
  const bids: OrderBookEntry[] = [], asks: OrderBookEntry[] = [];
  const skew = Math.max(-0.005, Math.min(0.005, -position / MAX_INV * 0.008));
  const hftBid = +(mid - HALF_SPREAD + skew).toFixed(3);
  const hftAsk = +(mid + HALF_SPREAD + skew).toFixed(3);
  let bt = 0, at = 0;
  for (let i = 0; i < 5; i++) {
    const bp = +(hftBid - i * 0.05 - Math.random() * 0.02).toFixed(2);
    const bs = i === 0 ? Math.floor(2000 + Math.random() * 3000) : Math.floor(100 + Math.random() * 900);
    bt += bs;
    bids.push({ price: bp, size: bs, total: bt, isHft: i === 0 });
    const ap = +(hftAsk + i * 0.05 + Math.random() * 0.02).toFixed(2);
    const as_ = i === 0 ? Math.floor(2000 + Math.random() * 3000) : Math.floor(100 + Math.random() * 900);
    at += as_;
    asks.push({ price: ap, size: as_, total: at, isHft: i === 0 });
  }
  return { bids, asks };
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function StockMarket() {
  const [price, setPrice]         = useState(INIT_PRICE);
  const [priceDir, setPriceDir]   = useState<"up"|"down"|"flat">("flat");
  const [hiLo, setHiLo]           = useState({ hi: INIT_PRICE, lo: INIT_PRICE });
  const [book, setBook]           = useState(() => buildBook(INIT_PRICE, 0));
  const [particles, setParticles] = useState<OrderParticle[]>([]);
  const [fills, setFills]         = useState<FillRecord[]>([]);
  const [floats, setFloats]       = useState<FloatingLabel[]>([]);
  const [qFlashes, setQFlashes]   = useState<QuoteFlash[]>([]);

  // PnL & stats
  const [pnl, setPnl]             = useState({ gross: 0, inventory: 0 });
  const [position, setPosition]   = useState(0);
  const [avgCost, setAvgCost]     = useState(INIT_PRICE);
  const [totSlip, setTotSlip]     = useState(0);
  const [fillCount, setFillCount] = useState(0);
  const [fillsPerSec, setFps]     = useState(0);
  const [equity, setEquity]       = useState<number[]>([0]);
  const [session, setSession]     = useState("00:00:00");

  // Refs for animation loop
  const containerRef  = useRef<HTMLDivElement>(null);
  const rafRef        = useRef(0);
  const lastTRef      = useRef(0);
  const priceRef      = useRef(INIT_PRICE);
  const hiRef         = useRef(INIT_PRICE);
  const loRef         = useRef(INIT_PRICE);
  const posRef        = useRef(0);
  const avgCostRef    = useRef(INIT_PRICE);
  const grossRef      = useRef(0);
  const slipRef       = useRef(0);
  const fillTimesRef  = useRef<number[]>([]);
  const sessionStart  = useRef(Date.now());

  // Session timer
  useEffect(() => {
    const t = setInterval(() => {
      const s = Math.floor((Date.now() - sessionStart.current) / 1000);
      const h = String(Math.floor(s / 3600)).padStart(2, "0");
      const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
      const sec = String(s % 60).padStart(2, "0");
      setSession(`${h}:${m}:${sec}`);
    }, 1000);
    return () => clearInterval(t);
  }, []);

  const getCenter = useCallback(() => {
    const r = containerRef.current?.getBoundingClientRect();
    return r ? { cx: r.width / 2, cy: r.height / 2, w: r.width, h: r.height }
             : { cx: 400, cy: 280, w: 800, h: 560 };
  }, []);

  // ── Spawn HFT quote-update particles (constant stream) ──────────────────
  const spawnQuote = useCallback(() => {
    const { cx, cy, w, h } = getCenter();
    const srv = HFT_SERVERS[Math.floor(Math.random() * HFT_SERVERS.length)];
    const sx = (srv.x / 100) * w + (srv.side === "left" ? 28 : -28);
    const sy = (srv.y / 100) * h + 16;
    const p: OrderParticle = {
      id: nid(), type: "hft-quote",
      side: Math.random() > 0.5 ? "buy" : "sell",
      startX: sx, startY: sy,
      endX: cx + (Math.random() - 0.5) * 12,
      endY: cy + (Math.random() - 0.5) * 12,
      price: 0, size: 0,
      speed: 5.0 + Math.random() * 2.5,
      progress: 0,
    };
    setParticles(prev => [...prev.slice(-120), p]);
  }, [getCenter]);

  // ── Spawn retail order ───────────────────────────────────────────────────
  const spawnRetail = useCallback((side: "buy" | "sell") => {
    const { cx, cy, w, h } = getCenter();
    const trader = RETAIL_TRADERS[Math.floor(Math.random() * RETAIL_TRADERS.length)];
    const sx = (trader.x / 100) * w + (trader.side === "left" ? 24 : -24);
    const sy = (trader.y / 100) * h + 10;
    const size = Math.floor(100 + Math.random() * 900);
    // BUY order flies to HFT ASK zone (above center), SELL flies to HFT BID zone (below center)
    const endY = side === "buy"
      ? cy - 72 + (Math.random() - 0.5) * 14
      : cy + 72 + (Math.random() - 0.5) * 14;
    const endX = cx + (Math.random() - 0.5) * 30;

    const p: OrderParticle = {
      id: nid(), type: "retail", side,
      startX: sx, startY: sy, endX, endY,
      price: priceRef.current,
      size,
      speed: 0.9 + Math.random() * 0.6,
      progress: 0,
    };
    setParticles(prev => [...prev.slice(-120), p]);
  }, [getCenter]);

  // ── Spawning timers ──────────────────────────────────────────────────────
  useEffect(() => {
    let qT: ReturnType<typeof setTimeout>;
    let rT: ReturnType<typeof setTimeout>;

    const loopQ = () => {
      spawnQuote();
      qT = setTimeout(loopQ, 90 + Math.random() * 100);
    };
    const loopR = () => {
      spawnRetail(Math.random() > 0.5 ? "buy" : "sell");
      rT = setTimeout(loopR, 800 + Math.random() * 1400);
    };
    qT = setTimeout(loopQ, 100);
    rT = setTimeout(loopR, 500);
    return () => { clearTimeout(qT); clearTimeout(rT); };
  }, [spawnQuote, spawnRetail]);

  // ── Execute fill when retail particle reaches quote zone ─────────────────
  const executeFill = useCallback((p: OrderParticle, cx: number, cy: number) => {
    const mid    = priceRef.current;
    const skew   = Math.max(-0.005, Math.min(0.005, -posRef.current / MAX_INV * 0.008));
    const hftBid = +(mid - HALF_SPREAD + skew).toFixed(3);
    const hftAsk = +(mid + HALF_SPREAD + skew).toFixed(3);

    const execPrice = p.side === "buy" ? hftAsk : hftBid;
    const spreadPnL = +(HALF_SPREAD * p.size).toFixed(2);

    // Adverse selection: if a large order moves price against HFT
    const isBig = p.size > 600;
    const adverseMove = isBig ? +(Math.random() * 0.004 * p.size).toFixed(2) : 0;

    // Update mid price slightly
    const impact = (p.side === "buy" ? 1 : -1) * (0.003 + (isBig ? 0.006 : 0));
    const noise  = (Math.random() - 0.5) * 0.003;
    const newMid = Math.max(80, +(mid + impact + noise).toFixed(2));
    priceRef.current = newMid;
    setPriceDir(newMid > mid ? "up" : newMid < mid ? "down" : "flat");
    setPrice(newMid);
    if (newMid > hiRef.current) { hiRef.current = newMid; setHiLo(h => ({ ...h, hi: newMid })); }
    if (newMid < loRef.current) { loRef.current = newMid; setHiLo(h => ({ ...h, lo: newMid })); }

    // Update inventory
    const prevPos  = posRef.current;
    const prevCost = avgCostRef.current;
    let newPos: number, newCost: number;
    if (p.side === "buy") {
      // HFT sells to retail buyer → position decreases
      newPos = prevPos - p.size;
      newCost = prevPos !== 0
        ? prevPos >= 0
          ? (Math.abs(prevPos) > p.size ? prevCost : execPrice)
          : +(((prevCost * Math.abs(prevPos)) + execPrice * p.size) / (Math.abs(prevPos) + p.size)).toFixed(3)
        : execPrice;
    } else {
      // HFT buys from retail seller → position increases
      newPos = prevPos + p.size;
      newCost = prevPos >= 0
        ? +(((prevCost * prevPos) + execPrice * p.size) / (prevPos + p.size)).toFixed(3)
        : (Math.abs(prevPos) > p.size ? prevCost : execPrice);
    }
    posRef.current  = Math.max(-MAX_INV * 1.2, Math.min(MAX_INV * 1.2, newPos));
    avgCostRef.current = newCost;
    setPosition(posRef.current);
    setAvgCost(avgCostRef.current);

    // Forced unwind if over limit
    if (Math.abs(posRef.current) > MAX_INV) {
      const unwindSlip = +(Math.abs(posRef.current - (posRef.current > 0 ? MAX_INV : -MAX_INV)) * HALF_SPREAD * 1.5).toFixed(2);
      slipRef.current += unwindSlip;
      setTotSlip(+(slipRef.current).toFixed(2));
      posRef.current = posRef.current > 0 ? MAX_INV : -MAX_INV;
    }

    // Gross spread PnL
    grossRef.current = +(grossRef.current + spreadPnL - adverseMove).toFixed(2);
    slipRef.current  = +(slipRef.current + adverseMove).toFixed(2);
    setTotSlip(+(slipRef.current).toFixed(2));

    // Inventory PnL
    const invPnL = +(posRef.current * (newMid - avgCostRef.current)).toFixed(2);
    setPnl({ gross: grossRef.current, inventory: invPnL });

    // Equity curve
    setEquity(prev => {
      const next = [...prev, +(grossRef.current + invPnL).toFixed(2)];
      return next.slice(-EQUITY_POINTS);
    });

    // Update book
    setBook(buildBook(newMid, posRef.current));

    // Quote flash
    setQFlashes(prev => [...prev.slice(-6), { id: nid(), side: p.side === "buy" ? "ask" : "bid", born: Date.now() }]);

    // Floating P&L label
    setFloats(prev => [...prev.slice(-12), {
      id: nid(),
      x: p.endX,
      y: p.endY,
      value: spreadPnL - adverseMove,
      born: Date.now(),
    }]);

    // Exec time (add tiny jitter for realism)
    const jitter = +(Math.random() * 0.05).toFixed(3);
    const execUsec = +(EXEC_LATENCY + jitter).toFixed(3);

    // Fill log
    const now = fmtTime();
    const fill: FillRecord = {
      id: nid(), time: now, side: p.side,
      size: p.size, hitPrice: p.price, execPrice,
      spreadPnL: +(spreadPnL - adverseMove).toFixed(2),
      execUsec, adverseMove,
    };
    setFills(prev => [fill, ...prev.slice(0, 17)]);
    setFillCount(c => c + 1);

    // Fills per second calculation
    const now2 = Date.now();
    fillTimesRef.current = [...fillTimesRef.current.filter(t => now2 - t < 3000), now2];
    setFps(+(fillTimesRef.current.length / 3).toFixed(1));
  }, []);

  // ── Animation loop ───────────────────────────────────────────────────────
  useEffect(() => {
    const tick = (t: number) => {
      const dt = Math.min(t - lastTRef.current, 50);
      lastTRef.current = t;
      const r = containerRef.current?.getBoundingClientRect();
      const cx = r ? r.width / 2 : 400;
      const cy = r ? r.height / 2 : 280;

      setParticles(prev => {
        const next: OrderParticle[] = [];
        for (const p of prev) {
          const step = p.speed * (dt / 16) / 100;
          const np   = p.progress + step;
          if (np >= 1) {
            if (p.type === "retail") executeFill(p, cx, cy);
          } else {
            next.push({ ...p, progress: np });
          }
        }
        return next;
      });

      const now = Date.now();
      setFloats(prev => prev.filter(f => now - f.born < 1200));
      setQFlashes(prev => prev.filter(f => now - f.born < 500));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [executeFill]);

  // ── Derived ──────────────────────────────────────────────────────────────
  const netPnL   = +(pnl.gross + pnl.inventory).toFixed(2);
  const netColor = netPnL >= 0 ? "#4ade80" : "#f87171";
  const priceUp  = price >= INIT_PRICE;
  const hftBid   = +(price - HALF_SPREAD).toFixed(2);
  const hftAsk   = +(price + HALF_SPREAD).toFixed(2);
  const invPct   = Math.max(-1, Math.min(1, posRef.current / MAX_INV));
  const maxBid   = book.bids[book.bids.length - 1]?.total || 1;
  const maxAsk   = book.asks[book.asks.length - 1]?.total || 1;

  // Equity sparkline
  const eqMin  = Math.min(...equity, 0) - 1;
  const eqMax  = Math.max(...equity, 1) + 1;
  const eqH    = 46;
  const eqW    = 220;
  const eqPts  = equity.map((v, i) => {
    const x = (i / Math.max(equity.length - 1, 1)) * eqW;
    const y = eqH - ((v - eqMin) / (eqMax - eqMin)) * eqH;
    return `${x},${y}`;
  }).join(" ");

  return (
    <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column", overflow: "hidden", background: "hsl(220,22%,5%)", fontFamily: "'JetBrains Mono', 'Fira Code', monospace" }}>

      {/* ── TOP BAR ──────────────────────────────────────────────────────── */}
      <header style={{
        flexShrink: 0, display: "flex", alignItems: "center", gap: 16,
        padding: "6px 18px", borderBottom: "1px solid rgba(99,102,241,0.22)",
        background: "hsl(220,22%,6%)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{
            width: 30, height: 30, borderRadius: 5,
            background: "linear-gradient(135deg,#4f46e5,#7c3aed)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 10, fontWeight: 800, color: "#fff", letterSpacing: 0.5,
          }}>MM</div>
          <span style={{ fontSize: 10, fontWeight: 700, color: "#818cf8", letterSpacing: 3, textTransform: "uppercase" }}>HFT Market Maker</span>
        </div>

        <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginLeft: 10 }}>
          <span style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", letterSpacing: 2 }}>{TICKER}</span>
          <span style={{ fontSize: 28, fontWeight: 800, letterSpacing: -1, color: priceDir === "up" ? "#34d399" : priceDir === "down" ? "#f87171" : "#e2e8f0" }}>
            ${fmt(price)}
          </span>
          <span style={{ fontSize: 12, color: priceUp ? "#34d399" : "#f87171" }}>
            {priceUp ? "+" : ""}{fmt(price - INIT_PRICE)} ({priceUp ? "+" : ""}{fmt((price - INIT_PRICE) / INIT_PRICE * 100)}%)
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 5, marginLeft: 10 }}>
          <span style={{ fontSize: 9, color: "rgba(255,255,255,0.3)" }}>NET P&amp;L</span>
          <span style={{ fontSize: 20, fontWeight: 800, color: netColor, letterSpacing: -0.5 }}>
            {netPnL >= 0 ? "+" : ""}${fmt(Math.abs(netPnL))}
          </span>
        </div>

        <div style={{ marginLeft: "auto", display: "flex", gap: 22, fontSize: 10, color: "rgba(255,255,255,0.35)" }}>
          <span>Session <b style={{ color: "#a5b4fc" }}>{session}</b></span>
          <span>Fills <b style={{ color: "#22d3ee" }}>{fillCount}</b></span>
          <span>Fills/s <b style={{ color: "#22d3ee" }}>{fillsPerSec}</b></span>
          <span>Quote <b style={{ color: "#00ffb4" }}>{QUOTE_LATENCY} µs</b></span>
          <span>Exec <b style={{ color: "#00ffb4" }}>{EXEC_LATENCY} µs</b></span>
          <span>Position <b style={{ color: posRef.current >= 0 ? "#34d399" : "#f87171" }}>{posRef.current > 0 ? "+" : ""}{posRef.current}</b></span>
        </div>
      </header>

      {/* ── BODY ─────────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", overflow: "hidden", minHeight: 0 }}>

        {/* ── ORDER BOOK ─────────────────────────────────────────────────── */}
        <aside style={{
          flexShrink: 0, width: 188,
          borderRight: "1px solid rgba(99,102,241,0.15)",
          background: "hsl(220,22%,6%)",
          display: "flex", flexDirection: "column", overflow: "hidden",
        }}>
          <SectionHeader label="Level 2 · Order Book" />

          {/* Imbalance bar */}
          <div style={{ padding: "3px 8px 2px" }}>
            <div style={{ height: 3, borderRadius: 2, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
              <div style={{
                height: "100%",
                width: `${(book.bids[book.bids.length-1]?.total ?? 0) / ((book.bids[book.bids.length-1]?.total ?? 0) + (book.asks[book.asks.length-1]?.total ?? 0)) * 100}%`,
                background: "linear-gradient(90deg,#34d399,#22d3ee)", borderRadius: 2, transition: "width 0.5s",
              }}/>
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", padding: "2px 8px", fontSize: 8, color: "rgba(255,255,255,0.22)", fontWeight: 700, letterSpacing: 1 }}>
            <span>PRICE</span><span>SIZE</span><span>TOTAL</span>
          </div>

          {/* Asks reversed */}
          <div style={{ display: "flex", flexDirection: "column-reverse", flex: 1, overflow: "hidden" }}>
            {book.asks.map((a, i) => {
              const d = (a.total / maxAsk) * 100;
              return (
                <div key={`a${i}`} style={{ position: "relative", display: "flex", justifyContent: "space-between", padding: "2px 8px", fontSize: 10, overflow: "hidden" }}>
                  <div style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: `${d}%`, background: a.isHft ? "rgba(248,113,113,0.16)" : "rgba(239,68,68,0.07)" }}/>
                  {a.isHft && <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 2, background: "#f87171", boxShadow: "0 0 4px #f87171" }}/>}
                  <span style={{ color: a.isHft ? "#fca5a5" : "#f87171", zIndex: 1, position: "relative", fontWeight: a.isHft ? 700 : 400 }}>{fmt(a.price)}</span>
                  <span style={{ color: "rgba(255,255,255,0.5)", zIndex: 1, position: "relative" }}>{a.size}</span>
                  <span style={{ color: "rgba(255,255,255,0.22)", zIndex: 1, position: "relative" }}>{a.total}</span>
                </div>
              );
            })}
          </div>

          {/* Spread */}
          <div style={{
            display: "flex", justifyContent: "space-between", alignItems: "center",
            padding: "4px 8px", borderTop: "1px solid rgba(99,102,241,0.2)", borderBottom: "1px solid rgba(99,102,241,0.2)",
            background: "rgba(99,102,241,0.07)",
          }}>
            <span style={{ fontSize: 8, color: "rgba(129,140,248,0.6)", letterSpacing: 1 }}>SPREAD</span>
            <span style={{ fontSize: 10, fontWeight: 700, color: "#a5b4fc" }}>${fmt(Math.max(0, (book.asks[0]?.price ?? 0) - (book.bids[0]?.price ?? 0)))}</span>
          </div>

          {/* Bids */}
          <div style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
            {book.bids.map((b, i) => {
              const d = (b.total / maxBid) * 100;
              return (
                <div key={`b${i}`} style={{ position: "relative", display: "flex", justifyContent: "space-between", padding: "2px 8px", fontSize: 10, overflow: "hidden" }}>
                  <div style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: `${d}%`, background: b.isHft ? "rgba(52,211,153,0.16)" : "rgba(34,197,94,0.07)" }}/>
                  {b.isHft && <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 2, background: "#4ade80", boxShadow: "0 0 4px #4ade80" }}/>}
                  <span style={{ color: b.isHft ? "#86efac" : "#4ade80", zIndex: 1, position: "relative", fontWeight: b.isHft ? 700 : 400 }}>{fmt(b.price)}</span>
                  <span style={{ color: "rgba(255,255,255,0.5)", zIndex: 1, position: "relative" }}>{b.size}</span>
                  <span style={{ color: "rgba(255,255,255,0.22)", zIndex: 1, position: "relative" }}>{b.total}</span>
                </div>
              );
            })}
          </div>
        </aside>

        {/* ── ARENA ──────────────────────────────────────────────────────── */}
        <main ref={containerRef} style={{
          flex: 1, position: "relative", overflow: "hidden",
          backgroundImage: "linear-gradient(rgba(99,102,241,0.03) 1px,transparent 1px),linear-gradient(90deg,rgba(99,102,241,0.03) 1px,transparent 1px)",
          backgroundSize: "30px 30px",
        }}>
          {/* ASK ZONE – where retail BUY orders hit */}
          <QuoteZone type="ask" hftAsk={hftAsk} flashes={qFlashes} />
          {/* BID ZONE – where retail SELL orders hit */}
          <QuoteZone type="bid" hftBid={hftBid} flashes={qFlashes} />

          {/* HFT Servers */}
          {HFT_SERVERS.map(s => <HFTServerEl key={s.id} x={s.x} y={s.y} />)}

          {/* Retail Traders */}
          {RETAIL_TRADERS.map(t => <RetailTraderEl key={t.id} x={t.x} y={t.y} />)}

          {/* Exchange Hub */}
          <ExchangeHub price={price} priceDir={priceDir} bid={hftBid} ask={hftAsk} />

          {/* Particles */}
          {particles.map(p => <ParticleEl key={p.id} p={p} />)}

          {/* Floating P&L labels */}
          {floats.map(f => {
            const age = (Date.now() - f.born) / 1200;
            const opacity = Math.max(0, 1 - age);
            const ty = -age * 40;
            return (
              <div key={f.id} style={{
                position: "absolute", left: f.x, top: f.y,
                transform: `translate(-50%, calc(-50% + ${ty}px))`,
                fontSize: 11, fontWeight: 800,
                color: f.value >= 0 ? "#4ade80" : "#f87171",
                textShadow: f.value >= 0 ? "0 0 8px rgba(74,222,128,0.8)" : "0 0 8px rgba(248,113,113,0.8)",
                opacity, pointerEvents: "none", zIndex: 25, whiteSpace: "nowrap",
              }}>
                {f.value >= 0 ? "+" : ""}${fmt(f.value)}
              </div>
            );
          })}

          {/* Legend */}
          <div style={{
            position: "absolute", bottom: 6, left: "50%", transform: "translateX(-50%)",
            display: "flex", gap: 16, fontSize: 9, color: "rgba(255,255,255,0.28)",
            background: "rgba(0,0,0,0.35)", padding: "3px 12px", borderRadius: 20, whiteSpace: "nowrap",
          }}>
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ width: 3, height: 3, borderRadius: "50%", background: "#22d3ee", display: "inline-block" }}/>
              Quote update (0.125 µs)
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#fbbf24", display: "inline-block" }}/>
              Retail order (1 µs exec)
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ width: 14, height: 2, background: "rgba(248,113,113,0.7)", display: "inline-block" }}/>
              HFT Ask
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ width: 14, height: 2, background: "rgba(74,222,128,0.7)", display: "inline-block" }}/>
              HFT Bid
            </span>
          </div>
        </main>

        {/* ── STATS DASHBOARD ────────────────────────────────────────────── */}
        <aside style={{
          flexShrink: 0, width: 290,
          borderLeft: "1px solid rgba(99,102,241,0.15)",
          background: "hsl(220,22%,6%)",
          display: "flex", flexDirection: "column", overflow: "hidden",
        }}>

          {/* ·· Latency ·· */}
          <SectionHeader label="⚡ Latency Metrics" />
          <div style={{ padding: "8px 12px", borderBottom: "1px solid rgba(99,102,241,0.1)" }}>
            <LatencyRow label="Quote update (co-located)" value={`${QUOTE_LATENCY} µs`} bar={QUOTE_LATENCY / RTT_LATENCY} color="#00ffb4" />
            <LatencyRow label="Order execution"           value={`${EXEC_LATENCY} µs`} bar={EXEC_LATENCY / RTT_LATENCY}  color="#22d3ee" />
            <LatencyRow label="Round-trip (RTT)"          value={`${RTT_LATENCY} µs`}  bar={1}                           color="#818cf8" />
            <LatencyRow label="Network jitter (±)"        value="0.005 µs"              bar={0.005 / RTT_LATENCY}         color="#fbbf24" />
          </div>

          {/* ·· P&L ·· */}
          <SectionHeader label="💰 P&amp;L Breakdown" />
          <div style={{ padding: "8px 12px", borderBottom: "1px solid rgba(99,102,241,0.1)" }}>
            <PnLRow label="Gross Spread P&L"   value={pnl.gross}                   />
            <PnLRow label="Inventory P&L"       value={pnl.inventory}               />
            <PnLRow label="Adverse Selection"   value={-totSlip}   isNegative       />
            <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", marginTop: 6, paddingTop: 6 }}>
              <PnLRow label="Net P&L"           value={netPnL}  large               />
            </div>
            {/* Equity sparkline */}
            <div style={{ marginTop: 8, background: "rgba(0,0,0,0.25)", borderRadius: 4, padding: "4px 2px", overflow: "hidden" }}>
              <div style={{ fontSize: 8, color: "rgba(255,255,255,0.2)", marginLeft: 4, marginBottom: 2 }}>NET P&L CURVE</div>
              <svg width={eqW} height={eqH} style={{ display: "block" }}>
                <polyline
                  fill="none"
                  stroke={netPnL >= 0 ? "#4ade80" : "#f87171"}
                  strokeWidth={1.5}
                  points={eqPts}
                />
                {/* Zero line */}
                <line
                  x1={0} y1={eqH - ((0 - eqMin) / (eqMax - eqMin)) * eqH}
                  x2={eqW} y2={eqH - ((0 - eqMin) / (eqMax - eqMin)) * eqH}
                  stroke="rgba(255,255,255,0.12)" strokeDasharray="3 3" strokeWidth={1}
                />
              </svg>
            </div>
          </div>

          {/* ·· Execution Stats ·· */}
          <SectionHeader label="📊 Execution Stats" />
          <div style={{ padding: "8px 12px", borderBottom: "1px solid rgba(99,102,241,0.1)" }}>
            <StatRow2 label="Orders Filled"    value={fillCount.toString()}                        />
            <StatRow2 label="Fills / second"   value={`${fillsPerSec}`}                            />
            <StatRow2 label="Avg Fill Size"    value={fillCount > 0 ? `${Math.round(fills.reduce((s,f) => s + f.size, 0) / Math.max(fills.length,1))} shares` : "—"} />
            <StatRow2 label="Avg Spread Cap."  value={fillCount > 0 ? `$${fmt(grossRef.current / Math.max(fillCount,1))}` : "—"} />
            <StatRow2 label="Slippage (total)" value={`-$${fmt(totSlip)}`} bad />
            <StatRow2 label="Last Exec Time"   value={fills[0] ? `${fills[0].execUsec} µs` : "—"} />
          </div>

          {/* ·· Inventory & Quotes ·· */}
          <SectionHeader label="📦 Inventory &amp; Quotes" />
          <div style={{ padding: "8px 12px", borderBottom: "1px solid rgba(99,102,241,0.1)" }}>
            <StatRow2 label="Position"   value={`${position > 0 ? "+" : ""}${position} shares`} bad={Math.abs(position) > MAX_INV * 0.8} />
            <StatRow2 label="Avg Cost"   value={`$${fmt(avgCost)}`} />
            <StatRow2 label="HFT Bid"    value={`$${fmt(hftBid)}`} green />
            <StatRow2 label="HFT Ask"    value={`$${fmt(hftAsk)}`} bad />
            <StatRow2 label="Half Spread" value={`$${fmt(HALF_SPREAD, 3)}`} />
            {/* Inventory bar */}
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 8, color: "rgba(255,255,255,0.25)", marginBottom: 4, display: "flex", justifyContent: "space-between" }}>
                <span>SHORT {-MAX_INV}</span><span>POSITION</span><span>LONG {MAX_INV}</span>
              </div>
              <div style={{ height: 8, borderRadius: 4, background: "rgba(255,255,255,0.06)", position: "relative", overflow: "hidden" }}>
                {/* Center mark */}
                <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: 1, background: "rgba(255,255,255,0.2)" }}/>
                <div style={{
                  position: "absolute",
                  top: 0, bottom: 0,
                  left: invPct >= 0 ? "50%" : `${(0.5 + invPct / 2) * 100}%`,
                  width: `${Math.abs(invPct) * 50}%`,
                  background: invPct >= 0
                    ? "linear-gradient(90deg,#34d399,#22d3ee)"
                    : "linear-gradient(90deg,#f87171,#f472b6)",
                  transition: "all 0.3s",
                }}/>
              </div>
              <div style={{ fontSize: 9, textAlign: "center", marginTop: 3, color: invPct >= 0 ? "#34d399" : "#f87171" }}>
                {Math.abs(Math.round(invPct * 100))}% {invPct >= 0 ? "LONG" : "SHORT"}
                {Math.abs(invPct) > 0.8 && <span style={{ color: "#f59e0b" }}> ⚠ RISK</span>}
              </div>
            </div>
          </div>

          {/* ·· Fill Log ·· */}
          <SectionHeader label="🔄 HFT Fill Log" />
          <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            {fills.slice(0, 12).map(f => (
              <div key={f.id} style={{
                display: "flex", alignItems: "center", gap: 4,
                padding: "2px 8px", fontSize: 9,
                borderBottom: "1px solid rgba(255,255,255,0.03)",
              }}>
                <span style={{ color: "rgba(255,255,255,0.22)", flexShrink: 0 }}>{f.time}</span>
                <span style={{
                  flexShrink: 0, padding: "0 3px", borderRadius: 2, fontSize: 8, fontWeight: 700,
                  background: f.side === "buy" ? "rgba(74,222,128,0.12)" : "rgba(248,113,113,0.12)",
                  color: f.side === "buy" ? "#4ade80" : "#f87171",
                  border: `1px solid ${f.side === "buy" ? "rgba(74,222,128,0.3)" : "rgba(248,113,113,0.3)"}`,
                }}>{f.side === "buy" ? "BUY" : "SELL"}</span>
                <span style={{ color: "rgba(255,255,255,0.5)", flexShrink: 0 }}>{f.size}</span>
                <span style={{ color: "rgba(255,255,255,0.3)", flexShrink: 0 }}>@${fmt(f.execPrice)}</span>
                <span style={{
                  marginLeft: "auto", flexShrink: 0, fontWeight: 700,
                  color: f.spreadPnL >= 0 ? "#4ade80" : "#f87171",
                }}>{f.spreadPnL >= 0 ? "+" : ""}${fmt(f.spreadPnL)}</span>
                <span style={{ color: "rgba(99,102,241,0.6)", flexShrink: 0 }}>{f.execUsec}µs</span>
              </div>
            ))}
          </div>

        </aside>
      </div>
    </div>
  );
}

// ─── Sub-components ─────────────────────────────────────────────────────────

function SectionHeader({ label }: { label: string }) {
  return (
    <div style={{
      padding: "5px 12px", borderBottom: "1px solid rgba(99,102,241,0.15)",
      fontSize: 9, fontWeight: 700, color: "rgba(255,255,255,0.35)",
      letterSpacing: 1.5, textTransform: "uppercase", background: "rgba(99,102,241,0.04)",
      flexShrink: 0,
    }} dangerouslySetInnerHTML={{ __html: label }} />
  );
}

function LatencyRow({ label, value, bar, color }: { label: string; value: string; bar: number; color: string }) {
  return (
    <div style={{ marginBottom: 7 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 2 }}>
        <span style={{ fontSize: 9, color: "rgba(255,255,255,0.35)" }}>{label}</span>
        <span style={{ fontSize: 9, fontWeight: 700, color }}>{value}</span>
      </div>
      <div style={{ height: 3, background: "rgba(255,255,255,0.06)", borderRadius: 2, overflow: "hidden" }}>
        <div style={{ width: `${Math.min(bar * 100, 100)}%`, height: "100%", background: color, borderRadius: 2, opacity: 0.8 }}/>
      </div>
    </div>
  );
}

function PnLRow({ label, value, isNegative, large }: { label: string; value: number; isNegative?: boolean; large?: boolean }) {
  const effective = isNegative ? value : value;
  const color = effective >= 0 ? "#4ade80" : "#f87171";
  return (
    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: large ? 0 : 4 }}>
      <span style={{ fontSize: large ? 11 : 9, color: large ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.35)", fontWeight: large ? 700 : 400 }}>{label}</span>
      <span style={{ fontSize: large ? 13 : 10, fontWeight: 700, color, letterSpacing: -0.3 }}>
        {effective >= 0 ? "+" : ""}{effective < 0 ? "-" : ""}${Math.abs(effective).toFixed(2)}
      </span>
    </div>
  );
}

function StatRow2({ label, value, bad, green }: { label: string; value: string; bad?: boolean; green?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
      <span style={{ fontSize: 9, color: "rgba(255,255,255,0.3)" }}>{label}</span>
      <span style={{ fontSize: 10, fontWeight: 600, color: bad ? "#f87171" : green ? "#4ade80" : "rgba(255,255,255,0.65)" }}>{value}</span>
    </div>
  );
}

function QuoteZone({ type, hftAsk, hftBid, flashes }: { type: "ask"|"bid"; hftAsk?: number; hftBid?: number; flashes: QuoteFlash[] }) {
  const isAsk  = type === "ask";
  const color  = isAsk ? "rgba(248,113,113," : "rgba(74,222,128,";
  const price  = isAsk ? hftAsk : hftBid;
  const flash  = flashes.some(f => f.side === type && Date.now() - f.born < 500);
  const flashA = flash ? 0.7 : 0.25;

  return (
    <div style={{
      position: "absolute",
      left: "22%", right: "22%",
      top: isAsk ? "calc(50% - 80px)" : undefined,
      bottom: isAsk ? undefined : "calc(50% - 80px)",
      height: 2,
      background: `${color}${flashA})`,
      boxShadow: flash ? `0 0 12px 3px ${color}0.6)` : `0 0 5px 1px ${color}0.2)`,
      transition: "background 0.1s, box-shadow 0.1s",
      zIndex: 11,
      display: "flex", alignItems: "center",
    }}>
      <div style={{
        position: "absolute",
        right: isAsk ? undefined : "calc(100% + 6px)",
        left: isAsk ? "calc(100% + 6px)" : undefined,
        fontSize: 9, fontWeight: 700, whiteSpace: "nowrap",
        color: isAsk ? "#f87171" : "#4ade80",
        opacity: 0.85,
      }}>
        {isAsk ? `ASK $${price?.toFixed(2)}` : `BID $${price?.toFixed(2)}`}
      </div>
    </div>
  );
}

function HFTServerEl({ x, y }: { x: number; y: number }) {
  return (
    <div style={{
      position: "absolute", left: `${x}%`, top: `${y}%`,
      width: 30, height: 78, transform: "translate(-50%, -50%)",
      background: "linear-gradient(180deg, hsl(185,55%,11%), hsl(185,65%,7%))",
      border: "1px solid rgba(0,255,200,0.3)",
      borderRadius: 3, display: "flex", flexDirection: "column",
      alignItems: "center", padding: "4px 3px 3px", gap: 3, zIndex: 10,
      boxShadow: "0 0 8px 2px rgba(0,255,200,0.18), 0 0 20px 4px rgba(0,255,200,0.08), inset 0 0 8px rgba(0,255,200,0.07)",
    }}>
      <div style={{ fontSize: 6, color: "rgba(0,255,200,0.5)", letterSpacing: 0.5 }}>HFT</div>
      <div style={{ display: "flex", gap: 3 }}>
        {[0,1,2].map(i => (
          <div key={i} style={{
            width: 5, height: 5, borderRadius: "50%",
            background: i===0 ? "#00ffb4" : i===1 ? "#00c8ff" : "#ff9900",
            boxShadow: `0 0 4px ${i===0?"#00ffb4":i===1?"#00c8ff":"#ff9900"}`,
            animation: `hft-led-blink ${0.6+i*0.2}s ease-in-out infinite`,
            animationDelay: `${i*0.18}s`,
          }}/>
        ))}
      </div>
      {[0,1,2,3,4].map(i => (
        <div key={i} style={{ width: "78%", height: 2, background: "rgba(0,255,200,0.1)", borderRadius: 1 }}/>
      ))}
      <div style={{ marginTop: "auto", fontSize: 5, color: "rgba(0,255,200,0.3)", letterSpacing: 0.5 }}>COLOC</div>
    </div>
  );
}

function RetailTraderEl({ x, y }: { x: number; y: number }) {
  return (
    <div style={{
      position: "absolute", left: `${x}%`, top: `${y}%`,
      width: 26, height: 26, transform: "translate(-50%,-50%)",
      background: "rgba(251,191,36,0.07)", border: "1px solid rgba(251,191,36,0.32)",
      borderRadius: 4, display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center", gap: 1, zIndex: 10,
    }}>
      <div style={{ fontSize: 11 }}>👤</div>
      <div style={{ fontSize: 6, color: "rgba(251,191,36,0.45)" }}>RETAIL</div>
    </div>
  );
}

function ExchangeHub({ price, priceDir, bid, ask }: { price: number; priceDir: "up"|"down"|"flat"; bid: number; ask: number }) {
  const rc = priceDir === "up" ? "rgba(52,211,153,0.5)" : priceDir === "down" ? "rgba(248,113,113,0.5)" : "rgba(99,102,241,0.5)";
  return (
    <div style={{
      position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)",
      width: 114, height: 114, borderRadius: "50%",
      background: "radial-gradient(circle, hsl(245,50%,13%) 0%, hsl(245,55%,8%) 55%, transparent 100%)",
      border: `2px solid ${rc}`,
      display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
      zIndex: 20,
      boxShadow: `0 0 30px 6px rgba(99,102,241,0.18)`,
      transition: "border-color 0.3s",
    }}>
      <div style={{ fontSize: 7, color: "rgba(99,102,241,0.55)", letterSpacing: 2.5, marginBottom: 2 }}>EXCHANGE</div>
      <div style={{ fontSize: 15, fontWeight: 800, color: priceDir==="up"?"#34d399":priceDir==="down"?"#f87171":"#a5b4fc", letterSpacing: -0.5, transition: "color 0.3s" }}>
        ${price.toFixed(2)}
      </div>
      <div style={{ fontSize: 8, color: "rgba(99,102,241,0.4)", marginTop: 2, letterSpacing: 1 }}>MATCHING</div>
      <div style={{ display: "flex", gap: 6, marginTop: 4, fontSize: 8 }}>
        <span style={{ color: "#4ade80" }}>B{bid.toFixed(2)}</span>
        <span style={{ color: "#f87171" }}>A{ask.toFixed(2)}</span>
      </div>
    </div>
  );
}

function ParticleEl({ p }: { p: OrderParticle }) {
  const { x, y } = getPos(p);
  const fade = p.progress > 0.85 ? (1 - p.progress) / 0.15 : 1;
  const isQU = p.type === "hft-quote";
  const isBuy = p.side === "buy";

  const size  = isQU ? 3 : 6;
  const color = isQU ? "#22d3ee" : (isBuy ? "#fbbf24" : "#fb923c");
  const glow  = isQU ? `0 0 3px 1px #22d3ee66` : `0 0 6px 2px ${color}88`;

  return (
    <div style={{
      position: "absolute",
      left: x - size / 2, top: y - size / 2,
      width: size, height: size,
      borderRadius: "50%",
      background: color,
      boxShadow: glow,
      opacity: fade,
      pointerEvents: "none",
      zIndex: isQU ? 14 : 16,
    }}/>
  );
}
