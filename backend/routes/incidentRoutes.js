import { Router } from "express";
import {
  fetchAttribution,
  fetchBlastRadius,
  fetchCandidates,
  fetchErrorBudget,
  fetchEscalationBundle,
  fetchEvidence,
  fetchRecoveryPlan,
  fetchVerification,
  getIncidents,
  postApproveRecoveryPlan,
  postAttribution,
  postBlastRadius,
  postClosure,
  postHumanReview,
  postRecoveryPlan,
  postRejectRecoveryPlan,
  postReopen,
  postResume,
  postSimulatePostActionTelemetry,
  postVerification,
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
router.post("/:id/verification", postVerification);
router.post("/:id/verification/simulate-telemetry", postSimulatePostActionTelemetry);
router.get("/:id/verification", fetchVerification);
router.get("/:id/error-budget", fetchErrorBudget);
router.get("/:id/escalation-bundle", fetchEscalationBundle);
router.post("/:id/closure", postClosure);
router.post("/:id/resume", postResume);
router.post("/:id/reopen", postReopen);

export default router;
