-- =====================================================================
-- CHA-BAGAN OPS AI | R7 Telemetry Query & Time-Range Indexes (Idempotent)
-- =====================================================================

CREATE INDEX IF NOT EXISTS idx_metric_series_window_end
  ON metric_series (window_end DESC);

CREATE INDEX IF NOT EXISTS idx_metric_series_scenario_label
  ON metric_series ((labels->>'scenario_id'), (labels->>'service_id'), window_end DESC);

CREATE INDEX IF NOT EXISTS idx_log_lines_scenario_svc_time
  ON log_lines (scenario_id, service_id, logged_at DESC);

CREATE INDEX IF NOT EXISTS idx_trace_spans_scenario_svc
  ON trace_spans (scenario_id, service_id, trace_id);
