-- Flow Studio — Migration 0002: Guided Tour Onboarding State
-- Apply manually after 0001_initial_schema.sql. Do not modify 0001_initial_schema.sql.

ALTER TABLE public.workspaces
  ADD COLUMN IF NOT EXISTS guided_tour_completed BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS guided_tour_completed_at TIMESTAMPTZ;
