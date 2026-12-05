import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../app.js";

const DEMO_INCIDENT_ID = "67ec69d9-daef-4e51-bb93-052537b389ed"; // INC-043 (DEMO)

test("R5 DEMO Authorization & Dropdown APIs: scenarios, recovery-plans, demo-operator allowed, unauthorized blocked", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api`;

  try {
    // 1. Scenarios API returns non-empty list including DEMO
    const scenRes = await fetch(`${base}/slo/scenarios`);
    assert.equal(scenRes.status, 200);
    const scenList = (await scenRes.json()).data;
    assert.ok(Array.isArray(scenList) && scenList.length > 0);
    assert.ok(scenList.includes("DEMO"));

    // 2. Recovery plans list API returns plans for DEMO incident
    const plansRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/recovery-plans`);
    assert.equal(plansRes.status, 200);
    const plans = (await plansRes.json()).data;
    assert.ok(Array.isArray(plans) && plans.length > 0);

    const plan = plans[0];

    // 3. Unauthorized actor is still strictly blocked (403)
    const unauthRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan_id: plan.id,
        action_id: "act-test",
        action: "roll_back",
        target: "payments-pool",
        actor: "unauthorized-viewer",
        idempotency_key: `r5-unauth-${Date.now()}`,
      }),
    });
    assert.equal(unauthRes.status, 403);
    const unauthBody = await unauthRes.json();
    assert.equal(unauthBody.error.code, "UNAUTHORIZED_ACTOR");

    // 4. demo-operator passes authorization (never returns 403 UNAUTHORIZED_ACTOR)
    const demoRes = await fetch(`${base}/incidents/${DEMO_INCIDENT_ID}/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan_id: plan.id,
        action_id: "act-test",
        action: "roll_back",
        target: "payments-pool",
        actor: "demo-operator",
        idempotency_key: `r5-demo-op-${Date.now()}`,
      }),
    });
    assert.notEqual(demoRes.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
