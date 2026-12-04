import { Router } from "express";
import {
  getLogs,
  getMetrics,
  getOperations,
  getServices,
  getStatus,
  getTraces,
  postIngestLogs,
  postIngestMetrics,
  postIngestTraces,
} from "../controllers/telemetryController.js";

const router = Router();

router.get("/status", getStatus);
router.get("/health", getStatus);
router.get("/operations", getOperations);
router.get("/metrics", getMetrics);
router.get("/metrics/:serviceId", getMetrics);
router.get("/logs", getLogs);
router.get("/logs/:serviceId", getLogs);
router.get("/traces", getTraces);
router.get("/traces/:traceId", getTraces);
router.get("/services", getServices);
router.get("/services/:serviceId", getServices);

// OTLP HTTP JSON & normalized ingestion endpoints
router.post("/v1/metrics", postIngestMetrics);
router.post("/v1/logs", postIngestLogs);
router.post("/v1/traces", postIngestTraces);

export default router;
