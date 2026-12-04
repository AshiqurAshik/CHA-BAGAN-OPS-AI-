import { Router } from "express";
import {
  getClusterState,
  getIncidentActions,
  postIncidentAction,
} from "../controllers/executionController.js";

const router = Router();

router.post("/incidents/:id/actions", postIncidentAction);
router.get("/incidents/:id/actions", getIncidentActions);
router.get("/simulated-cluster/state", getClusterState);

export default router;
