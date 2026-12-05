-- R11: Git Saga Remediation Planner Additive Migration
-- Safe to run repeatedly; preserves all existing R1-R10 tables and records.

CREATE TABLE IF NOT EXISTS git_remediation_sagas (
  id                             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id                    UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  scenario_id                    VARCHAR(20) NOT NULL DEFAULT 'LIVE',
  saga_version                   INTEGER NOT NULL DEFAULT 1,
  investigation_id               UUID REFERENCES attribution_investigations(id) ON DELETE SET NULL,
  saga_status                    VARCHAR(40) NOT NULL
    CHECK (saga_status IN (
      'PROPOSED',
      'AWAITING_APPROVAL',
      'IN_PROGRESS',
      'COMPLETED_PENDING_VERIFY',
      'COMPENSATING',
      'COMPENSATED',
      'REFUSED',
      'ESCALATED',
      'NEEDS_REVIEW'
    )),
  autonomy_level                 VARCHAR(10) NOT NULL DEFAULT 'L1',
  idempotency_key                VARCHAR(160) NOT NULL,
  safety_chain                   JSONB NOT NULL DEFAULT '[]'::jsonb,
  proposed_change                JSONB NOT NULL DEFAULT '{}'::jsonb,
  steps                          JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval                       JSONB NOT NULL DEFAULT '{}'::jsonb,
  controller                     JSONB NOT NULL DEFAULT '{}'::jsonb,
  silent_regression_risk         JSONB NOT NULL DEFAULT '{}'::jsonb,
  refusal_reason                 TEXT,
  missing_evidence               JSONB NOT NULL DEFAULT '[]'::jsonb,
  operator_question              TEXT,
  untrusted_instruction_detected BOOLEAN NOT NULL DEFAULT FALSE,
  recovery_verified              BOOLEAN NOT NULL DEFAULT FALSE,
  next_required_step             VARCHAR(40) NOT NULL DEFAULT 'OPERATOR_APPROVAL',
  confidence                     VARCHAR(16) NOT NULL DEFAULT 'MEDIUM',
  confidence_reason              TEXT,
  reasoning_summary              TEXT,
  gemini_plan                    JSONB,
  created_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (scenario_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_r11_saga_inc_scen ON git_remediation_sagas (incident_id, scenario_id, saga_version DESC);
CREATE INDEX IF NOT EXISTS idx_r11_saga_status ON git_remediation_sagas (saga_status);
