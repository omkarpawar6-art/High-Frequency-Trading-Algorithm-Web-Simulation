import { createServer } from "http";
import { WebSocketServer } from "ws";
import app from "./app.js";
import { handleSimulationWS } from "./routes/simulation.js";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error("PORT environment variable is required but was not provided.");
}

const port = Number(rawPort);
if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = createServer(app);
const wss    = new WebSocketServer({ noServer: true });

server.on("upgrade", (request, socket, head) => {
  if (request.url === "/api/simulation/ws") {
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleSimulationWS(ws);
    });
  } else {
    socket.destroy();
  }
});

server.listen(port, () => {
  console.log(`Server listening on port ${port} (HTTP + WebSocket)`);
});
