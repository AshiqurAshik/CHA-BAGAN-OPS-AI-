import { Router } from "express";
import {
  fetchAttribution,
  fetchBlastRadius,
  fetchCandidates,
  fetchEvidence,
  getIncidents,
  postAttribution,
  postBlastRadius,
  postHumanReview,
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

export default router;
