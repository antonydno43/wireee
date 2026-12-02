-- Flow Studio — Migration 0004: Workflow Analytics & Execution Log Indexes
-- Apply manually after 0003_workflow_tags_and_version_snapshots.sql. Do not modify 0001, 0002, or 0003.

CREATE INDEX IF NOT EXISTS idx_executions_workflow_created
  ON public.executions(workflow_id, workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_execution_events_ws_created
  ON public.execution_events(workspace_id, created_at DESC);
