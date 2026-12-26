# High-Frequency Trading Algorithm Web Simulation

A TypeScript `pnpm` workspace monorepo implementing a real-time **High-Frequency Trading (HFT) and Market Microstructure Web Simulation**. It simulates an electronic limit order book with competing market participants, GARCH volatility clustering with jump diffusion, latency queues, adverse selection, and live visualization — plus a **zero-server standalone browser edition** that runs offline on any device (desktop, laptop, or iPad).

## 🚀 Features

- **Real-Time Market Microstructure Simulation**: Electronic limit order book with price-level matching, partial fills, slippage tracking, and depth imbalance metrics.
- **Stochastic Price Engine**: GARCH-style volatility clustering, Poisson jump-diffusion ("news shocks"), volatility regimes (`low`, `normal`, `high`, `extreme`), and decaying adverse-selection pressure.
- **5 Simulated Trading Agents**:
  - **Primary Market Maker** (`MarketMaker`) — dynamic spread based on volatility and inventory skew, adaptive widening under predatory flow.
  - **Competing Market Makers** (`CompetingMM`) — Aggressor, Defensive, and Adaptive profiles competing on spread and latency.
  - **Predatory HFT** (`PredatoryHFT`) — multi-signal directional strategy (`MOM`, `IMB`, `FADE`, `COMP`) generating toxic flow.
  - **Standard HFT Agents** (`HFTAgent`) — order-book imbalance and mean-reversion strategies.
  - **Retail Traders** (`RetailTrader`) — momentum-biased random order flow with higher latency.
- **Interactive Web Dashboard**: Live order book depth, Time & Sales trade tape (highlighting toxic prints), price / agent PnL / spread / volume charts, per-agent metrics (win rate, drawdown, inventory), and live parameter sliders.
- **Standalone Offline HTML Simulator**: Self-contained single-file browser version ([standalone/hft_simulator.html](standalone/hft_simulator.html)) with zero external dependencies, Play/Pause/Step/Reset controls, and light/dark theme toggle.

## 📋 Table of Contents

- [Quick Start (Standalone — No Server Required)](#-quick-start-standalone--no-server-required)
- [Running the Full-Stack Monorepo Locally](#-running-the-full-stack-monorepo-locally)
- [Project Structure](#-project-structure)
- [API & WebSocket Endpoints](#-api--websocket-endpoints)
- [Workspace Scripts](#-workspace-scripts)
- [Live Demo](#-live-demo)
- [Contributing](#-contributing)
- [Disclaimer](#-disclaimer)
- [License](#-license)
- [Contact](#-contact)

## ⚡ Quick Start (Standalone — No Server Required)

If you want to run the simulator directly in a browser (including offline or on iPad/mobile without Node.js):

1. Open [standalone/hft_simulator.html](standalone/hft_simulator.html) in any modern browser.
2. Use the top bar controls (**Pause/Resume**, **Step**, **Reset**, **Light/Dark**, **Config**) to inspect ticks, inject jumps, tweak volatility/spreads/latency, and watch agent PnL evolve live.

It ports the full simulation engine (`PriceEngine`, `OrderBook`, `ExecutionEngine`, `Analytics`, and all 5 agent classes) with built-in CSS and HTML5 Canvas charts — no server, CDN, or database required.

## 📦 Running the Full-Stack Monorepo Locally

### Prerequisites

- Node.js 22+
- `pnpm` (this workspace uses `pnpm` workspaces and blocks `npm`/`yarn` lockfiles)

### Installation & Dev Servers

1. Clone the repository:
   ```bash
   git clone https://github.com/omkarpawar6-art/High-Frequency-Trading-Algorithm-Web-Simulation.git
   cd High-Frequency-Trading-Algorithm-Web-Simulation
   ```

2. Install dependencies:
   ```bash
   pnpm install
   ```
   *(If `pnpm` blocks `esbuild`'s postinstall build script on newer pnpm versions, run `pnpm approve-builds` or `pnpm install --dangerously-allow-all-builds`.)*

3. Start the backend API + WebSocket simulation engine (Terminal 1):
   ```bash
   PORT=3001 pnpm --filter @workspace/api-server run dev
   ```

4. Start the React + Vite frontend dashboard (Terminal 2):
   ```bash
   PORT=3000 BASE_PATH=/ pnpm --filter @workspace/stock-market-sim run dev
   ```
   Vite proxies `/api` HTTP and WebSocket (`/api/simulation/ws`) traffic to `http://localhost:3001` by default (override with `API_URL`).

5. Open `http://localhost:3000` in your browser.

> No PostgreSQL database is required to run the simulation — `@workspace/api-server` runs the entire engine in memory.

## 📁 Project Structure

```text
.
├── artifacts/
│   ├── api-server/          # Express 5 + WebSocket simulation engine (@workspace/api-server)
│   │   └── src/
│   │       ├── routes/      # REST config/reset + /api/simulation/ws handler
│   │       └── simulation/  # OrderBook, PriceEngine, ExecutionEngine, Analytics, Simulator, agents/
│   ├── stock-market-sim/    # React + Vite + Recharts dashboard (@workspace/stock-market-sim)
│   │   ├── src/pages/StockMarket.tsx
│   │   └── vite.config.ts   # Includes /api HTTP + WS dev proxy
│   └── mockup-sandbox/      # UI preview sandbox
├── lib/
│   ├── api-spec/            # OpenAPI 3.1 spec + Orval codegen config
│   ├── api-client-react/    # Generated React Query hooks
│   ├── api-zod/             # Generated Zod schemas
│   └── db/                  # PostgreSQL + Drizzle ORM boilerplate (unused by in-memory sim)
├── scripts/                 # Workspace utility scripts
├── standalone/
│   └── hft_simulator.html   # Zero-dependency, offline-ready single-file browser simulator
├── package.json
├── pnpm-workspace.yaml
├── replit.md
└── README.md
```

## 🔌 API & WebSocket Endpoints

- `GET /api/simulation/config` — Returns the current `SimConfig`.
- `POST /api/simulation/config` — Partially updates `SimConfig` parameters live.
- `POST /api/simulation/reset` — Stops and resets the singleton `Simulator` instance.
- `WS /api/simulation/ws` — Streams `{ type: "state", data: SimSnapshot }` updates every tick and accepts `{ type: "setConfig", data: Partial<SimConfig> }` messages from clients.

## 🛠 Workspace Scripts

- `pnpm run typecheck` — Runs TypeScript composite project-reference checks across all packages.
- `pnpm run build` — Runs `typecheck` followed by package builds.

## 🌐 Live Demo

Try the original Replit deployment: https://replit.com/@omkarsachinpawa/Market-Sim-Visualizer

## 📝 Contributing

Contributions are welcome! Please feel free to:
- Report issues and bugs
- Suggest improvements and new trading agents or microstructure features
- Submit pull requests with enhancements
- Improve documentation

## ⚖️ Disclaimer

This is a **simulation and educational tool only**. It is not intended for real trading. Always:
- Test thoroughly in simulation before any live trading
- Never use real capital without proper risk management
- Consult with financial professionals before implementing real trading strategies
- Be aware of regulatory requirements in your jurisdiction

## 📄 License

This project is open source and available under the MIT License — see [LICENSE](LICENSE) for details.

## 📧 Contact

For questions, suggestions, or collaboration opportunities:
- GitHub: [@omkarpawar6-art](https://github.com/omkarpawar6-art)
- Project Homepage: https://replit.com/@omkarsachinpawa/Market-Sim-Visualizer

---

**Happy Trading! 📈**
