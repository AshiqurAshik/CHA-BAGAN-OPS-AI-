import "dotenv/config";
import http from "node:http";
import { startTelemetrySdk } from "./config/otel.js";
import app from "./app.js";
import { initOptimizationQueue, initOptimizationSocket } from "./services/optimizationQueueService.js";
import { executeRecommendation } from "./services/optimizationExecutionService.js";

startTelemetrySdk();

const port = process.env.PORT || 5000;
const server = http.createServer(app);

initOptimizationSocket(server);
initOptimizationQueue(async (data) => {
  if (data?.recommendationId) {
    return executeRecommendation(data.recommendationId, {
      actor: data.actor || "autonomous-policy",
    });
  }
  return null;
}).catch((err) => {
  console.warn("[optimization-queue] fallback mode:", err.message);
});

server.listen(port, () => {
  console.log(`CHA-BAGAN API running at http://localhost:${port}`);
});
