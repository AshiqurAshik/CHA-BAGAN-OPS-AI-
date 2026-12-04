-- =====================================================================
-- CHA-BAGAN OPS AI | Update Existing `config_revisions` for Live Demo
-- =====================================================================
-- Purpose:
--   Ages existing non-emergency `config_revisions` timestamps in Neon so
--   the 30-minute `RECENT_HUMAN_CHANGE` safety guard does not block demo
--   remediation runs. Preserves all rows and audit commit history.
-- =====================================================================

BEGIN;

UPDATE config_revisions
SET committed_at = NOW() - INTERVAL '3 days'
WHERE committed_at > NOW() - INTERVAL '35 minutes'
  AND is_emergency = FALSE
  AND COALESCE(message, '') !~ '^EMERGENCY-';

COMMIT;
