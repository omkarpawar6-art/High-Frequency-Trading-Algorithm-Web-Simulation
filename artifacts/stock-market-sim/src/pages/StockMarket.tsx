import { useEffect, useRef, useState, useCallback } from "react";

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
  active: boolean;
}

interface HFTServer {
  id: number;
  x: number;
  y: number;
  side: "left" | "right";
}

interface RetailTrader {
  id: number;
  x: number;
  y: number;
  side: "left" | "right";
}

const TICKER = "RPLX";
const INITIAL_PRICE = 142.50;
const SPREAD = 0.10;

function generateOrderBook(midPrice: number): { bids: OrderBookEntry[]; asks: OrderBookEntry[] } {
  const bids: OrderBookEntry[] = [];
  const asks: OrderBookEntry[] = [];

  let bidTotal = 0;
  let askTotal = 0;

  for (let i = 0; i < 5; i++) {
    const bidPrice = +(midPrice - SPREAD / 2 - i * 0.05 - Math.random() * 0.03).toFixed(2);
    const bidSize = Math.floor(100 + Math.random() * 900);
    bidTotal += bidSize;
    bids.push({ price: bidPrice, size: bidSize, total: bidTotal });

    const askPrice = +(midPrice + SPREAD / 2 + i * 0.05 + Math.random() * 0.03).toFixed(2);
    const askSize = Math.floor(100 + Math.random() * 900);
    askTotal += askSize;
    asks.push({ price: askPrice, size: askSize, total: askTotal });
  }

  return { bids, asks };
}

let particleIdCounter = 0;

export default function StockMarket() {
  const [price, setPrice] = useState(INITIAL_PRICE);
  const [prevPrice, setPrevPrice] = useState(INITIAL_PRICE);
  const [priceDirection, setPriceDirection] = useState<"up" | "down" | "neutral">("neutral");
  const [orderBook, setOrderBook] = useState(() => generateOrderBook(INITIAL_PRICE));
  const [particles, setParticles] = useState<OrderParticle[]>([]);
  const [tradeLog, setTradeLog] = useState<{ id: number; msg: string; color: string }[]>([]);
  const [stats, setStats] = useState({ hftCount: 0, retailCount: 0, totalVolume: 0 });

  const containerRef = useRef<HTMLDivElement>(null);
  const animFrameRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const priceRef = useRef(INITIAL_PRICE);
  const tradeLogIdRef = useRef(0);

  const hftServers: HFTServer[] = [
    { id: 1, x: 8, y: 18, side: "left" },
    { id: 2, x: 8, y: 42, side: "left" },
    { id: 3, x: 8, y: 66, side: "left" },
    { id: 4, x: 88, y: 25, side: "right" },
    { id: 5, x: 88, y: 52, side: "right" },
  ];

  const retailTraders: RetailTrader[] = [
    { id: 1, x: 5, y: 30, side: "left" },
    { id: 2, x: 5, y: 55, side: "left" },
    { id: 3, x: 91, y: 38, side: "right" },
    { id: 4, x: 91, y: 62, side: "right" },
  ];

  const addParticle = useCallback((type: "hft" | "retail", side: "buy" | "sell") => {
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;

    let startX: number, startY: number;
    const speed = type === "hft" ? 2.8 + Math.random() * 1.5 : 0.8 + Math.random() * 0.6;

    if (type === "hft") {
      const server = hftServers[Math.floor(Math.random() * hftServers.length)];
      startX = (server.x / 100) * rect.width + (server.side === "left" ? 30 : -30);
      startY = (server.y / 100) * rect.height + 20;
    } else {
      const trader = retailTraders[Math.floor(Math.random() * retailTraders.length)];
      startX = (trader.x / 100) * rect.width + (trader.side === "left" ? 18 : -18);
      startY = (trader.y / 100) * rect.height + 8;
    }

    const spread = 20;
    const endX = centerX + (Math.random() - 0.5) * spread;
    const endY = centerY + (Math.random() - 0.5) * spread;

    const priceDelta = (Math.random() - 0.45) * 0.08;
    const orderPrice = +(priceRef.current + priceDelta).toFixed(2);
    const orderSize = type === "hft"
      ? Math.floor(500 + Math.random() * 4500)
      : Math.floor(50 + Math.random() * 450);

    const particle: OrderParticle = {
      id: particleIdCounter++,
      type,
      side,
      startX,
      startY,
      endX,
      endY,
      price: orderPrice,
      size: orderSize,
      speed,
      progress: 0,
      active: true,
    };

    setParticles(prev => [...prev.slice(-60), particle]);
  }, []);

  const executeOrder = useCallback((particle: OrderParticle) => {
    const impact = particle.type === "hft" ? 0.015 : 0.004;
    const delta = particle.side === "buy" ? impact : -impact;
    const noise = (Math.random() - 0.5) * 0.005;

    priceRef.current = Math.max(50, +(priceRef.current + delta + noise).toFixed(2));

    setPrevPrice(p => {
      setPriceDirection(priceRef.current > p ? "up" : priceRef.current < p ? "down" : "neutral");
      return p;
    });
    setPrice(priceRef.current);

    setOrderBook(generateOrderBook(priceRef.current));

    const logMsg = `${particle.type === "hft" ? "HFT" : "RET"} ${particle.side.toUpperCase()} ${particle.size} @ $${particle.price.toFixed(2)}`;
    const logColor = particle.side === "buy" ? "#22c55e" : "#ef4444";
    const logId = tradeLogIdRef.current++;

    setTradeLog(prev => [{ id: logId, msg: logMsg, color: logColor }, ...prev.slice(0, 11)]);
    setStats(prev => ({
      hftCount: prev.hftCount + (particle.type === "hft" ? 1 : 0),
      retailCount: prev.retailCount + (particle.type === "retail" ? 1 : 0),
      totalVolume: prev.totalVolume + particle.size,
    }));
  }, []);

  useEffect(() => {
    let hftTimer: ReturnType<typeof setTimeout>;
    let retailTimer: ReturnType<typeof setTimeout>;

    const spawnHFT = () => {
      const side = Math.random() > 0.5 ? "buy" : "sell";
      addParticle("hft", side);
      hftTimer = setTimeout(spawnHFT, 180 + Math.random() * 220);
    };

    const spawnRetail = () => {
      const side = Math.random() > 0.5 ? "buy" : "sell";
      addParticle("retail", side);
      retailTimer = setTimeout(spawnRetail, 900 + Math.random() * 1400);
    };

    hftTimer = setTimeout(spawnHFT, 300);
    retailTimer = setTimeout(spawnRetail, 600);

    return () => {
      clearTimeout(hftTimer);
      clearTimeout(retailTimer);
    };
  }, [addParticle]);

  useEffect(() => {
    const animate = (time: number) => {
      const delta = time - lastTimeRef.current;
      lastTimeRef.current = time;

      setParticles(prev => {
        const next: OrderParticle[] = [];
        for (const p of prev) {
          if (!p.active) continue;
          const step = p.speed * (delta / 16);
          const newProgress = p.progress + step / 100;

          if (newProgress >= 1) {
            executeOrder(p);
          } else {
            next.push({ ...p, progress: newProgress });
          }
        }
        return next;
      });

      animFrameRef.current = requestAnimationFrame(animate);
    };

    animFrameRef.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animFrameRef.current);
  }, [executeOrder]);

  const priceChangeAbs = Math.abs(price - INITIAL_PRICE);
  const priceChangePct = ((price - INITIAL_PRICE) / INITIAL_PRICE) * 100;
  const priceUp = price >= INITIAL_PRICE;

  const maxBid = orderBook.bids[orderBook.bids.length - 1]?.total || 1;
  const maxAsk = orderBook.asks[orderBook.asks.length - 1]?.total || 1;

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[hsl(220,20%,5%)]">
      {/* ── TOP BAR ── */}
      <header className="flex-none flex items-center gap-6 px-6 py-3 border-b border-[rgba(99,102,241,0.2)] bg-[hsl(220,20%,6%)]">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded bg-indigo-600 flex items-center justify-center text-xs font-bold text-white">
            EX
          </div>
          <span className="text-xs font-semibold text-indigo-400 tracking-widest uppercase">
            ReplyX Exchange
          </span>
        </div>

        <div className="flex items-center gap-4 ml-4">
          <span className="text-sm font-bold text-white/70 tracking-wider">{TICKER}</span>
          <span
            key={price}
            className={`text-3xl font-bold tabular-nums tracking-tight transition-colors duration-300 ${
              priceDirection === "up"
                ? "text-emerald-400"
                : priceDirection === "down"
                ? "text-red-400"
                : "text-white"
            }`}
          >
            ${price.toFixed(2)}
          </span>
          <span className={`text-sm font-semibold tabular-nums ${priceUp ? "text-emerald-400" : "text-red-400"}`}>
            {priceUp ? "+" : ""}{priceChangeAbs.toFixed(2)} ({priceUp ? "+" : ""}{priceChangePct.toFixed(2)}%)
          </span>
        </div>

        <div className="flex items-center gap-6 ml-auto text-xs text-white/40">
          <span>HFT Orders: <span className="text-cyan-400 font-bold">{stats.hftCount.toLocaleString()}</span></span>
          <span>Retail Orders: <span className="text-amber-400 font-bold">{stats.retailCount.toLocaleString()}</span></span>
          <span>Vol: <span className="text-white/70 font-bold">{stats.totalVolume.toLocaleString()}</span></span>
        </div>
      </header>

      {/* ── MAIN LAYOUT ── */}
      <div className="flex-1 flex gap-0 overflow-hidden min-h-0">

        {/* ── ORDER BOOK ── */}
        <aside className="flex-none w-52 border-r border-[rgba(99,102,241,0.15)] bg-[hsl(220,20%,6%)] flex flex-col overflow-hidden">
          <div className="px-3 py-2 border-b border-[rgba(99,102,241,0.15)]">
            <span className="text-xs font-semibold text-white/50 tracking-wider uppercase">Order Book</span>
          </div>

          {/* Ask header */}
          <div className="flex justify-between px-3 py-1 text-[10px] text-white/30 font-semibold tracking-wide">
            <span>PRICE</span><span>SIZE</span><span>TOTAL</span>
          </div>

          {/* Asks (reversed so highest ask is bottom) */}
          <div className="flex flex-col-reverse px-0 flex-1 overflow-hidden">
            {orderBook.asks.map((ask, i) => {
              const depth = (ask.total / maxAsk) * 100;
              return (
                <div key={`ask-${i}`} className="relative flex justify-between px-3 py-[3px] text-[11px] font-mono overflow-hidden">
                  <div
                    className="absolute inset-0 right-0"
                    style={{ width: `${depth}%`, background: "rgba(239,68,68,0.07)", left: "auto", right: 0 }}
                  />
                  <span className="text-red-400 tabular-nums z-10 relative">{ask.price.toFixed(2)}</span>
                  <span className="text-white/60 tabular-nums z-10 relative">{ask.size}</span>
                  <span className="text-white/30 tabular-nums z-10 relative">{ask.total}</span>
                </div>
              );
            })}
          </div>

          {/* Spread */}
          <div className="flex items-center justify-between px-3 py-1 border-y border-[rgba(99,102,241,0.2)] bg-[rgba(99,102,241,0.05)]">
            <span className="text-[10px] text-indigo-400/70">Spread</span>
            <span className="text-[11px] font-mono font-bold text-indigo-300">
              ${((orderBook.asks[0]?.price ?? 0) - (orderBook.bids[0]?.price ?? 0)).toFixed(2)}
            </span>
          </div>

          {/* Bids */}
          <div className="flex flex-col px-0 flex-1 overflow-hidden">
            {orderBook.bids.map((bid, i) => {
              const depth = (bid.total / maxBid) * 100;
              return (
                <div key={`bid-${i}`} className="relative flex justify-between px-3 py-[3px] text-[11px] font-mono overflow-hidden">
                  <div
                    className="absolute inset-0"
                    style={{ width: `${depth}%`, background: "rgba(34,197,94,0.07)" }}
                  />
                  <span className="text-emerald-400 tabular-nums z-10 relative">{bid.price.toFixed(2)}</span>
                  <span className="text-white/60 tabular-nums z-10 relative">{bid.size}</span>
                  <span className="text-white/30 tabular-nums z-10 relative">{bid.total}</span>
                </div>
              );
            })}
          </div>
        </aside>

        {/* ── EXCHANGE ARENA ── */}
        <main
          ref={containerRef}
          className="flex-1 relative overflow-hidden grid-bg"
        >
          {/* Scanline */}
          <div className="scanline-overlay" />

          {/* HFT Servers – LEFT */}
          {hftServers.filter(s => s.side === "left").map(s => (
            <HFTServerEl key={s.id} x={s.x} y={s.y} />
          ))}

          {/* HFT Servers – RIGHT */}
          {hftServers.filter(s => s.side === "right").map(s => (
            <HFTServerEl key={s.id} x={s.x} y={s.y} />
          ))}

          {/* Retail Traders – LEFT */}
          {retailTraders.filter(t => t.side === "left").map(t => (
            <RetailTraderEl key={t.id} x={t.x} y={t.y} />
          ))}

          {/* Retail Traders – RIGHT */}
          {retailTraders.filter(t => t.side === "right").map(t => (
            <RetailTraderEl key={t.id} x={t.x} y={t.y} />
          ))}

          {/* Exchange Hub */}
          <ExchangeHub price={price} />

          {/* Order Particles */}
          {particles.map(p => (
            <OrderParticleEl key={p.id} particle={p} />
          ))}

          {/* Legend */}
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-6 text-[10px] text-white/30">
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-3 h-5 rounded-sm bg-cyan-400/20 border border-cyan-400/60" />
              HFT Server
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-3 h-3 rounded-sm bg-amber-400/20 border border-amber-400/40" />
              Retail Trader
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2 h-2 rounded-full bg-cyan-400" />
              HFT Order
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-2 h-2 rounded-full bg-amber-400" />
              Retail Order
            </span>
          </div>
        </main>

        {/* ── TRADE LOG ── */}
        <aside className="flex-none w-52 border-l border-[rgba(99,102,241,0.15)] bg-[hsl(220,20%,6%)] flex flex-col overflow-hidden">
          <div className="px-3 py-2 border-b border-[rgba(99,102,241,0.15)]">
            <span className="text-xs font-semibold text-white/50 tracking-wider uppercase">Time & Sales</span>
          </div>
          <div className="flex-1 overflow-hidden flex flex-col gap-0">
            {tradeLog.map((log) => (
              <div
                key={log.id}
                className="px-3 py-[4px] text-[10px] font-mono border-b border-[rgba(255,255,255,0.03)] flex items-center gap-1"
                style={{ color: log.color }}
              >
                <span className="opacity-40">{new Date().toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
                <span className="opacity-80 ml-1 truncate">{log.msg}</span>
              </div>
            ))}
          </div>

          {/* Mini stats */}
          <div className="border-t border-[rgba(99,102,241,0.15)] p-3 space-y-1.5">
            <div className="text-[10px] font-semibold text-white/30 uppercase tracking-wider mb-2">Market Stats</div>
            <StatRow label="HFT Ratio" value={`${stats.hftCount + stats.retailCount > 0 ? ((stats.hftCount / (stats.hftCount + stats.retailCount)) * 100).toFixed(0) : 0}%`} color="text-cyan-400" />
            <StatRow label="Open" value={`$${INITIAL_PRICE.toFixed(2)}`} color="text-white/60" />
            <StatRow label="Last" value={`$${price.toFixed(2)}`} color={priceUp ? "text-emerald-400" : "text-red-400"} />
            <StatRow
              label="Hi / Lo"
              value={`$${(price + 0.45).toFixed(2)} / $${(price - 0.38).toFixed(2)}`}
              color="text-white/50"
            />
          </div>
        </aside>
      </div>
    </div>
  );
}

function StatRow({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="flex justify-between items-center">
      <span className="text-[10px] text-white/30">{label}</span>
      <span className={`text-[10px] font-mono font-semibold ${color}`}>{value}</span>
    </div>
  );
}

function HFTServerEl({ x, y }: { x: number; y: number }) {
  return (
    <div
      className="absolute hft-server"
      style={{
        left: `${x}%`,
        top: `${y}%`,
        width: 28,
        height: 72,
        transform: "translate(-50%, -50%)",
        background: "linear-gradient(180deg, hsl(185,60%,12%) 0%, hsl(185,70%,9%) 100%)",
        border: "1px solid rgba(0,255,200,0.35)",
        borderRadius: 3,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        padding: "4px 2px",
        gap: 3,
        zIndex: 10,
      }}
    >
      {/* LED indicators */}
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {[0, 1, 2].map(i => (
          <div
            key={i}
            className="hft-led"
            style={{
              width: 5,
              height: 5,
              borderRadius: "50%",
              background: i === 0 ? "#00ffb4" : i === 1 ? "#00c8ff" : "#ffaa00",
              boxShadow: `0 0 4px ${i === 0 ? "#00ffb4" : i === 1 ? "#00c8ff" : "#ffaa00"}`,
              animationDelay: `${i * 0.18}s`,
            }}
          />
        ))}
      </div>
      {/* Server rack lines */}
      {[0, 1, 2, 3].map(i => (
        <div
          key={i}
          style={{
            width: "80%",
            height: 2,
            background: "rgba(0,255,200,0.15)",
            borderRadius: 1,
          }}
        />
      ))}
      <div style={{ marginTop: "auto", fontSize: 7, color: "rgba(0,255,200,0.5)", fontFamily: "monospace", letterSpacing: 1 }}>
        HFT
      </div>
    </div>
  );
}

function RetailTraderEl({ x, y }: { x: number; y: number }) {
  return (
    <div
      style={{
        position: "absolute",
        left: `${x}%`,
        top: `${y}%`,
        width: 18,
        height: 18,
        transform: "translate(-50%, -50%)",
        background: "rgba(251,191,36,0.1)",
        border: "1px solid rgba(251,191,36,0.4)",
        borderRadius: 3,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 10,
      }}
    >
      <div style={{ fontSize: 8, color: "rgba(251,191,36,0.7)" }}>👤</div>
    </div>
  );
}

function ExchangeHub({ price }: { price: number }) {
  return (
    <div
      className="exchange-hub absolute"
      style={{
        left: "50%",
        top: "50%",
        transform: "translate(-50%, -50%)",
        width: 96,
        height: 96,
        borderRadius: "50%",
        background: "radial-gradient(circle, hsl(245,60%,15%) 0%, hsl(245,60%,9%) 60%, transparent 100%)",
        border: "2px solid rgba(99,102,241,0.6)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 20,
      }}
    >
      <div style={{ fontSize: 9, color: "rgba(99,102,241,0.7)", fontFamily: "monospace", letterSpacing: 2, marginBottom: 2 }}>
        EXCHANGE
      </div>
      <div style={{ fontSize: 14, fontWeight: "bold", color: "#a5b4fc", fontFamily: "monospace" }}>
        ${price.toFixed(2)}
      </div>
      <div style={{ fontSize: 8, color: "rgba(99,102,241,0.5)", fontFamily: "monospace", marginTop: 2 }}>
        MATCHING
      </div>
    </div>
  );
}

function OrderParticleEl({ particle }: { particle: OrderParticle }) {
  const { progress, startX, startY, endX, endY, type, side } = particle;

  const eased = progress < 0.5
    ? 2 * progress * progress
    : 1 - Math.pow(-2 * progress + 2, 2) / 2;

  const x = startX + (endX - startX) * eased;
  const y = startY + (endY - startY) * eased;

  const opacity = progress > 0.85 ? (1 - progress) / 0.15 : 1;

  const isHFT = type === "hft";
  const isBuy = side === "buy";

  const size = isHFT ? 5 : 4;
  const color = isHFT
    ? (isBuy ? "#00ffb4" : "#ff4466")
    : (isBuy ? "#fbbf24" : "#f97316");

  const glow = isHFT ? `0 0 6px 2px ${color}88` : `0 0 3px 1px ${color}66`;

  return (
    <div
      className="order-particle"
      style={{
        left: x - size / 2,
        top: y - size / 2,
        width: size,
        height: size,
        borderRadius: isHFT ? 1 : "50%",
        background: color,
        boxShadow: glow,
        opacity,
        zIndex: 15,
      }}
    />
  );
}
