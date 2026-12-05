CREATE TABLE IF NOT EXISTS post_incident_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL,
  incident_key TEXT,
  service_name TEXT,
  summary TEXT NOT NULL,
  root_cause TEXT,
  recovery_action TEXT,
  cause_removed BOOLEAN NOT NULL DEFAULT FALSE,
  symptom_resolved BOOLEAN NOT NULL DEFAULT FALSE,
  action_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  generated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pir_incident_id
  ON post_incident_reviews (incident_id, created_at DESC);

CREATE TABLE IF NOT EXISTS operator_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL,
  field_corrected TEXT NOT NULL,
  original_value TEXT,
  corrected_value TEXT NOT NULL,
  rationale TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'sre-operator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_operator_corrections_incident
  ON operator_corrections (incident_id, created_at DESC);
