-- Phase 3.5 — make the fallback rate a query instead of an assumption.
--
-- internal_search answered "what did people search" but not "which path answered
-- it". Phase 2/3 moved almost every search onto static shards, so the only way to
-- prove the chunks are doing their job is to record the path next to the term.
--
-- Additive only: one nullable column, no rewrite of existing rows, no DROP.
-- Idempotency: SQLite has no ADD COLUMN IF NOT EXISTS, so the workflow that runs
-- this file tolerates "duplicate column name" and then asserts the column exists
-- with PRAGMA table_info. Re-running is therefore safe.
--
-- source values written by /search: 'chunk' (static index) | 'd1' (fallback) |
-- 'none' (no result).

ALTER TABLE internal_search ADD COLUMN source TEXT;
