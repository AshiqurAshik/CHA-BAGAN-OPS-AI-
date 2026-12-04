-- =====================================================================
-- CHA-BAGAN OPS AI | Database setup v3 (spec Section 10 er shob record)
-- Run in Neon SQL Editor, database: cha_bagan_ops
--
-- v2 theke notun: 6 ta table add hoyeche
--   metric_series, log_lines, trace_spans,
--   config_revisions, remediation_plans, history_events
-- Purano 5 ta table ager moto-i ache (change nai).
--
-- Reset ta default e comment kora. Notun table gulo CREATE IF NOT EXISTS,
-- tai reset charao chalano jay, purano data thakbe.
-- =====================================================================

-- ---------------------------------------------------------------
-- PART 0: RESET (DANGER - shob muche dey. Dorkar hole comment tulo)
-- ---------------------------------------------------------------
-- DROP TABLE IF EXISTS history_events, remediation_plans, config_revisions,
--                      trace_spans, log_lines, metric_series,
--                      request_observations, incidents, slo_configs,
--                      service_observations, services CASCADE;
-- DROP SEQUENCE IF EXISTS incident_code_seq;

-- ---------------------------------------------------------------
-- PART 1: SCHEMA
-- ---------------------------------------------------------------

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Table 1: services (service directory, Section 3)
CREATE TABLE IF NOT EXISTS services (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_name  VARCHAR(100) NOT NULL UNIQUE,
  service_type  VARCHAR(30)  NOT NULL
                CHECK (service_type IN ('Gateway', 'API', 'Dependency', 'Internal')),
  description   TEXT,
  is_monitored  BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Table 2: service_observations (dashboard health snapshots)
CREATE TABLE IF NOT EXISTS service_observations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id    UUID          NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  status        VARCHAR(20)   NOT NULL
                CHECK (status IN ('healthy', 'degraded', 'critical')),
  request_rate  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (request_rate >= 0),
  error_rate    NUMERIC(6,3)  NOT NULL DEFAULT 0 CHECK (error_rate BETWEEN 0 AND 100),
  latency_p95   NUMERIC(10,2) CHECK (latency_p95 IS NULL OR latency_p95 >= 0),
  observed_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- Table 3: slo_configs (spec: Service level objective)
-- spec fields: service, objective, window_days, exclusions, page_burn_rate, page_windows
CREATE TABLE IF NOT EXISTS slo_configs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id      UUID         NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  objective       NUMERIC(6,3) NOT NULL CHECK (objective > 0 AND objective < 100),
  window_days     INTEGER      NOT NULL DEFAULT 30 CHECK (window_days > 0),
  exclusions      JSONB        NOT NULL DEFAULT
    '[{"id":"canary","label":"rollout = canary","enabled":true},
      {"id":"rate_limited","label":"rejected by local limiter","enabled":true},
      {"id":"retry_of_fail","label":"retry of failed request","enabled":true}]'::jsonb,
  page_burn_rate  NUMERIC(6,2) NOT NULL DEFAULT 14.4 CHECK (page_burn_rate > 0),
  page_windows    JSONB        NOT NULL DEFAULT '{"long":"1h","short":"5m"}'::jsonb,
  ladder          JSONB        NOT NULL DEFAULT
    '[{"tier":1,"long":"1h","short":"5m","factor":14.4},
      {"tier":2,"long":"6h","short":"30m","factor":6},
      {"tier":3,"long":"1d","short":"2h","factor":3},
      {"tier":4,"long":"3d","short":"6h","factor":1}]'::jsonb,
  is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_slo_configs_one_active_per_service
  ON slo_configs (service_id) WHERE is_active;

DROP TRIGGER IF EXISTS trg_slo_configs_updated_at ON slo_configs;
CREATE TRIGGER trg_slo_configs_updated_at
  BEFORE UPDATE ON slo_configs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Table 4: incidents (spec: Incident)
-- spec fields: summary, severity, severity_reason, status, attributed_cause,
--              blast_radius, error_budget_consumed, error_budget_remaining
-- status = Section 9 lifecycle
CREATE SEQUENCE IF NOT EXISTS incident_code_seq START 1;

CREATE TABLE IF NOT EXISTS incidents (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_code           VARCHAR(20) NOT NULL UNIQUE
    DEFAULT ('INC-' || LPAD(nextval('incident_code_seq')::TEXT, 3, '0')),
  service_id              UUID        NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  title                   VARCHAR(200) NOT NULL,
  summary                 TEXT,
  severity                VARCHAR(20) NOT NULL
    CHECK (severity IN ('SEV-1', 'SEV-2', 'SEV-3', 'UNATTRIBUTED')),
  severity_reason         TEXT,
  status                  VARCHAR(30) NOT NULL DEFAULT 'DETECTED'
    CHECK (status IN ('DETECTED', 'ATTRIBUTING', 'ATTRIBUTED', 'NEEDS_REVIEW',
                      'PLANNING', 'AWAITING_APPROVAL', 'EXECUTING',
                      'VERIFYING', 'RESOLVED', 'ESCALATED')),
  attributed_cause        JSONB,
  blast_radius            JSONB,
  error_budget_consumed   NUMERIC(8,4) CHECK (error_budget_consumed IS NULL OR error_budget_consumed >= 0),
  error_budget_remaining  NUMERIC(8,4),
  detected_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at             TIMESTAMPTZ,
  CHECK (resolved_at IS NULL OR resolved_at >= detected_at),
  CHECK (status <> 'RESOLVED' OR resolved_at IS NOT NULL)
);

-- Table 5: request_observations (spec: Request observation, same as fixtures)
-- spec fields: id, timestamp, route, service, outcome, attempt_number,
--              is_canary, mesh_rejected, latency_ms
-- scenario_id: A-H fixture gulo alada rakhar jonno ('LIVE' = normal data)
CREATE TABLE IF NOT EXISTS request_observations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id     VARCHAR(20)  NOT NULL DEFAULT 'LIVE',
  request_id      VARCHAR(100) NOT NULL,
  service_id      UUID         NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  route           VARCHAR(200) NOT NULL,
  outcome         VARCHAR(20)  NOT NULL,
  attempt_number  INTEGER      NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  is_canary       BOOLEAN      NOT NULL DEFAULT FALSE,
  mesh_rejected   BOOLEAN      NOT NULL DEFAULT FALSE,
  latency_ms      INTEGER      CHECK (latency_ms IS NULL OR latency_ms >= 0),
  observed_at     TIMESTAMPTZ  NOT NULL,
  UNIQUE (scenario_id, request_id)
);

-- ---------------------------------------------------------------
-- NOTUN TABLE (spec Section 10)
-- Note: log/trace/config e service_name raw text hishebe rakha hoyeche,
-- ar service_id nullable. Spec bole: unknown identifier chupchap valid
-- service e convert kora jabe na. Tai unknown name dhukleo reject hobe na,
-- kintu service_id NULL thakbe (kono guess kora hobe na).
-- ---------------------------------------------------------------

-- Table 6: metric_series (spec: Metric series)
-- spec fields: id, name, labels, window_start, window_end, value
CREATE TABLE IF NOT EXISTS metric_series (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id   VARCHAR(20)   NOT NULL DEFAULT 'LIVE',
  name          VARCHAR(200)  NOT NULL,
  labels        JSONB         NOT NULL DEFAULT '{}'::jsonb,
  window_start  TIMESTAMPTZ   NOT NULL,
  window_end    TIMESTAMPTZ   NOT NULL,
  value         NUMERIC(20,6) NOT NULL,
  CHECK (window_end >= window_start)
);

-- Table 7: log_lines (spec: Log line)
-- spec fields: id, timestamp, service, level, message, trace_id
CREATE TABLE IF NOT EXISTS log_lines (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id   VARCHAR(20)  NOT NULL DEFAULT 'LIVE',
  logged_at     TIMESTAMPTZ  NOT NULL,
  service_name  VARCHAR(100) NOT NULL,
  service_id    UUID REFERENCES services(id) ON DELETE SET NULL,
  level         VARCHAR(20)  NOT NULL,
  message       TEXT         NOT NULL,
  trace_id      VARCHAR(64)
);

-- Table 8: trace_spans (spec: Trace span)
-- spec fields: trace_id, span_id, parent_span_id, service, span_kind,
--              status_code, attributes
CREATE TABLE IF NOT EXISTS trace_spans (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id     VARCHAR(20)  NOT NULL DEFAULT 'LIVE',
  trace_id        VARCHAR(64)  NOT NULL,
  span_id         VARCHAR(64)  NOT NULL,
  parent_span_id  VARCHAR(64),
  service_name    VARCHAR(100) NOT NULL,
  service_id      UUID REFERENCES services(id) ON DELETE SET NULL,
  span_kind       VARCHAR(30),
  status_code     VARCHAR(30),
  attributes      JSONB        NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (scenario_id, trace_id, span_id)
);

-- Table 9: config_revisions (spec: Configuration revision)
-- spec fields: id, repository, path, object_kind, object_name, field,
--              previous_value, current_value, commit_sha, author,
--              committed_at, message, is_emergency
CREATE TABLE IF NOT EXISTS config_revisions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id     VARCHAR(20)  NOT NULL DEFAULT 'LIVE',
  repository      VARCHAR(200) NOT NULL,
  path            VARCHAR(500) NOT NULL,
  object_kind     VARCHAR(100) NOT NULL,
  object_name     VARCHAR(200) NOT NULL,
  field           VARCHAR(200) NOT NULL,
  previous_value  TEXT,
  current_value   TEXT,
  commit_sha      VARCHAR(64)  NOT NULL,
  author          VARCHAR(200),
  committed_at    TIMESTAMPTZ  NOT NULL,
  message         TEXT,
  is_emergency    BOOLEAN      NOT NULL DEFAULT FALSE
);

-- Table 10: remediation_plans (spec: Remediation plan)
-- spec fields: id, incident_id, actions, ladder_level, idempotency_class,
--              reversibility_class, blast_radius, requires_approval, approval_state
CREATE TABLE IF NOT EXISTS remediation_plans (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id          UUID        NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  actions              JSONB       NOT NULL DEFAULT '[]'::jsonb,
  ladder_level         INTEGER     CHECK (ladder_level IS NULL OR ladder_level >= 0),
  idempotency_class    VARCHAR(30),
  reversibility_class  VARCHAR(30),
  blast_radius         JSONB,
  requires_approval    BOOLEAN     NOT NULL DEFAULT TRUE,
  approval_state       VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (approval_state IN ('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED')),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_remediation_plans_updated_at ON remediation_plans;
CREATE TRIGGER trg_remediation_plans_updated_at
  BEFORE UPDATE ON remediation_plans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Table 11: history_events (R1-R7 unified incident & service audit log)
CREATE TABLE IF NOT EXISTS history_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id  UUID REFERENCES incidents(id) ON DELETE SET NULL,
  service_id   UUID REFERENCES services(id) ON DELETE SET NULL,
  event_type   VARCHAR(64) NOT NULL,
  actor        VARCHAR(120) NOT NULL DEFAULT 'r1-slo-engine',
  summary      TEXT NOT NULL,
  metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------
-- PART 2: INDEXES
-- ---------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_service_obs_service_time
  ON service_observations (service_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_incidents_service_id ON incidents (service_id);
CREATE INDEX IF NOT EXISTS idx_incidents_status     ON incidents (status);
CREATE INDEX IF NOT EXISTS idx_incidents_detected   ON incidents (detected_at DESC);

CREATE INDEX IF NOT EXISTS idx_request_obs_service_time
  ON request_observations (service_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_request_obs_scenario_time
  ON request_observations (scenario_id, observed_at);

CREATE INDEX IF NOT EXISTS idx_metric_series_name_time
  ON metric_series (name, window_start);
CREATE INDEX IF NOT EXISTS idx_metric_series_scenario
  ON metric_series (scenario_id);

CREATE INDEX IF NOT EXISTS idx_log_lines_service_time
  ON log_lines (service_name, logged_at);
CREATE INDEX IF NOT EXISTS idx_log_lines_trace
  ON log_lines (trace_id) WHERE trace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_log_lines_scenario
  ON log_lines (scenario_id);

CREATE INDEX IF NOT EXISTS idx_trace_spans_trace
  ON trace_spans (trace_id);
CREATE INDEX IF NOT EXISTS idx_trace_spans_service
  ON trace_spans (service_name);

CREATE INDEX IF NOT EXISTS idx_config_rev_object_time
  ON config_revisions (object_kind, object_name, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_config_rev_commit
  ON config_revisions (commit_sha);

CREATE INDEX IF NOT EXISTS idx_remediation_incident
  ON remediation_plans (incident_id);

CREATE INDEX IF NOT EXISTS idx_history_incident_time
  ON history_events (incident_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_history_event_type_time
  ON history_events (event_type, created_at DESC);

-- ---------------------------------------------------------------
-- PART 3: SEED DATA (demo, fictional)
-- ---------------------------------------------------------------

-- 3.1 services
INSERT INTO services (service_name, service_type, description) VALUES
  ('gateway-edge',         'Gateway',    'Edge gateway. User-visible SLI is measured here.'),
  ('payments-api',         'API',        'Customer-facing payments API.'),
  ('ledger-service',       'Dependency', 'Double-entry ledger core, behind payments-api.'),
  ('kyc-service',          'Dependency', 'Identity and KYC checks before authorisation.'),
  ('fx-rates-service',     'Dependency', 'FX rates service on the edge request path.'),
  ('settlement-service',   'Internal',   'Batch settlement. Off the edge request path.'),
  ('notification-service', 'Internal',   'SMS and push fan-out. Off the edge request path.')
ON CONFLICT (service_name) DO NOTHING;

-- 3.2 default SLO (99.9%, 30 days) for edge-path services only
INSERT INTO slo_configs (service_id, objective, window_days)
SELECT id, 99.9, 30
FROM services
WHERE service_name IN ('gateway-edge', 'payments-api', 'ledger-service',
                       'kyc-service', 'fx-rates-service')
ON CONFLICT DO NOTHING;

-- 3.3 sample service observations
INSERT INTO service_observations (service_id, status, request_rate, error_rate, latency_p95, observed_at)
SELECT s.id, v.status, v.rps, v.err, v.p95, NOW()
FROM (VALUES
  ('gateway-edge',         'healthy',  100.00,  0.700, 210.00),
  ('payments-api',         'degraded', 100.00, 14.200, 380.00),
  ('ledger-service',       'healthy',  100.00,  0.100, 120.00),
  ('kyc-service',          'healthy',   95.00,  0.050,  90.00),
  ('fx-rates-service',     'healthy',   80.00,  0.020,  45.00),
  ('settlement-service',   'healthy',    2.00,  0.000, 600.00),
  ('notification-service', 'healthy',   15.00,  0.300, 250.00)
) AS v(name, status, rps, err, p95)
JOIN services s ON s.service_name = v.name
WHERE NOT EXISTS (SELECT 1 FROM service_observations);

-- 3.4 sample incidents
INSERT INTO incidents
  (service_id, title, summary, severity, severity_reason, status,
   attributed_cause, blast_radius, error_budget_consumed, error_budget_remaining,
   detected_at, resolved_at)
SELECT s.id, v.title, v.summary, v.sev, v.sev_reason, v.st,
       v.cause, v.blast, v.consumed, v.remaining, v.det, v.res
FROM (VALUES
  ('payments-api',
   'Elevated 503 rate on payments-api',
   'Demo seed: error rate 14.2% observed. Cause not yet attributed.',
   'SEV-1',
   'Demo seed: burn rate 142x is above the 14.4x page threshold',
   'ATTRIBUTING',
   NULL::jsonb,
   '{"services":["payments-api"],"routes":["/v1/payments/charge"]}'::jsonb,
   1.6400::numeric, 98.3600::numeric,
   NOW() - INTERVAL '10 minutes', NULL::timestamptz),
  ('payments-api',
   'Single pod in CrashLoopBackOff',
   'Demo seed: 1 of 6 replicas crashed, 5 healthy. No user-visible budget burn.',
   'SEV-2',
   'Demo seed: confined to a single pod, user-visible SLI unaffected',
   'RESOLVED',
   NULL::jsonb,
   '{"services":["payments-api"],"pod":"payments-api-pod-3"}'::jsonb,
   0.0000::numeric, 100.0000::numeric,
   NOW() - INTERVAL '2 days',
   NOW() - INTERVAL '2 days' + INTERVAL '25 minutes')
) AS v(svc, title, summary, sev, sev_reason, st, cause, blast, consumed, remaining, det, res)
JOIN services s ON s.service_name = v.svc
WHERE NOT EXISTS (SELECT 1 FROM incidents);

-- 3.5 sample request observations: 100 rows (test only)
-- Asol fixture (30,000 row per scenario) pore import script diye dhukabo.
INSERT INTO request_observations
  (scenario_id, request_id, service_id, route, outcome, attempt_number,
   is_canary, mesh_rejected, latency_ms, observed_at)
SELECT
  'DEMO',
  'REQ-' || LPAD(g::TEXT, 5, '0'),
  s.id,
  '/v1/payments/charge',
  CASE WHEN g % 10 = 0 THEN 'error' ELSE 'success' END,
  CASE WHEN g % 13 = 0 THEN 2 ELSE 1 END,
  (g % 7 = 0),
  (g % 17 = 0),
  40 + (g % 60),
  NOW() - make_interval(secs => g)
FROM generate_series(1, 100) AS g
JOIN services s ON s.service_name = 'payments-api'
WHERE NOT EXISTS (SELECT 1 FROM request_observations);

-- 3.6 sample config_revisions (old timestamps so RECENT_HUMAN_CHANGE does not block live demos)
INSERT INTO config_revisions
  (scenario_id, repository, path, object_kind, object_name, field,
   previous_value, current_value, commit_sha, author, committed_at, message, is_emergency)
SELECT
  'DEMO', 'cha-bagan/mesh-config', v.path, v.kind, v.obj, v.field,
  v.prev, v.curr, v.sha, 'sre-demo-seed@cha-bagan.local', NOW() - INTERVAL '3 days',
  v.msg, FALSE
FROM (VALUES
  ('mesh/payments-pool.yaml',        'DestinationRule', 'payments-pool',        'max_connections', '200',  '20',  'seed-rev-001', 'Demo baseline: reduced pool size'),
  ('mesh/gateway-edge.yaml',         'VirtualService',  'gateway-edge',         'timeout',         '10s',  '5s',  'seed-rev-002', 'Demo baseline: tightened gateway timeout'),
  ('apps/kyc-service.yaml',          'Deployment',      'kyc-service',          'replicas',        '6',    '3',   'seed-rev-003', 'Demo baseline: scaled down replicas'),
  ('mesh/ledger-pool.yaml',          'DestinationRule', 'ledger-pool',          'max_connections', '150',  '15',  'seed-rev-004', 'Demo baseline: ledger pool tuning'),
  ('apps/fx-rates-cache.yaml',       'ConfigMap',       'fx-rates-cache',       'ttl_seconds',     '60',   '5',   'seed-rev-005', 'Demo baseline: reduced cache TTL'),
  ('mesh/notification-limiter.yaml', 'EnvoyFilter',     'notification-limiter', 'rate_limit_rps',  '100',  '10',  'seed-rev-006', 'Demo baseline: tightened rate limit'),
  ('apps/settlement-worker.yaml',    'Deployment',      'settlement-worker',    'replicas',        '4',    '1',   'seed-rev-007', 'Demo baseline: reduced batch workers')
) AS v(path, kind, obj, field, prev, curr, sha, msg)
WHERE NOT EXISTS (SELECT 1 FROM config_revisions);

-- ---------------------------------------------------------------
-- PART 4: VERIFY
-- ---------------------------------------------------------------
SELECT 'services' AS tbl, COUNT(*) FROM services
UNION ALL SELECT 'service_observations', COUNT(*) FROM service_observations
UNION ALL SELECT 'slo_configs',          COUNT(*) FROM slo_configs
UNION ALL SELECT 'incidents',            COUNT(*) FROM incidents
UNION ALL SELECT 'request_observations', COUNT(*) FROM request_observations
UNION ALL SELECT 'metric_series',        COUNT(*) FROM metric_series
UNION ALL SELECT 'log_lines',            COUNT(*) FROM log_lines
UNION ALL SELECT 'trace_spans',          COUNT(*) FROM trace_spans
UNION ALL SELECT 'config_revisions',     COUNT(*) FROM config_revisions
UNION ALL SELECT 'remediation_plans',    COUNT(*) FROM remediation_plans
UNION ALL SELECT 'history_events',       COUNT(*) FROM history_events;

-- ---------------------------------------------------------------
-- PART 5: OPTIONAL sanity checks (alada chalaw, chaile)
-- ---------------------------------------------------------------

-- (a) exclusion count dekhar query (demo data te)
-- SELECT COUNT(*)                                   AS total,
--        COUNT(*) FILTER (WHERE is_canary)          AS canary,
--        COUNT(*) FILTER (WHERE mesh_rejected)      AS rate_limited,
--        COUNT(*) FILTER (WHERE attempt_number > 1) AS retries
-- FROM request_observations WHERE scenario_id = 'DEMO';

-- (b) active incident count (RESOLVED chara shob active)
-- SELECT COUNT(*) AS active_incidents FROM incidents WHERE status <> 'RESOLVED';

-- (c) spec er 9 ta record er shob table ache kina
-- SELECT table_name FROM information_schema.tables
-- WHERE table_schema = 'public' ORDER BY table_name;

-- 9. R1 Metric Series (Calculated SLO/SLI/Burn-Rate Metrics)
CREATE TABLE IF NOT EXISTS metric_series (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  metric_name VARCHAR(120) NOT NULL,
  value NUMERIC(18, 6) NOT NULL,
  labels JSONB NOT NULL DEFAULT '{}'::jsonb,
  window_start TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_metric_series_idempotent
  ON metric_series (metric_name, window_start, window_end, labels);
