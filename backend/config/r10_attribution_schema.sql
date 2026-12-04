-- R10: Multi-Source Root Cause Attribution Additive Migration
-- Safe to run repeatedly; preserves all existing R1-R9 tables and records.

CREATE TABLE IF NOT EXISTS attribution_investigations (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id            UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  scenario_id            VARCHAR(20) NOT NULL DEFAULT 'LIVE',
  investigation_version  INTEGER NOT NULL DEFAULT 1,
  operational_state      VARCHAR(40) NOT NULL DEFAULT 'COMPLETED',
  outcome                VARCHAR(40) NOT NULL
    CHECK (outcome IN (
      'CONFIRMED',
      'PROBABLE',
      'MULTIPLE_POSSIBLE_CAUSES',
      'INSUFFICIENT_EVIDENCE',
      'UNATTRIBUTED',
      'HUMAN_REVIEW_REQUIRED'
    )),
  selected_hypothesis_id UUID,
  evidence_context_id    UUID REFERENCES evidence_contexts(id) ON DELETE SET NULL,
  explanation            TEXT NOT NULL,
  quality_summary        JSONB NOT NULL DEFAULT '{}'::jsonb,
  r2_comparison          JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_availability    JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_matrix        JSONB NOT NULL DEFAULT '[]'::jsonb,
  gemini_summary         JSONB,
  timeline               JSONB NOT NULL DEFAULT '[]'::jsonb,
  started_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at           TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (incident_id, scenario_id, investigation_version)
);

CREATE TABLE IF NOT EXISTS attribution_hypotheses (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id       UUID NOT NULL REFERENCES attribution_investigations(id) ON DELETE CASCADE,
  hypothesis_key         VARCHAR(80) NOT NULL,
  hypothesis_name        VARCHAR(200) NOT NULL,
  affected_component     VARCHAR(160),
  failure_mechanism      VARCHAR(120) NOT NULL,
  hypothesis_description TEXT NOT NULL,
  assessment_status      VARCHAR(32) NOT NULL
    CHECK (assessment_status IN (
      'STRONGLY_SUPPORTED',
      'SUPPORTED',
      'WEAKLY_SUPPORTED',
      'CONTRADICTED',
      'INSUFFICIENT_EVIDENCE',
      'UNVERIFIED'
    )),
  source_categories      JSONB NOT NULL DEFAULT '[]'::jsonb,
  supporting_evidence    JSONB NOT NULL DEFAULT '[]'::jsonb,
  contradicting_evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  missing_evidence       JSONB NOT NULL DEFAULT '[]'::jsonb,
  expected_symptoms      JSONB NOT NULL DEFAULT '[]'::jsonb,
  cross_source_checks    JSONB NOT NULL DEFAULT '{}'::jsonb,
  assessment_explanation TEXT NOT NULL,
  is_ai_suggested        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS attribution_causal_links (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id         UUID NOT NULL REFERENCES attribution_investigations(id) ON DELETE CASCADE,
  source_hypothesis_id     UUID REFERENCES attribution_hypotheses(id) ON DELETE CASCADE,
  step_order               INTEGER NOT NULL DEFAULT 1,
  stage_type               VARCHAR(40) NOT NULL
    CHECK (stage_type IN ('INITIATING_EVENT', 'FAILURE_MECHANISM', 'PROPAGATION_PATH', 'USER_IMPACT')),
  from_event               JSONB NOT NULL DEFAULT '{}'::jsonb,
  to_event                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  supporting_evidence      JSONB NOT NULL DEFAULT '[]'::jsonb,
  relationship_explanation TEXT NOT NULL,
  validation_status        VARCHAR(32) NOT NULL
    CHECK (validation_status IN ('VALIDATED', 'UNVERIFIED', 'MISSING', 'CONTRADICTED')),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS attribution_reviews (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id        UUID NOT NULL REFERENCES attribution_investigations(id) ON DELETE CASCADE,
  reviewer_id             VARCHAR(120) NOT NULL,
  previous_outcome        VARCHAR(40) NOT NULL,
  review_decision         VARCHAR(40) NOT NULL
    CHECK (review_decision IN (
      'CONFIRM_ATTRIBUTION',
      'ACCEPT_PROBABLE',
      'SELECT_ALTERNATIVE',
      'MARK_INCONCLUSIVE',
      'REQUEST_MORE_INVESTIGATION'
    )),
  corrected_hypothesis_id UUID REFERENCES attribution_hypotheses(id) ON DELETE SET NULL,
  explanation             TEXT NOT NULL,
  reviewed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r10_inv_inc_scen ON attribution_investigations (incident_id, scenario_id, investigation_version DESC);
CREATE INDEX IF NOT EXISTS idx_r10_hyp_inv ON attribution_hypotheses (investigation_id);
CREATE INDEX IF NOT EXISTS idx_r10_hyp_status ON attribution_hypotheses (assessment_status);
CREATE INDEX IF NOT EXISTS idx_r10_causal_inv ON attribution_causal_links (investigation_id, step_order);
CREATE INDEX IF NOT EXISTS idx_r10_rev_inv ON attribution_reviews (investigation_id, reviewed_at DESC);
