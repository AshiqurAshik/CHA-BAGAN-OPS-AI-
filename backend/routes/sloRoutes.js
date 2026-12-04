import { Router } from "express";
import {
  evaluateSlo,
  getConfig,
  listScenarios,
  listServices,
  putConfig,
} from "../controllers/sloController.js";
import {
  getAdvancedAlerts,
  getAdvancedIntegrity,
  getAdvancedLatency,
  getAdvancedLowTraffic,
  getAdvancedMerchants,
  getAdvancedPerspectives,
  getAdvancedRuleExport,
  getAdvancedSlo,
} from "../controllers/r8Controller.js";

const router = Router();

router.get("/services", listServices);
router.get("/scenarios", listScenarios);
router.get("/config/:serviceId", getConfig);
router.put("/config/:serviceId", putConfig);
router.get("/evaluate/:serviceId", evaluateSlo);
router.post("/evaluate/:serviceId", evaluateSlo);

// R8 Advanced Multi-Dimensional SLO Evaluation routes
router.get("/advanced/:serviceId", getAdvancedSlo);
router.post("/advanced/:serviceId", getAdvancedSlo);
router.get("/advanced/:serviceId/alerts", getAdvancedAlerts);
router.get("/advanced/:serviceId/integrity", getAdvancedIntegrity);
router.get("/advanced/:serviceId/latency", getAdvancedLatency);
router.get("/advanced/:serviceId/merchants", getAdvancedMerchants);
router.get("/advanced/:serviceId/low-traffic", getAdvancedLowTraffic);
router.get("/advanced/:serviceId/perspectives", getAdvancedPerspectives);
router.get("/advanced/:serviceId/export", getAdvancedRuleExport);

export default router;
