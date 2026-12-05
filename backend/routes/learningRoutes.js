import { Router } from "express";
import {
  generatePostIncidentReview,
  getCalibrationMetrics,
  listOperatorCorrections,
  listPostIncidentReviews,
  recordOperatorCorrection,
} from "../services/verificationLearningService.js";

const router = Router();

router.get("/calibration", async (req, res) => {
  try {
    const data = await getCalibrationMetrics();
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get("/reviews", async (req, res) => {
  try {
    const data = await listPostIncidentReviews(req.query.incidentId || null);
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post("/reviews", async (req, res) => {
  try {
    const incidentId = req.body?.incidentId;
    if (!incidentId) {
      return res.status(400).json({ success: false, message: "incidentId is required" });
    }
    const actor = String(req.headers["x-operator-actor"] || req.body?.actor || "sre-operator");
    const data = await generatePostIncidentReview(incidentId, actor);
    return res.status(201).json({ success: true, data });
  } catch (err) {
    const code = err.message.includes("not found") ? 404 : 400;
    return res.status(code).json({ success: false, message: err.message });
  }
});

router.get("/corrections", async (req, res) => {
  try {
    const data = await listOperatorCorrections(req.query.incidentId || null);
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post("/corrections", async (req, res) => {
  try {
    const actor = String(req.headers["x-operator-actor"] || req.body?.actor || "sre-operator");
    const data = await recordOperatorCorrection({
      incidentId: req.body?.incidentId,
      fieldCorrected: req.body?.fieldCorrected,
      originalValue: req.body?.originalValue || "",
      correctedValue: req.body?.correctedValue,
      rationale: req.body?.rationale,
      actor,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

export default router;
