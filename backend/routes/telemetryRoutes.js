import { Router } from "express";
import {
  getDiagnostics,
  getLogs,
  getMetrics,
  getOperations,
  getRoutes,
  getServices,
  getStatus,
  getTestResults,
  getTests,
  getTraces,
  postIngestLogs,
  postIngestMetrics,
  postIngestTraces,
  postRunTests,
} from "../controllers/telemetryController.js";

const router = Router();

router.get("/status", getStatus);
router.get("/health", getStatus);
router.get("/diagnostics", getDiagnostics);
router.get("/operations", getOperations);
router.get("/metrics", getMetrics);
router.get("/metrics/:serviceId", getMetrics);
router.get("/logs", getLogs);
router.get("/logs/:serviceId", getLogs);
router.get("/traces", getTraces);
router.get("/traces/:traceId", getTraces);
router.get("/services", getServices);
router.get("/services/:serviceId", getServices);
router.get("/routes", getRoutes);
router.get("/tests", getTests);
router.post("/tests/run", postRunTests);
router.get("/tests/:testId/results", getTestResults);

// OTLP HTTP JSON & normalized ingestion endpoints
router.post("/v1/metrics", postIngestMetrics);
router.post("/v1/logs", postIngestLogs);
router.post("/v1/traces", postIngestTraces);

export default router;
