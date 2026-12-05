import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";

test("R12 & R14 Verification & Learning: calibration metrics, post-incident reviews & operator corrections", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    const calRes = await fetch(`${base}/learning/calibration`);
    assert.equal(calRes.status, 200);
    const calData = (await calRes.json()).data;
    assert.ok("total_incidents" in calData);
    assert.ok("attribution_precision_pct" in calData);

    const incRes = await fetch(`${base}/incidents`);
    const incidents = (await incRes.json()).data || [];
    if (incidents.length > 0) {
      const incidentId = incidents[0].id;

      const pirRes = await fetch(`${base}/learning/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ incidentId }),
      });
      assert.equal(pirRes.status, 201);
      const pir = (await pirRes.json()).data;
      assert.equal(pir.incident_id, incidentId);

      const corrRes = await fetch(`${base}/learning/corrections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incidentId,
          fieldCorrected: "root_cause",
          originalValue: "unknown",
          correctedValue: "db_pool_exhaustion",
          rationale: "Confirmed via connection pool metrics",
        }),
      });
      assert.equal(corrRes.status, 201);
      const corr = (await corrRes.json()).data;
      assert.equal(corr.field_corrected, "root_cause");
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
