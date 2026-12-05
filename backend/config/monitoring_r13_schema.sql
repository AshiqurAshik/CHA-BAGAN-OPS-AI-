-- Module 1 (R7 + R8 + R13): Monitoring Configuration & Alert History Migration
-- Safe to run repeatedly; does not duplicate raw metrics, logs, or traces.

CREATE TABLE IF NOT EXISTS monitoring_slo_configs (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_name             VARCHAR(120) NOT NULL UNIQUE,
  availability_target      NUMERIC(6,3) NOT NULL DEFAULT 99.900,
  latency_target_ms        INTEGER      NOT NULL DEFAULT 500,
  latency_compliance_pct   NUMERIC(6,3) NOT NULL DEFAULT 95.000,
  success_rate_target      NUMERIC(6,3) NOT NULL DEFAULT 99.000,
  evaluation_window_days   INTEGER      NOT NULL DEFAULT 30,
  warning_threshold_pct    NUMERIC(6,2) NOT NULL DEFAULT 50.00,
  critical_threshold_pct   NUMERIC(6,2) NOT NULL DEFAULT 0.00,
  successful_status_codes  JSONB        NOT NULL DEFAULT '["2xx","3xx"]'::jsonb,
  updated_by               VARCHAR(120) NOT NULL DEFAULT 'system',
  created_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS monitoring_alerts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dedup_key       VARCHAR(180) NOT NULL,
  service_name    VARCHAR(120) NOT NULL,
  alert_type      VARCHAR(48)  NOT NULL,
  severity        VARCHAR(24)  NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  status          VARCHAR(24)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ACKNOWLEDGED', 'RESOLVED')),
  description     TEXT         NOT NULL,
  metadata        JSONB        NOT NULL DEFAULT '{}'::jsonb,
  acknowledged_by VARCHAR(120),
  acknowledged_at TIMESTAMPTZ,
  resolved_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mon_alerts_status ON monitoring_alerts (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mon_alerts_dedup ON monitoring_alerts (dedup_key, status);
