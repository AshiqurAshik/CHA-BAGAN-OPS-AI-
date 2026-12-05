import "dotenv/config";
import express from "express";
import cors from "cors";
import { createOtelMiddleware } from "./config/otel.js";
import healthRoutes from "./routes/healthRoutes.js";
import dbRoutes from "./routes/dbRoutes.js";
import sloRoutes from "./routes/sloRoutes.js";
import incidentRoutes from "./routes/incidentRoutes.js";
import executionRoutes from "./routes/executionRoutes.js";
import telemetryRoutes from "./routes/telemetryRoutes.js";
import evidenceRoutes from "./routes/evidenceRoutes.js";
import monitoringRoutes from "./routes/monitoringRoutes.js";
import optimizationRoutes from "./routes/optimizationRoutes.js";
import learningRoutes from "./routes/learningRoutes.js";
import { createMonitoringMetricsMiddleware } from "./services/monitoringMetricsService.js";
import { emitStructuredLog } from "./services/monitoringLoggerService.js";

const app = express();

const allowedOrigins = (process.env.FRONTEND_URL || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (
      allowedOrigins.includes(origin) ||
      /\.(vercel|netlify)\.app$/i.test(origin)
    ) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
}));
app.use(express.json());
app.use(createOtelMiddleware());
app.use(createMonitoringMetricsMiddleware(emitStructuredLog));

app.get("/", (req, res) => {
  res.json({
    success: true,
    service: "cha-bagan-ops-ai-backend",
    database_configured: Boolean(process.env.DATABASE_URL),
    timestamp: new Date().toISOString(),
  });
});

app.get("/favicon.ico", (req, res) => res.status(204).end());

app.use("/api/health", healthRoutes);
app.use("/api/db-check", dbRoutes);
app.use("/api/slo", sloRoutes);
app.use("/api/incidents", incidentRoutes);
app.use("/api/telemetry", telemetryRoutes);
app.use("/api/evidence", evidenceRoutes);
app.use("/api/monitoring", monitoringRoutes);
app.use("/api/optimization", optimizationRoutes);
app.use("/api/learning", learningRoutes);
app.use("/api", executionRoutes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

export default app;
