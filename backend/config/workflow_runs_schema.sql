CREATE TABLE IF NOT EXISTS incident_workflow_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID UNIQUE NOT NULL,
  overall_status TEXT NOT NULL DEFAULT 'IDLE',
  current_stage TEXT NOT NULL DEFAULT 'R1',
  pause_requested BOOLEAN NOT NULL DEFAULT FALSE,
  stages JSONB NOT NULL DEFAULT '{}'::jsonb,
  audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
  started_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_incident
  ON incident_workflow_runs (incident_id, overall_status);
