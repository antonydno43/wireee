# Workflow Execution Engine

## Execution Lifecycle
1. Trigger fires (`manual`, `schedule`, `webhook`, or `app_event`) and creates an `executions` row (`status = 'running'`) plus `graph_snapshot`.
2. `validateWorkflowGraph` checks 20 structural and expression rules before execution/publish.
3. Topological ordering (`getTopologicalOrder`) orders nodes while tracking incoming edges and source handles (`out`, `true`, `false`, `case_1`, `case_2`, `default`, `loop_body`, `loop_done`).
4. Before executing a node, `resolveValueDeep` evaluates all `{{...}}` expressions against `{ trigger, variables, nodeOutputs, loop }`.
5. Each step records `execution_steps` (`input_data`, `output_data`, `attempt_number`, `duration_ms`, `error`) and `execution_events`.

## Branching, Loops & Merging
- Unselected branches of `if_else` and `switch` are marked `skipped` and do not execute.
- `loop` executes its connected `loop_body` subgraph sequentially for each item up to `maxIterations`, binding `{{loop.item}}`, `{{loop.index}}`, and `{{loop.total}}`, then passes aggregated results to `loop_done`.
- `merge` collects upstream non-skipped branch outputs according to `append`, `combine_by_index`, or `combine_object`.

## Durable `wait_delay` Checkpoints
- When `wait_delay` triggers, the engine persists `execution_steps` (`status = 'waiting'`), checkpoints `nodeOutputs` + `variables` inside `trigger_data._checkpoint`, sets `executions.status = 'waiting'` and `resume_at`, and exits cleanly.
- Subsequent `cronjob.org` ticks or manual "Resume / Retry" calls resume downstream nodes from the saved checkpoint.
