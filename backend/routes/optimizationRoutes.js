import express from "express";
import {
  approveRecommendationHandler,
  executeRecommendationHandler,
  getHistory,
  getLiveMetrics,
  getOverview,
  getPolicies,
  getPredictions,
  getRecommendationDetail,
  getRecommendations,
  putPolicies,
  rejectRecommendationHandler,
  requireOptimizationRole,
  rollbackRecommendationHandler,
  triggerAnalysis,
  verifyRecommendationHandler,
} from "../controllers/optimizationController.js";

const router = express.Router();

router.get("/overview", getOverview);
router.get("/metrics", getLiveMetrics);
router.get("/predictions", getPredictions);
router.get("/recommendations", getRecommendations);
router.get("/recommendations/:id", getRecommendationDetail);
router.get("/history", getHistory);
router.get("/policies", getPolicies);

router.post("/analyze", requireOptimizationRole, triggerAnalysis);
router.post("/recommendations/:id/approve", requireOptimizationRole, approveRecommendationHandler);
router.post("/recommendations/:id/reject", requireOptimizationRole, rejectRecommendationHandler);
router.post("/recommendations/:id/execute", requireOptimizationRole, executeRecommendationHandler);
router.post("/recommendations/:id/verify", requireOptimizationRole, verifyRecommendationHandler);
router.post("/recommendations/:id/rollback", requireOptimizationRole, rollbackRecommendationHandler);
router.put("/policies", requireOptimizationRole, putPolicies);

export default router;
