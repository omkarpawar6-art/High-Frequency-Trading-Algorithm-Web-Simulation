import { Router } from "express";
import type { Request, Response } from "express";
import type { WebSocket } from "ws";
import { Simulator } from "../simulation/Simulator.js";
import { SimConfig } from "../simulation/types.js";

const router = Router();
const sim = Simulator.getInstance();
sim.start();

// ── REST endpoints ─────────────────────────────────────────────────────────

router.get("/simulation/config", (_req: Request, res: Response) => {
  res.json({ config: sim.getConfig() });
});

router.post("/simulation/config", (req: Request, res: Response) => {
  const update = req.body as Partial<SimConfig>;
  sim.updateConfig(update);
  res.json({ config: sim.getConfig() });
});

router.post("/simulation/reset", (_req: Request, res: Response) => {
  sim.stop();
  // Replace singleton (cleanest reset)
  (Simulator as any).instance = null;
  const fresh = Simulator.getInstance();
  fresh.start();
  res.json({ status: "reset" });
});

// ── WebSocket handler (called from index.ts on upgrade) ───────────────────

export function handleSimulationWS(ws: WebSocket): void {
  sim.addClient(ws);

  ws.on("message", (raw: Buffer | string) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "setConfig") {
        sim.updateConfig(msg.data as Partial<SimConfig>);
      }
    } catch {
      // ignore malformed messages
    }
  });

  ws.on("close",  () => sim.removeClient(ws));
  ws.on("error",  () => sim.removeClient(ws));
}

export default router;
