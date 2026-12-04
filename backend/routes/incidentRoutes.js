import { Router } from "express";
import {
  fetchAttribution,
  fetchCandidates,
  fetchEvidence,
  getIncidents,
  postAttribution,
  postHumanReview,
} from "../controllers/incidentController.js";

const router = Router();

router.get("/", getIncidents);
router.post("/:id/attribution", postAttribution);
router.get("/:id/attribution", fetchAttribution);
router.get("/:id/evidence", fetchEvidence);
router.get("/:id/candidates", fetchCandidates);
router.post("/:id/attribution/review", postHumanReview);

export default router;
