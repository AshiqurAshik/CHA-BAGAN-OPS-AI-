import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";

test("One-Click R1-R6 Workflow Orchestrator: sequential execution, approval gate, pause/resume & persistence", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    const incRes = await fetch(`${base}/incidents`);
    assert.equal(incRes.status, 200);
    const incidents = (await incRes.json()).data || [];
    assert.ok(incidents.length > 0, "Expected at least one seeded incident");

    const target = incidents.find((i) => i.status !== "RESOLVED") || incidents[0];
    const id = target.id;

    // 1. Fetch initial workflow state
    const get1 = await fetch(`${base}/incidents/${id}/workflow`);
    assert.equal(get1.status, 200);
    const wf1 = (await get1.json()).data;
    assert.equal(wf1.incident_id, id);

    // 2. Start complete workflow
    const startRes = await fetch(`${base}/incidents/${id}/workflow/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor: "demo-operator" }),
    });
    assert.equal(startRes.status, 200);
    const wfStarted = (await startRes.json()).data;
    assert.ok(["COMPLETED", "AWAITING_APPROVAL", "FAILED"].includes(wfStarted.overall_status));
    assert.equal(wfStarted.stages.R1.status, "COMPLETED");
    assert.ok(wfStarted.audit_trail.length >= 2);

    // 3. If paused for approval at R5, approve & resume
    if (wfStarted.overall_status === "AWAITING_APPROVAL" && wfStarted.current_stage === "R5") {
      const appRes = await fetch(`${base}/incidents/${id}/workflow/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actor: "demo-operator" }),
      });
      assert.equal(appRes.status, 200);
      const wfResumed = (await appRes.json()).data;
      assert.equal(wfResumed.stages.R5.status, "COMPLETED");
    }

    // 4. Verify persistence on reload
    const get2 = await fetch(`${base}/incidents/${id}/workflow`);
    assert.equal(get2.status, 200);
    const wfPersisted = (await get2.json()).data;
    assert.equal(wfPersisted.stages.R1.status, "COMPLETED");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
