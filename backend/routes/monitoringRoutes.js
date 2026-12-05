import { Router } from "express";
import {
  getMonitoringAlerts,
  getMonitoringErrorBudget,
  getMonitoringHealth,
  getMonitoringLogs,
  getMonitoringMetrics,
  getMonitoringMetricsHistory,
  getMonitoringOverview,
  getMonitoringSloConfigs,
  getMonitoringSloEvaluation,
  getMonitoringTraceDetail,
  getMonitoringTraces,
  getPrometheusScrape,
  patchAcknowledgeAlert,
  postOrPutMonitoringSlo,
  requireMonitoringAdmin,
  streamMonitoringAlerts,
  streamMonitoringLogs,
} from "../controllers/monitoringController.js";

const router = Router();

router.get("/overview", getMonitoringOverview);
router.get("/metrics", getMonitoringMetrics);
router.get("/metrics/prometheus", getPrometheusScrape);
router.get("/metrics/history", getMonitoringMetricsHistory);
router.get("/logs", getMonitoringLogs);
router.get("/logs/stream", streamMonitoringLogs);
router.get("/traces", getMonitoringTraces);
router.get("/traces/:traceId", getMonitoringTraceDetail);
router.get("/health", getMonitoringHealth);
router.get("/health/services", getMonitoringHealth);
router.get("/slo", getMonitoringSloConfigs);
router.post("/slo", requireMonitoringAdmin, postOrPutMonitoringSlo);
router.put("/slo/:id", requireMonitoringAdmin, postOrPutMonitoringSlo);
router.get("/slo/evaluation", getMonitoringSloEvaluation);
router.get("/error-budget", getMonitoringErrorBudget);
router.get("/alerts", getMonitoringAlerts);
router.get("/alerts/stream", streamMonitoringAlerts);
router.patch("/alerts/:id/acknowledge", requireMonitoringAdmin, patchAcknowledgeAlert);

export default router;
