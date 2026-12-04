import { Router } from "express";
import { getEvidenceDetail, searchEvidence } from "../controllers/r9Controller.js";

const router = Router();

router.get("/search", searchEvidence);
router.get("/:evidenceId", getEvidenceDetail);

export default router;
