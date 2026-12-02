# Feature Status

| Capability | Status | Notes |
| --- | --- | --- |
| Single-owner personal workspace & auth | Implemented | Cookie + Bearer + `fs_live_*` API keys |
| Visual `@xyflow/react` workflow builder | Implemented | Undo/redo, auto-layout, import/export, versioning |
| 20-point DAG & expression validation | Implemented | Enforced in UI & prior to publish/activate |
| Safe AST expression engine (`{{...}}`) | Implemented | Zero `eval`/`new Function`, prototype pollution blocked |
| Execution engine (DAG, IF/ELSE, Switch, Loop, Merge, Wait) | Implemented | Durable `wait_delay` checkpoints + retries |
| 20 Data Transformation nodes | Implemented | All 20 registered and executable |
| Encrypted credential vault (AES-256-GCM) | Implemented | Server-side only decryption |
| SSRF outbound firewall | Implemented | Blocks loopback, RFC1918, metadata IPs |
| Centralized `cronjob.org` scheduler | Implemented | `/api/internal/scheduler/dispatch` + atomic claim lock |
| Resend notifications & Razorpay billing | Implemented | Real APIs; requires env keys for live dispatch/checkout |
| Google / Microsoft / Slack OAuth2 popup | Implemented | Real OAuth2; requires provider client IDs/secrets |
| Dashboard 7-day stats & featured templates | Implemented | Recharts success-rate trend + tag-filtered templates + preview modal |
| Template tagging & dry-run Test Run modal | Implemented | Filter by `Marketing`, `Data Sync`, `Notifications`; non-persisting dry-run simulation |
| Global navbar search (`Cmd+K` / `/api/search`) | Implemented | Quick-jump to workflows, connections, and execution logs |
| Getting Started guided tour overlay | Implemented | Interactive spotlight across Main Navigation & Workflow Editor |
| Webhook HTTP POST trigger & delivery log | Implemented | Dedicated `POST /api/webhooks/:id` URL, cURL export, test POST, delivery history |
| Workflow Editor Variable Inspector panel | Implemented | Real-time expression evaluation & previous selected node output inspection |
| PostgreSQL / Supabase migrations | Ready for manual apply | `0001_initial_schema.sql`, `0002_guided_tour_state.sql` |
