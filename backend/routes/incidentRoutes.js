import { Router } from "express";
import {
  fetchAttribution,
  fetchBlastRadius,
  fetchCandidates,
  fetchErrorBudget,
  fetchEscalationBundle,
  fetchEvidence,
  fetchRecoveryPlan,
  fetchRecoveryPlans,
  fetchVerification,
  getIncidents,
  postApproveRecoveryPlan,
  postAttribution,
  postBlastRadius,
  postClosure,
  postHumanReview,
  postR1ToR6Chain,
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
import {
  getCausalChain,
  getComparisonWithR2,
  getHypotheses,
  getHypothesisDetail,
  getMultiSourceAttribution,
  getMultiSourceEvidence,
  getMultiSourceEvidenceDetail,
  postMultiSourceAttribution,
} from "../controllers/r10Controller.js";
import {
  getGitSaga,
  postAdvanceGitSaga,
  postApproveGitSaga,
  postCompensateGitSaga,
  postPlanGitSaga,
} from "../controllers/r11Controller.js";
import {
  fetchWorkflowRun,
  postApproveWorkflow,
  postPauseWorkflow,
  postRejectWorkflow,
  postResumeWorkflow,
  postRetryWorkflow,
  postStartWorkflow,
} from "../controllers/incidentWorkflowController.js";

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
router.get("/:id/recovery-plans", fetchRecoveryPlans);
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
router.post("/:id/r1-r6-chain", postR1ToR6Chain);

// Persistent One-Click Sequential Workflow Orchestrator (R1 -> R6)
router.get("/:id/workflow", fetchWorkflowRun);
router.post("/:id/workflow/start", postStartWorkflow);
router.post("/:id/workflow/pause", postPauseWorkflow);
router.post("/:id/workflow/resume", postResumeWorkflow);
router.post("/:id/workflow/retry", postRetryWorkflow);
router.post("/:id/workflow/approve", postApproveWorkflow);
router.post("/:id/workflow/reject", postRejectWorkflow);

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

// R10 Multi-Source Root Cause Attribution endpoints
router.post("/:id/multi-source-attribution", postMultiSourceAttribution);
router.get("/:id/multi-source-attribution", getMultiSourceAttribution);
router.get("/:id/attribution/hypotheses", getHypotheses);
router.get("/:id/attribution/hypotheses/:hypothesisId", getHypothesisDetail);
router.get("/:id/attribution/evidence", getMultiSourceEvidence);
router.get("/:id/attribution/evidence/:evidenceId", getMultiSourceEvidenceDetail);
router.get("/:id/attribution/causal-chain", getCausalChain);
router.get("/:id/attribution/comparison", getComparisonWithR2);

// R11 Git Saga Remediation Planner endpoints
router.post("/:id/git-saga", postPlanGitSaga);
router.get("/:id/git-saga", getGitSaga);
router.post("/:id/git-saga/:sagaId/approve", postApproveGitSaga);
router.post("/:id/git-saga/:sagaId/advance", postAdvanceGitSaga);
router.post("/:id/git-saga/:sagaId/compensate", postCompensateGitSaga);

export default router;
