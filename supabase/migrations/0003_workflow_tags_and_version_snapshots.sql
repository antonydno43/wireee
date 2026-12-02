-- Flow Studio — Migration 0003: Workflow Tags & Version Snapshot Labels
-- Apply manually after 0002_guided_tour_state.sql. Do not modify 0001 or 0002.

ALTER TABLE public.workflows
  ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.workflow_versions
  ADD COLUMN IF NOT EXISTS snapshot_label TEXT NOT NULL DEFAULT '';
