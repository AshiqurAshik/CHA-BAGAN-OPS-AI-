CREATE TABLE IF NOT EXISTS optimization_policies (
  id TEXT PRIMARY KEY,
  auto_optimization_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  emergency_stop_active BOOLEAN NOT NULL DEFAULT FALSE,
  category_a_auto_approve BOOLEAN NOT NULL DEFAULT TRUE,
  category_b_require_approval BOOLEAN NOT NULL DEFAULT TRUE,
  category_c_block_auto BOOLEAN NOT NULL DEFAULT TRUE,
  maintenance_window_only BOOLEAN NOT NULL DEFAULT FALSE,
  max_concurrent_executions INTEGER NOT NULL DEFAULT 2,
  min_decision_score NUMERIC(5,2) NOT NULL DEFAULT 65.00,
  rollback_latency_regression_pct NUMERIC(5,2) NOT NULL DEFAULT 15.00,
  rollback_error_regression_pct NUMERIC(5,2) NOT NULL DEFAULT 25.00,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS optimization_runtime_state (
  service_name TEXT PRIMARY KEY,
  replicas INTEGER NOT NULL DEFAULT 2,
  worker_concurrency INTEGER NOT NULL DEFAULT 4,
  cpu_limit_millicores INTEGER NOT NULL DEFAULT 1000,
  memory_limit_mb INTEGER NOT NULL DEFAULT 512,
  cache_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  db_pool_size INTEGER NOT NULL DEFAULT 10,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS optimization_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_name TEXT NOT NULL,
  problem_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'MEDIUM',
  detected_problem TEXT NOT NULL,
  root_cause_hypothesis TEXT NOT NULL,
  action_type TEXT NOT NULL,
  action_params JSONB NOT NULL DEFAULT '{}'::jsonb,
  candidate_actions JSONB NOT NULL DEFAULT '[]'::jsonb,
  risk_category TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  decision_score NUMERIC(5,2) NOT NULL,
  score_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  expected_improvement TEXT NOT NULL,
  reversibility TEXT NOT NULL DEFAULT 'REVERSIBLE',
  blast_radius TEXT NOT NULL DEFAULT 'SINGLE_SERVICE',
  slo_impact TEXT NOT NULL,
  approval_status TEXT NOT NULL DEFAULT 'PENDING',
  execution_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
  verification_status TEXT NOT NULL DEFAULT 'PENDING',
  baseline_metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  post_metrics JSONB,
  execution_result JSONB,
  verification_result JSONB,
  rollback_reason TEXT,
  idempotency_key TEXT UNIQUE,
  approved_by TEXT,
  executed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_opt_recs_service_status
  ON optimization_recommendations (service_name, approval_status, execution_status, created_at DESC);

CREATE TABLE IF NOT EXISTS optimization_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recommendation_id UUID REFERENCES optimization_recommendations(id) ON DELETE CASCADE,
  service_name TEXT NOT NULL,
  action_type TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  decision_score NUMERIC(5,2) NOT NULL,
  outcome TEXT NOT NULL,
  improvement_pct NUMERIC(6,2) NOT NULL DEFAULT 0,
  actor TEXT NOT NULL DEFAULT 'system',
  summary TEXT NOT NULL,
  metrics_before JSONB NOT NULL DEFAULT '{}'::jsonb,
  metrics_after JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_opt_history_created
  ON optimization_history (created_at DESC);
