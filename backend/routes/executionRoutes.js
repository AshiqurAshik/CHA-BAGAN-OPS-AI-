import { Router } from "express";
import {
  getClusterState,
  getIncidentActions,
  getPlatformHistory,
  getPlatformStatus,
  postDemoReset,
  postIncidentAction,
} from "../controllers/executionController.js";

const router = Router();

router.post("/incidents/:id/actions", postIncidentAction);
router.get("/incidents/:id/actions", getIncidentActions);
router.get("/simulated-cluster/state", getClusterState);
router.post("/demo/reset", postDemoReset);
router.get("/platform/status", getPlatformStatus);
router.get("/platform/history", getPlatformHistory);

export default router;
