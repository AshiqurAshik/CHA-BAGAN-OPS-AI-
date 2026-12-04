-- =====================================================================
-- CHA-BAGAN OPS AI | Safe Migration for Legacy `history_events` Layout
-- =====================================================================
-- Why this exists:
--   Earlier schema.sql defined `history_events` twice: first with
--   (entity_id, entity_type, event_at, note), and later with
--   (incident_id, service_id, event_type, actor, summary, metadata, created_at).
--   Because CREATE TABLE IF NOT EXISTS keeps the first definition, any DB
--   initialized from the old file may still have the legacy columns while
--   all backend services (R1-R7) write to the unified second layout.
--
-- Usage:
--   Run this idempotent migration in Neon SQL Editor or via psql.
--   It preserves existing audit rows via ALTER TABLE + backfill.
-- =====================================================================

BEGIN;

DO $$
DECLARE
  has_legacy_entity_id BOOLEAN;
  has_incident_id      BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'history_events' AND column_name = 'entity_id'
  ) INTO has_legacy_entity_id;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'history_events' AND column_name = 'incident_id'
  ) INTO has_incident_id;

  -- 1. Ensure target columns exist when migrating from the old layout
  IF NOT has_incident_id THEN
    ALTER TABLE history_events
      ADD COLUMN incident_id UUID REFERENCES incidents(id) ON DELETE SET NULL,
      ADD COLUMN service_id  UUID REFERENCES services(id)  ON DELETE SET NULL,
      ADD COLUMN summary     TEXT,
      ADD COLUMN metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW();
  END IF;

  -- 2. Backfill new columns from legacy columns when present
  IF has_legacy_entity_id THEN
    UPDATE history_events h
    SET
      summary = COALESCE(h.summary, NULLIF(h.note, ''), h.event_type),
      created_at = COALESCE(h.event_at, h.created_at, NOW()),
      metadata = CASE
        WHEN h.metadata = '{}'::jsonb THEN
          jsonb_strip_nulls(jsonb_build_object(
            'migrated_from_entity_id', h.entity_id,
            'migrated_entity_type', h.entity_type,
            'legacy_note', h.note
          ))
        ELSE h.metadata
      END,
      incident_id = COALESCE(
        h.incident_id,
        CASE
          WHEN (h.entity_type IS NULL OR h.entity_type = 'incident')
               AND h.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               AND EXISTS (SELECT 1 FROM incidents i WHERE i.id = h.entity_id::uuid)
          THEN h.entity_id::uuid
          ELSE NULL
        END
      );

    -- Drop legacy index and columns once backfilled (comment out DROP COLUMN if you want to retain them)
    DROP INDEX IF EXISTS idx_history_entity_time;
    ALTER TABLE history_events
      ALTER COLUMN entity_id DROP NOT NULL,
      DROP COLUMN IF EXISTS entity_id,
      DROP COLUMN IF EXISTS entity_type,
      DROP COLUMN IF EXISTS event_at,
      DROP COLUMN IF EXISTS note;
  END IF;

  -- 3. Align column types/constraints with the canonical schema
  UPDATE history_events SET summary = COALESCE(summary, event_type) WHERE summary IS NULL;
  ALTER TABLE history_events
    ALTER COLUMN event_type TYPE VARCHAR(64),
    ALTER COLUMN actor TYPE VARCHAR(120),
    ALTER COLUMN actor SET DEFAULT 'r1-slo-engine',
    ALTER COLUMN summary SET NOT NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_history_incident_time
  ON history_events (incident_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_history_event_type_time
  ON history_events (event_type, created_at DESC);

COMMIT;

-- =====================================================================
-- ALTERNATIVE (DESTRUCTIVE - ONLY FOR DISPOSABLE DEV/TEST DATABASES):
-- If you do not need to preserve existing history_events rows:
--
-- DROP TABLE IF EXISTS history_events CASCADE;
-- CREATE TABLE history_events (
--   id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
--   incident_id  UUID REFERENCES incidents(id) ON DELETE SET NULL,
--   service_id   UUID REFERENCES services(id) ON DELETE SET NULL,
--   event_type   VARCHAR(64) NOT NULL,
--   actor        VARCHAR(120) NOT NULL DEFAULT 'r1-slo-engine',
--   summary      TEXT NOT NULL,
--   metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
--   created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
-- );
-- CREATE INDEX idx_history_incident_time ON history_events (incident_id, created_at DESC);
-- CREATE INDEX idx_history_event_type_time ON history_events (event_type, created_at DESC);
-- =====================================================================
