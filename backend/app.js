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

const app = express();

app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:5173"
}));
app.use(express.json());
app.use(createOtelMiddleware());

app.use("/api/health", healthRoutes);
app.use("/api/db-check", dbRoutes);
app.use("/api/slo", sloRoutes);
app.use("/api/incidents", incidentRoutes);
app.use("/api/telemetry", telemetryRoutes);
app.use("/api/evidence", evidenceRoutes);
app.use("/api", executionRoutes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

export default app;
