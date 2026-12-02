-- Flow Studio — Migration 0005: Workflows Stats & Trigger Aggregation Indexes
-- Apply manually after 0004_workflow_logs_analytics_indexes.sql. Do not modify 0001, 0002, 0003, or 0004.

CREATE INDEX IF NOT EXISTS idx_executions_ws_status_created
  ON public.executions(workspace_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_schedules_ws_enabled
  ON public.schedules(workspace_id, enabled);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_ws_enabled
  ON public.webhook_endpoints(workspace_id, enabled);
