import "dotenv/config";
import { sql } from "./neon.js";
import { ensureR9Schema } from "../services/r9Schema.js";

const DEMO_INCIDENT_TITLE = "Elevated 503 & connection-pool spike on payments-api (DEMO)";
const DEMO_TRACE_ID = "tr-r9demo-payments-001";
const DEMO_REQ_BASE = "REQ-R9DEMO-100";

export async function seedR9DemoDataset() {
  await ensureR9Schema();

  // Resolve existing monitored service IDs dynamically from services table (never guessed)
  const svcRows = await sql.query(
    `SELECT id, service_name FROM services WHERE service_name IN ('payments-api', 'gateway-edge', 'ledger-service')`
  );
  const svcMap = new Map(svcRows.map((s) => [s.service_name, s.id]));
  const paymentsId = svcMap.get("payments-api");
  const gatewayId = svcMap.get("gateway-edge");
  const ledgerId = svcMap.get("ledger-service");
  if (!paymentsId || !gatewayId || !ledgerId) {
    throw new Error("Required services (payments-api, gateway-edge, ledger-service) missing from DB");
  }

  // Record LIVE baseline counts BEFORE seeding DEMO dataset to prove zero LIVE mutation
  const liveBefore = {
    metric_series: (await sql.query(`SELECT COUNT(*)::int AS c FROM metric_series WHERE labels->>'scenario_id' = 'LIVE'`))[0].c,
    log_lines: (await sql.query(`SELECT COUNT(*)::int AS c FROM log_lines WHERE scenario_id = 'LIVE'`))[0].c,
    trace_spans: (await sql.query(`SELECT COUNT(*)::int AS c FROM trace_spans WHERE scenario_id = 'LIVE'`))[0].c,
    request_observations: (await sql.query(`SELECT COUNT(*)::int AS c FROM request_observations WHERE scenario_id = 'LIVE'`))[0].c,
    config_revisions: (await sql.query(`SELECT COUNT(*)::int AS c FROM config_revisions WHERE scenario_id = 'LIVE'`))[0].c,
  };

  // Reuse or create ONE dedicated DEMO incident involving payments-api (never touch existing incidents/history)
  let existingInc = await sql.query(
    `SELECT * FROM incidents WHERE title = $1 AND service_id = $2 LIMIT 1`,
    [DEMO_INCIDENT_TITLE, paymentsId]
  );

  // Use a base incident timestamp 2 hours before NOW() so config_revisions precede incident cleanly
  // while remaining >90m older than R5's 30-minute human recency guard
  const baseMs = Math.floor((Date.now() - 120 * 60000) / 60000) * 60000;
  const tMinus90m = new Date(baseMs - 90 * 60000).toISOString();
  const tMinus15m = new Date(baseMs - 15 * 60000).toISOString();
  const tMinus2m = new Date(baseMs - 2 * 60000).toISOString();
  const tMinus1m = new Date(baseMs - 60000).toISOString();
  const tMinus50s = new Date(baseMs - 50000).toISOString();
  const tMinus45s = new Date(baseMs - 45000).toISOString();
  const tMinus40s = new Date(baseMs - 40000).toISOString();
  const tMinus30s = new Date(baseMs - 30000).toISOString();
  const tMinus20s = new Date(baseMs - 20000).toISOString();
  const tZero = new Date(baseMs).toISOString();
  const tPlus4m = new Date(baseMs + 4 * 60000).toISOString();
  const tPlus5m = new Date(baseMs + 5 * 60000).toISOString();

  let incidentId;
  let incidentReused = false;
  if (existingInc.length > 0) {
    incidentId = existingInc[0].id;
    incidentReused = true;
  } else {
    const [created] = await sql.query(
      `INSERT INTO incidents (
         service_id, title, summary, severity, severity_reason, status,
         attributed_cause, blast_radius, detected_at
       ) VALUES (
         $1, $2,
         'DEMO R9 dataset: elevated 503s and latency queueing across gateway-edge -> payments-api -> ledger-service.',
         'SEV-2',
         'DEMO burn rate elevated across payments-api charge route with correlated trace & pool config change.',
         'VERIFYING',
         $3::jsonb,
         $4::jsonb,
         $5
       ) RETURNING id, incident_code`,
      [
        paymentsId,
        DEMO_INCIDENT_TITLE,
        JSON.stringify({
          scenario_id: "DEMO",
          investigation_status: "ATTRIBUTED",
          type: "connection_pool_overflow",
          detail: "DestinationRule payments-pool max_connections reduced from 200 to 20",
        }),
        JSON.stringify({
          scenario_id: "DEMO",
          services: ["payments-api"],
          routes: ["/v1/payments/charge"],
        }),
        tZero,
      ]
    );
    incidentId = created.id;
  }

  // 1. 3 Connected DEMO Metric Records (`metric_series` ON CONFLICT idempotent)
  const metricPayloads = [
    {
      name: "http_server_requests_total",
      val: 100,
      win: tMinus2m,
      labels: {
        service_id: paymentsId,
        service_name: "payments-api",
        scenario_id: "DEMO",
        instance_id: "r9-demo-pod-1",
        trace_id: DEMO_TRACE_ID,
        x_request_id: DEMO_REQ_BASE,
        identity_resolved: true,
      },
    },
    {
      name: "http_server_errors_total",
      val: 14,
      win: tMinus1m,
      labels: {
        service_id: paymentsId,
        service_name: "payments-api",
        scenario_id: "DEMO",
        instance_id: "r9-demo-pod-1",
        trace_id: DEMO_TRACE_ID,
        x_request_id: DEMO_REQ_BASE,
        identity_resolved: true,
      },
    },
    {
      name: "http_server_duration_p95",
      val: 485,
      win: tZero,
      labels: {
        service_id: paymentsId,
        service_name: "payments-api",
        scenario_id: "DEMO",
        instance_id: "r9-demo-pod-1",
        unit: "ms",
        trace_id: DEMO_TRACE_ID,
        identity_resolved: true,
      },
    },
  ];
  for (const m of metricPayloads) {
    await sql.query(
      `INSERT INTO metric_series (metric_name, value, labels, window_start, window_end)
       VALUES ($1, $2, $3::jsonb, $4, $4)
       ON CONFLICT (metric_name, window_start, window_end, labels)
       DO UPDATE SET value = EXCLUDED.value`,
      [m.name, m.val, JSON.stringify(m.labels), m.win]
    );
  }

  // 2. 3 Connected DEMO Trace Spans (`trace_spans` ON CONFLICT idempotent)
  const spanPayloads = [
    {
      span_id: "span-r9demo-gw",
      parent_span_id: null,
      svc_name: "gateway-edge",
      svc_id: gatewayId,
      kind: "SERVER",
      status: "ERROR",
      attrs: {
        "http.method": "POST",
        "http.route": "/v1/payments/charge",
        "http.status_code": 503,
        "x-request-id": DEMO_REQ_BASE,
        duration_ms: 510,
        timestamp: tMinus30s,
      },
    },
    {
      span_id: "span-r9demo-pay",
      parent_span_id: "span-r9demo-gw",
      svc_name: "payments-api",
      svc_id: paymentsId,
      kind: "SERVER",
      status: "ERROR",
      attrs: {
        "http.method": "POST",
        "http.route": "/v1/payments/charge",
        "http.status_code": 503,
        "x-request-id": DEMO_REQ_BASE,
        duration_ms: 485,
        timestamp: tMinus30s,
      },
    },
    {
      span_id: "span-r9demo-ldg",
      parent_span_id: "span-r9demo-pay",
      svc_name: "ledger-service",
      svc_id: ledgerId,
      kind: "CLIENT",
      status: "ERROR",
      attrs: {
        "peer.service": "ledger-service",
        operation: "POST /ledger/commit",
        pool: "exhausted",
        "x-request-id": DEMO_REQ_BASE,
        duration_ms: 440,
        timestamp: tMinus20s,
      },
    },
  ];
  for (const sp of spanPayloads) {
    await sql.query(
      `INSERT INTO trace_spans (scenario_id, trace_id, span_id, parent_span_id, service_name, service_id, span_kind, status_code, attributes)
       VALUES ('DEMO', $1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (scenario_id, trace_id, span_id) DO NOTHING`,
      [DEMO_TRACE_ID, sp.span_id, sp.parent_span_id, sp.svc_name, sp.svc_id, sp.kind, sp.status, JSON.stringify(sp.attrs)]
    );
  }

  // 3. 3 DEMO Log Records (2 linked with trace_id, 1 intentionally WITHOUT trace_id for gap demo)
  const logPayloads = [
    {
      ts: tMinus30s,
      svc_name: "payments-api",
      svc_id: paymentsId,
      level: "ERROR",
      msg: `[r9demo][x-request-id=${DEMO_REQ_BASE}] upstream_reset_before_response_started: payments-pool max_connections=20 exhausted`,
      trace_id: DEMO_TRACE_ID,
    },
    {
      ts: tMinus20s,
      svc_name: "ledger-service",
      svc_id: ledgerId,
      level: "ERROR",
      msg: `[r9demo][x-request-id=${DEMO_REQ_BASE}] ledger commit connection acquire timeout after 440ms`,
      trace_id: DEMO_TRACE_ID,
    },
    {
      ts: tMinus45s,
      svc_name: "payments-api",
      svc_id: paymentsId,
      level: "WARN",
      msg: "[r9demo] Retry queue high-watermark warning (intentional missing trace_id gap)",
      trace_id: null,
    },
  ];
  for (const lg of logPayloads) {
    const dup = await sql.query(
      `SELECT id FROM log_lines WHERE scenario_id = 'DEMO' AND service_name = $1 AND message = $2 LIMIT 1`,
      [lg.svc_name, lg.msg]
    );
    if (dup.length === 0) {
      await sql.query(
        `INSERT INTO log_lines (scenario_id, logged_at, service_name, service_id, level, message, trace_id)
         VALUES ('DEMO', $1, $2, $3, $4, $5, $6)`,
        [lg.ts, lg.svc_name, lg.svc_id, lg.level, lg.msg, lg.trace_id]
      );
    }
  }

  // 4. 5 DEMO Request Observations (with logical request retries grouped via x-request-id)
  const reqPayloads = [
    { req_id: DEMO_REQ_BASE, route: "/v1/payments/charge", outcome: "error", attempt: 1, lat: 485, ts: tMinus1m },
    { req_id: `${DEMO_REQ_BASE}-attempt-2`, route: "/v1/payments/charge", outcome: "error", attempt: 2, lat: 490, ts: tMinus50s },
    { req_id: `${DEMO_REQ_BASE}-attempt-3`, route: "/v1/payments/charge", outcome: "error", attempt: 3, lat: 510, ts: tMinus40s },
    { req_id: "REQ-R9DEMO-101", route: "/v1/payments/charge", outcome: "error", attempt: 1, lat: 460, ts: tMinus30s },
    { req_id: "REQ-R9DEMO-102", route: "/v1/payments/health", outcome: "success", attempt: 1, lat: 92, ts: tMinus20s },
  ];
  for (const rq of reqPayloads) {
    await sql.query(
      `INSERT INTO request_observations (
         scenario_id, request_id, service_id, route, outcome, attempt_number, is_canary, mesh_rejected, latency_ms, observed_at
       ) VALUES ('DEMO', $1, $2, $3, $4, $5, FALSE, FALSE, $6, $7)
       ON CONFLICT (scenario_id, request_id) DO NOTHING`,
      [rq.req_id, paymentsId, rq.route, rq.outcome, rq.attempt, rq.lat, rq.ts]
    );
  }

  // 5. 2 DEMO Configuration Revisions (older than 30m so R5 guard is unaffected, within 180m R9 pre-incident window)
  const cfgPayloads = [
    {
      path: "mesh/payments-pool.yaml",
      kind: "DestinationRule",
      obj: "payments-pool",
      field: "max_connections",
      prev: "200",
      curr: "20",
      sha: "r9demo-sha-001",
      ts: tMinus15m,
      msg: "Tightened payments connection pool before spike",
    },
    {
      path: "mesh/gateway-edge.yaml",
      kind: "VirtualService",
      obj: "gateway-edge",
      field: "timeout",
      prev: "10s",
      curr: "5s",
      sha: "r9demo-sha-002",
      ts: tMinus90m,
      msg: "Adjusted gateway timeout baseline",
    },
  ];
  for (const cfg of cfgPayloads) {
    const dup = await sql.query(
      `SELECT id FROM config_revisions WHERE scenario_id = 'DEMO' AND commit_sha = $1 LIMIT 1`,
      [cfg.sha]
    );
    if (dup.length === 0) {
      await sql.query(
        `INSERT INTO config_revisions (
           scenario_id, repository, path, object_kind, object_name, field, previous_value, current_value,
           commit_sha, author, committed_at, message, is_emergency
         ) VALUES ('DEMO', 'cha-bagan/mesh-config', $1, $2, $3, $4, $5, $6, $7, 'sre-demo@cha-bagan.local', $8, $9, FALSE)`,
        [cfg.path, cfg.kind, cfg.obj, cfg.field, cfg.prev, cfg.curr, cfg.sha, cfg.ts, cfg.msg]
      );
    }
  }

  // 6. 2 Remediation-related records for this DEMO incident (`remediation_plans`)
  const existingPlans = await sql.query(`SELECT COUNT(*)::int AS cnt FROM remediation_plans WHERE incident_id = $1`, [incidentId]);
  if (existingPlans[0].cnt === 0) {
    await sql.query(
      `INSERT INTO remediation_plans (incident_id, actions, ladder_level, idempotency_class, reversibility_class, blast_radius, requires_approval, approval_state, created_at)
       VALUES
         ($1, $2::jsonb, 3, 'IDEMPOTENT', 'REVERSIBLE', '{"level":"MEDIUM"}'::jsonb, TRUE, 'REJECTED', $3),
         ($1, $4::jsonb, 5, 'IDEMPOTENT', 'REVERSIBLE', '{"level":"MEDIUM"}'::jsonb, TRUE, 'APPROVED', $5)`,
      [
        incidentId,
        JSON.stringify({ recommended: { action_name: "Circuit-Break", target: "payments-pool", reason: "Initial rejected throttling draft" } }),
        tPlus4m,
        JSON.stringify({ recommended: { action_name: "Roll Back", target: "payments-pool", action_type: "CLUSTER_ACTION", reason: "Restore payments-pool max_connections=200" } }),
        tPlus4m,
      ]
    );
  }

  // 7. 2 History Events for this DEMO incident (`history_events`)
  const existingHist = await sql.query(`SELECT COUNT(*)::int AS cnt FROM history_events WHERE incident_id = $1 AND event_type IN ('r4_plan_generated', 'action_executed')`, [incidentId]);
  if (existingHist[0].cnt < 2) {
    await sql.query(
      `INSERT INTO history_events (incident_id, service_id, event_type, actor, summary, metadata, created_at)
       VALUES
         ($1, $2, 'r4_plan_generated', 'r4-recovery-planner', 'Generated Roll Back plan for payments-pool', $3::jsonb, $4),
         ($1, $2, 'action_executed', 'sre-operator', 'Executed roll_back on payments-pool (20 -> 200)', $5::jsonb, $6)`,
      [
        incidentId,
        paymentsId,
        JSON.stringify({ scenario_id: "DEMO", action_name: "Roll Back", target: "payments-pool", trace_id: DEMO_TRACE_ID }),
        tPlus4m,
        JSON.stringify({ scenario_id: "DEMO", action: "roll_back", target: "payments-pool", trace_id: DEMO_TRACE_ID, x_request_id: DEMO_REQ_BASE, before: { value: 20 }, after: { value: 200 } }),
        tPlus5m,
      ]
    );
  }

  // Verify LIVE counts remain completely untouched
  const liveAfter = {
    metric_series: (await sql.query(`SELECT COUNT(*)::int AS c FROM metric_series WHERE labels->>'scenario_id' = 'LIVE'`))[0].c,
    log_lines: (await sql.query(`SELECT COUNT(*)::int AS c FROM log_lines WHERE scenario_id = 'LIVE'`))[0].c,
    trace_spans: (await sql.query(`SELECT COUNT(*)::int AS c FROM trace_spans WHERE scenario_id = 'LIVE'`))[0].c,
    request_observations: (await sql.query(`SELECT COUNT(*)::int AS c FROM request_observations WHERE scenario_id = 'LIVE'`))[0].c,
    config_revisions: (await sql.query(`SELECT COUNT(*)::int AS c FROM config_revisions WHERE scenario_id = 'LIVE'`))[0].c,
  };

  return {
    demo_incident_id: incidentId,
    incident_reused: incidentReused,
    trace_id: DEMO_TRACE_ID,
    request_id: DEMO_REQ_BASE,
    live_before: liveBefore,
    live_after: liveAfter,
    live_unchanged: JSON.stringify(liveBefore) === JSON.stringify(liveAfter),
  };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("seed_r9_demo_dataset.mjs")) {
  seedR9DemoDataset()
    .then((res) => {
      console.log("R9_DEMO_SEED_OK", JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error("R9_DEMO_SEED_FAILED:", err);
      process.exit(1);
    });
}
