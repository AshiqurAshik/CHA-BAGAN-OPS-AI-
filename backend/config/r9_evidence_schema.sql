-- R9: Evidence Correlation & Retrieval Additive Migration
-- Safe to run repeatedly; preserves all existing R1-R8 tables and records.

CREATE TABLE IF NOT EXISTS evidence_records (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id       UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  evidence_type     VARCHAR(40) NOT NULL,
  source_table      VARCHAR(64) NOT NULL,
  source_record_id  VARCHAR(128) NOT NULL,
  service_id        UUID REFERENCES services(id) ON DELETE SET NULL,
  service_name      VARCHAR(120),
  scenario_id       VARCHAR(20) NOT NULL DEFAULT 'LIVE',
  timestamp         TIMESTAMPTZ,
  trace_id          VARCHAR(64),
  request_id        VARCHAR(100),
  normalized_data   JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_status VARCHAR(24) NOT NULL DEFAULT 'VALID'
    CHECK (validation_status IN ('VALID', 'PARTIAL', 'DUPLICATE', 'CONFLICTING', 'STALE', 'UNVERIFIED')),
  relevance_level   VARCHAR(24) NOT NULL DEFAULT 'MEDIUM_RELEVANCE'
    CHECK (relevance_level IN ('HIGH_RELEVANCE', 'MEDIUM_RELEVANCE', 'LOW_RELEVANCE', 'UNRELATED', 'CONFLICTING', 'INSUFFICIENT_DATA')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (incident_id, scenario_id, source_table, source_record_id)
);

CREATE TABLE IF NOT EXISTS evidence_relationships (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id          UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  scenario_id          VARCHAR(20) NOT NULL DEFAULT 'LIVE',
  source_evidence_id   UUID NOT NULL REFERENCES evidence_records(id) ON DELETE CASCADE,
  target_evidence_id   UUID NOT NULL REFERENCES evidence_records(id) ON DELETE CASCADE,
  relationship_type    VARCHAR(48) NOT NULL,
  matching_criteria    JSONB NOT NULL DEFAULT '{}'::jsonb,
  explanation          TEXT NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (incident_id, scenario_id, source_evidence_id, target_evidence_id, relationship_type)
);

CREATE TABLE IF NOT EXISTS evidence_contexts (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id         UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  scenario_id         VARCHAR(20) NOT NULL DEFAULT 'LIVE',
  context_data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_count      INTEGER NOT NULL DEFAULT 0,
  correlation_count   INTEGER NOT NULL DEFAULT 0,
  completeness_status VARCHAR(32) NOT NULL DEFAULT 'PARTIAL',
  generated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (incident_id, scenario_id)
);

CREATE INDEX IF NOT EXISTS idx_r9_ev_inc_scen ON evidence_records (incident_id, scenario_id);
CREATE INDEX IF NOT EXISTS idx_r9_ev_type ON evidence_records (evidence_type);
CREATE INDEX IF NOT EXISTS idx_r9_ev_service_time ON evidence_records (service_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_r9_ev_trace ON evidence_records (trace_id) WHERE trace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_r9_ev_req ON evidence_records (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_r9_ev_rel_val ON evidence_records (relevance_level, validation_status);
CREATE INDEX IF NOT EXISTS idx_r9_rel_inc_scen ON evidence_relationships (incident_id, scenario_id);
CREATE INDEX IF NOT EXISTS idx_r9_rel_src ON evidence_relationships (source_evidence_id);
CREATE INDEX IF NOT EXISTS idx_r9_rel_tgt ON evidence_relationships (target_evidence_id);
CREATE INDEX IF NOT EXISTS idx_r9_ctx_inc_scen ON evidence_contexts (incident_id, scenario_id);
