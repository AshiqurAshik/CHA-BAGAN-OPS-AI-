import { Router } from "express";
import {
  evaluateSlo,
  getConfig,
  listScenarios,
  listServices,
  putConfig,
} from "../controllers/sloController.js";

const router = Router();

router.get("/services", listServices);
router.get("/scenarios", listScenarios);
router.get("/config/:serviceId", getConfig);
router.put("/config/:serviceId", putConfig);
router.get("/evaluate/:serviceId", evaluateSlo);
router.post("/evaluate/:serviceId", evaluateSlo);

export default router;
