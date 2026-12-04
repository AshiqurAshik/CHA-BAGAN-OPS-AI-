import { Router } from "express";
import { sql } from "../config/neon.js";

const router = Router();

router.get("/", async (_req, res) => {
  try {
    const result = await sql`SELECT NOW() AS server_time, current_database() AS database_name`;
    res.json({ success: true, message: "Neon PostgreSQL connection successful", data: result[0] });
  } catch (error) {
    console.error("Neon database check failed:", error.message);
    res.status(500).json({ success: false, message: "Database connection failed" });
  }
});

export default router;
