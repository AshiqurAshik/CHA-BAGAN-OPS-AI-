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
import {
  getEvidenceContext,
  getEvidenceRelationships,
  getEvidenceSources,
  getEvidenceTimeline,
  getIncidentEvidenceRecords,
  postBuildEvidenceContext,
  postCollectEvidence,
  postCorrelateEvidence,
  postDiscoverEvidence,
} from "../controllers/r9Controller.js";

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

// R9 Evidence Correlation & Retrieval endpoints
router.post("/:id/evidence/discover", postDiscoverEvidence);
router.get("/:id/evidence/sources", getEvidenceSources);
router.post("/:id/evidence/collect", postCollectEvidence);
router.get("/:id/evidence/records", getIncidentEvidenceRecords);
router.post("/:id/evidence/correlate", postCorrelateEvidence);
router.get("/:id/evidence/relationships", getEvidenceRelationships);
router.post("/:id/evidence/context", postBuildEvidenceContext);
router.get("/:id/evidence/context", getEvidenceContext);
router.get("/:id/evidence/timeline", getEvidenceTimeline);

export default router;
