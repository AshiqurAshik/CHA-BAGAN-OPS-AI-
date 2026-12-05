import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";
import { validateR1ToR6CommanderOutput } from "../services/r1ToR6OrchestratorService.js";

const DEMO_INCIDENT_ID = "67ec69d9-daef-4e51-bb93-052537b389ed"; // INC-043 (DEMO)

test("R1-R6 Chain: Schema validator rejects unknown evidence IDs and missing stages", () => {
  const missingStages = validateR1ToR6CommanderOutput({ stages: { R1: {} } });
  assert.equal(missingStages.valid, false);

  const badId = validateR1ToR6CommanderOutput(
    {
      stages: {
        R1: {},
        R2: { evidence_ids: { metrics: ["fake-metric"], spans: [], logs: [] } },
        R3: {},
        R4: {},
        R5: {},
        R6: {},
      },
    },
    new Set(["m1"])
  );
  assert.equal(badId.valid, false);
});

test("R1-R6 Chain Integration: POST /api/incidents/:id/r1-r6-chain returns exact R1..R6 schema in DEMO mode", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    const res = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/r1-r6-chain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "DEMO", allowProvisionalPlanning: true }),
    });
    assert.equal(res.status, 200);
    const out = (await res.json()).data;
    assert.equal(out.incident_id, DEMO_INCIDENT_ID);
    assert.ok(out.stages.R1);
    assert.ok(out.stages.R2);
    assert.ok(out.stages.R3);
    assert.ok(out.stages.R4);
    assert.ok(out.stages.R5);
    assert.ok(out.stages.R6);
    assert.ok(Array.isArray(out.history));
    assert.equal(typeof out.untrusted_instruction_detected, "boolean");
    assert.equal(typeof out.narrative, "string");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
