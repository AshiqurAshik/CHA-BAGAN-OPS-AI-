import { Router } from "express";
import {
  fetchAttribution,
  fetchBlastRadius,
  fetchCandidates,
  fetchEvidence,
  fetchRecoveryPlan,
  getIncidents,
  postApproveRecoveryPlan,
  postAttribution,
  postBlastRadius,
  postHumanReview,
  postRecoveryPlan,
  postRejectRecoveryPlan,
} from "../controllers/incidentController.js";

const router = Router();

router.get("/", getIncidents);
router.post("/:id/attribution", postAttribution);
router.get("/:id/attribution", fetchAttribution);
router.get("/:id/evidence", fetchEvidence);
router.get("/:id/candidates", fetchCandidates);
router.post("/:id/attribution/review", postHumanReview);
router.post("/:id/blast-radius", postBlastRadius);
router.get("/:id/blast-radius", fetchBlastRadius);
router.get("/:id/severity", fetchBlastRadius);
router.get("/:id/impact-evidence", fetchEvidence);
router.post("/:id/recovery-plan", postRecoveryPlan);
router.get("/:id/recovery-plan", fetchRecoveryPlan);
router.get("/:id/recovery-plan/safety", fetchRecoveryPlan);
router.post("/:id/recovery-plan/approve", postApproveRecoveryPlan);
router.post("/:id/recovery-plan/reject", postRejectRecoveryPlan);

export default router;
