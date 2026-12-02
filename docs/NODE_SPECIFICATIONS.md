# Node Specifications

All nodes are defined in `src/core/node-registry.ts` and executed in `server/engine/executor.ts` & `server/connectors/adapters.ts`.

## Triggers (4)
- `manual_trigger`: Fires via UI Test Run or API with custom JSON `testPayload`.
- `schedule_trigger`: Fires on 5-field cron schedule in specified IANA timezone via cronjob.org.
- `webhook_trigger`: Generates unique `/api/webhooks/:publicIdentifier` endpoint with optional HMAC verification (`x-flow-signature`) and `immediate` vs `last_node` response mode.
- `app_event_trigger`: Subscribes to normalized app webhook events (Gmail, Outlook, Supabase, Slack).

## HTTP & Webhook Response (2)
- `http_request`: Outbound HTTP (`GET/POST/PUT/PATCH/DELETE`), SSRF-checked URL, auth credentials (`http_bearer`, `http_api_key`, `http_basic`), retries with exponential backoff & `Retry-After`.
- `webhook_response`: Returns custom status code, headers, and JSON body to incoming webhook callers.

## Control Flow (8)
- `if_else`: Multi-condition `AND`/`OR` rules routing to `true` or `false` handle.
- `switch`: Value expression routing across `case_1`, `case_2`, and `default` handles.
- `filter`: Filters arrays against rule expressions and emits kept items.
- `loop`: Iterates array items and executes connected `loop_body` subgraph per item (`{{loop.item}}`, `{{loop.index}}`).
- `split_batches`: Chunks arrays into fixed batch sizes.
- `merge`: Combines upstream parallel branches (`append`, `combine_by_index`, `combine_object`).
- `wait_delay`: Suspends execution durably (`status = 'waiting'`, `resume_at` timestamp) until resumed by scheduler pass.
- `stop_error`: Halts execution cleanly or throws an explicit failure message.

## Data Transformations (20)
`set_fields`, `edit_fields`, `rename_fields`, `remove_fields`, `json_parse`, `json_create`, `csv_parse`, `csv_generate`, `text_formatter`, `replace_text`, `split_text`, `join_text`, `array_aggregator`, `object_aggregator`, `date_formatter`, `date_difference`, `math_operations`, `type_conversion`, `sort_array`, `remove_duplicates`.

## Core Integrations (9)
`resend_email`, `supabase_query`, `slack_message`, `discord_message`, `google_sheets`, `gmail_action`, `microsoft_outlook`, `microsoft_excel`, `microsoft_sharepoint`.
