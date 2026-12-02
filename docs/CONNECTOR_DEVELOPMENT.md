# Connector Development Guide

Connectors are implemented cleanly across two layers:
1. **Node Schema (`src/core/node-registry.ts`)**: Define `type`, `category: 'integrations'`, `requiresCredentialProvider`, `inputPorts`, `outputPorts`, `configFields`, `defaultConfig`, and `sampleOutput`.
2. **Server Runtime Adapter (`server/connectors/adapters.ts`)**:
   - Add credential verification inside `testConnectionCredentials(provider, creds)`.
   - Add runtime execution inside `executeConnectorNode(db, workspaceId, nodeType, config)`.
   - Always fetch encrypted credentials from `connections` scoped by `WHERE id = ? AND workspace_id = ?`, decrypt via `decryptCredentialPayload`, validate outbound URLs with `assertSafeOutboundUrl`, and refresh OAuth2 tokens automatically when expired (`refreshOAuthTokenIfNeeded`).
   - Never return decrypted tokens or API keys in step outputs (`redactSecrets` is applied on sensitive payloads).
