import type { WorkflowTemplate } from './types';

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'tpl_vip_order_routing',
    name: 'Order Amount Routing (IF / ELSE + Transform)',
    description:
      'Evaluate incoming order amounts, enrich customer fields, and route VIP vs standard orders cleanly.',
    category: 'Control Flow',
    tags: ['Marketing', 'Control Flow'],
    requiredProviders: [],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Manual Order Test',
            nodeType: 'manual_trigger',
            config: {
              label: 'VIP Order Check',
              testPayload: {
                customer: { name: 'Aarav Mehta', email: 'aarav@example.com' },
                amount: 1500,
                country: 'India',
              },
            },
          },
        },
        {
          id: 'if_1',
          type: 'condition',
          version: 1,
          position: { x: 380, y: 180 },
          data: {
            label: 'Amount > 1000?',
            nodeType: 'if_else',
            config: {
              combinator: 'AND',
              conditions: [{ left: '{{trigger.amount}}', operator: 'gt', right: 1000 }],
            },
          },
        },
        {
          id: 'set_vip',
          type: 'action',
          version: 1,
          position: { x: 700, y: 80 },
          data: {
            label: 'Mark VIP Tier',
            nodeType: 'set_fields',
            config: {
              keepInputFields: true,
              fields: { tier: 'VIP', discountRate: 0.15, summary: 'Priority handling enabled' },
            },
          },
        },
        {
          id: 'set_std',
          type: 'action',
          version: 1,
          position: { x: 700, y: 290 },
          data: {
            label: 'Mark Standard Tier',
            nodeType: 'set_fields',
            config: {
              keepInputFields: true,
              fields: { tier: 'Standard', discountRate: 0, summary: 'Standard handling' },
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'if_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'if_1', target: 'set_vip', sourceHandle: 'true', targetHandle: 'in', label: 'True' },
        { id: 'e3', source: 'if_1', target: 'set_std', sourceHandle: 'false', targetHandle: 'in', label: 'False' },
      ],
    },
  },
  {
    id: 'tpl_http_api_transform',
    name: 'HTTP API → Transform JSON → Format Output',
    description:
      'Fetch live JSON from a public REST endpoint, normalize fields, and compute derived values.',
    category: 'HTTP & APIs',
    tags: ['Data Sync', 'APIs & Webhooks'],
    requiredProviders: [],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Manual Trigger',
            nodeType: 'manual_trigger',
            config: { label: 'Fetch Todo', testPayload: { todoId: 1 } },
          },
        },
        {
          id: 'http_1',
          type: 'action',
          version: 1,
          position: { x: 370, y: 180 },
          data: {
            label: 'Fetch Sample JSON',
            nodeType: 'http_request',
            config: {
              method: 'GET',
              url: 'https://jsonplaceholder.typicode.com/todos/{{trigger.todoId}}',
              headers: {},
              queryParams: {},
              bodyType: 'json',
              body: {},
              timeoutMs: 10000,
              maxRetries: 2,
            },
          },
        },
        {
          id: 'set_1',
          type: 'action',
          version: 1,
          position: { x: 670, y: 180 },
          data: {
            label: 'Normalize Response',
            nodeType: 'set_fields',
            config: {
              keepInputFields: false,
              fields: {
                todoTitle: '{{upper(nodes.http_1.body.title)}}',
                isCompleted: '{{nodes.http_1.body.completed}}',
                httpStatus: '{{nodes.http_1.status}}',
              },
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'http_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'http_1', target: 'set_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_parallel_merge',
    name: 'Parallel API Enrichment → Merge',
    description:
      'Run two independent HTTP calls concurrently, then merge their payloads before returning a result.',
    category: 'Parallel & Merge',
    tags: ['Data Sync', 'APIs & Webhooks'],
    requiredProviders: [],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 60, y: 180 },
          data: {
            label: 'Start Enrichment',
            nodeType: 'manual_trigger',
            config: { label: 'Parallel Merge', testPayload: { userId: 1 } },
          },
        },
        {
          id: 'http_user',
          type: 'action',
          version: 1,
          position: { x: 360, y: 80 },
          data: {
            label: 'Fetch User Profile',
            nodeType: 'http_request',
            config: {
              method: 'GET',
              url: 'https://jsonplaceholder.typicode.com/users/{{trigger.userId}}',
              timeoutMs: 10000,
              maxRetries: 1,
            },
          },
        },
        {
          id: 'http_posts',
          type: 'action',
          version: 1,
          position: { x: 360, y: 290 },
          data: {
            label: 'Fetch User Posts',
            nodeType: 'http_request',
            config: {
              method: 'GET',
              url: 'https://jsonplaceholder.typicode.com/posts?userId={{trigger.userId}}',
              timeoutMs: 10000,
              maxRetries: 1,
            },
          },
        },
        {
          id: 'merge_1',
          type: 'action',
          version: 1,
          position: { x: 690, y: 180 },
          data: {
            label: 'Merge Profiles & Posts',
            nodeType: 'merge',
            config: { mode: 'append', waitForAllActive: true },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'http_user', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'trigger_1', target: 'http_posts', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e3', source: 'http_user', target: 'merge_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e4', source: 'http_posts', target: 'merge_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_batch_processing',
    name: 'Batch Processing → Aggregate → Stop',
    description:
      'Filter active items, split them into controlled batches, and compute an aggregate total.',
    category: 'Data Pipeline',
    tags: ['Data Sync'],
    requiredProviders: [],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 60, y: 180 },
          data: {
            label: 'Load Dataset',
            nodeType: 'manual_trigger',
            config: {
              label: 'Batch Run',
              testPayload: {
                items: [
                  { id: 1, status: 'active', amount: 120 },
                  { id: 2, status: 'archived', amount: 80 },
                  { id: 3, status: 'active', amount: 340 },
                ],
              },
            },
          },
        },
        {
          id: 'filter_1',
          type: 'action',
          version: 1,
          position: { x: 330, y: 180 },
          data: {
            label: 'Keep Active Items',
            nodeType: 'filter',
            config: {
              itemsExpression: '{{trigger.items}}',
              field: 'status',
              operator: 'equals',
              compareValue: 'active',
            },
          },
        },
        {
          id: 'agg_1',
          type: 'action',
          version: 1,
          position: { x: 600, y: 180 },
          data: {
            label: 'Sum Active Amounts',
            nodeType: 'array_aggregator',
            config: { items: '{{input.items}}', operation: 'sum', field: 'amount' },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'filter_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'filter_1', target: 'agg_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_webhook_email',
    name: 'Webhook → Send Email (Resend)',
    description: 'Receive an external HTTP webhook payload and notify a recipient via Resend.',
    category: 'Integrations',
    tags: ['Notifications', 'Marketing'],
    requiredProviders: ['resend'],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Incoming Webhook',
            nodeType: 'webhook_trigger',
            config: {
              httpMethod: 'POST',
              verifySignature: false,
              responseMode: 'immediate',
              testPayload: {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                query: {},
                body: { event: 'signup.completed', email: 'maya@example.com' },
              },
            },
          },
        },
        {
          id: 'resend_1',
          type: 'action',
          version: 1,
          position: { x: 400, y: 180 },
          data: {
            label: 'Send Confirmation Email',
            nodeType: 'resend_email',
            config: {
              to: '{{trigger.body.email}}',
              subject: 'Webhook Received: {{trigger.body.event}}',
              format: 'html',
              body: '<p>Received event <strong>{{trigger.body.event}}</strong>.</p>',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'resend_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_form_supabase',
    name: 'Webhook Form Submission → Save to Supabase',
    description: 'Capture incoming form submissions and insert records into a customer Supabase table.',
    category: 'Integrations',
    tags: ['Marketing', 'Data Sync'],
    requiredProviders: ['supabase'],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Form Webhook',
            nodeType: 'webhook_trigger',
            config: {
              httpMethod: 'POST',
              verifySignature: false,
              responseMode: 'last_node',
              testPayload: {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                query: {},
                body: { name: 'Priya Nair', email: 'priya@example.com' },
              },
            },
          },
        },
        {
          id: 'sb_1',
          type: 'action',
          version: 1,
          position: { x: 380, y: 180 },
          data: {
            label: 'Insert Lead in Supabase',
            nodeType: 'supabase_query',
            config: {
              operation: 'insert',
              table: 'leads',
              payload: { name: '{{trigger.body.name}}', email: '{{trigger.body.email}}' },
            },
          },
        },
        {
          id: 'resp_1',
          type: 'action',
          version: 1,
          position: { x: 680, y: 180 },
          data: {
            label: 'Return 201 Created',
            nodeType: 'webhook_response',
            config: { statusCode: 201, body: { saved: true } },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'sb_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'sb_1', target: 'resp_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_scheduled_reminder',
    name: 'Scheduled Daily Report → Resend Email',
    description: 'Run every morning via cronjob.org schedule dispatcher and deliver a summary email.',
    category: 'Scheduling',
    tags: ['Notifications', 'Scheduling'],
    requiredProviders: ['resend'],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Daily 09:00 IST',
            nodeType: 'schedule_trigger',
            config: {
              preset: 'daily',
              cronExpression: '0 9 * * *',
              timezone: 'Asia/Kolkata',
              enabled: true,
            },
          },
        },
        {
          id: 'date_1',
          type: 'action',
          version: 1,
          position: { x: 370, y: 180 },
          data: {
            label: 'Format Today Date',
            nodeType: 'date_formatter',
            config: { dateValue: '{{now()}}', format: 'readable', timezone: 'Asia/Kolkata' },
          },
        },
        {
          id: 'resend_1',
          type: 'action',
          version: 1,
          position: { x: 660, y: 180 },
          data: {
            label: 'Send Daily Digest',
            nodeType: 'resend_email',
            config: {
              to: 'ops@example.com',
              subject: 'Daily Digest — {{input.formatted}}',
              format: 'html',
              body: '<p>Scheduled report generated for {{input.formatted}}.</p>',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'date_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'date_1', target: 'resend_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_google_sheets_sync',
    name: 'Google Sheets Row Sync → Slack Alert',
    description: 'Read rows from a Google Sheet and post a formatted summary to Slack.',
    category: 'Integrations',
    tags: ['Data Sync', 'Notifications'],
    requiredProviders: ['google', 'slack'],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Manual Sync',
            nodeType: 'manual_trigger',
            config: { label: 'Sync Sheet', testPayload: {} },
          },
        },
        {
          id: 'gs_1',
          type: 'action',
          version: 1,
          position: { x: 370, y: 180 },
          data: {
            label: 'Read Sheet Rows',
            nodeType: 'google_sheets',
            config: { operation: 'read_rows', spreadsheetId: '', range: 'Sheet1!A1:D20' },
          },
        },
        {
          id: 'slack_1',
          type: 'action',
          version: 1,
          position: { x: 670, y: 180 },
          data: {
            label: 'Post to Slack',
            nodeType: 'slack_message',
            config: { channel: '#ops', text: 'Synced rows from Google Sheets.' },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'gs_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'gs_1', target: 'slack_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_outlook_notify',
    name: 'Outlook Mail Search → Discord Alert',
    description: 'Search recent Outlook inbox threads via Microsoft Graph and forward alerts to Discord.',
    category: 'Integrations',
    tags: ['Notifications'],
    requiredProviders: ['microsoft', 'discord'],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Every Hour',
            nodeType: 'schedule_trigger',
            config: { preset: 'hourly', cronExpression: '0 * * * *', timezone: 'UTC', enabled: true },
          },
        },
        {
          id: 'outlook_1',
          type: 'action',
          version: 1,
          position: { x: 370, y: 180 },
          data: {
            label: 'Search Outlook',
            nodeType: 'microsoft_outlook',
            config: { operation: 'search_messages', query: 'invoice' },
          },
        },
        {
          id: 'discord_1',
          type: 'action',
          version: 1,
          position: { x: 670, y: 180 },
          data: {
            label: 'Notify Discord',
            nodeType: 'discord_message',
            config: { content: 'Outlook inbox check completed.', username: 'Flow Studio' },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'outlook_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'outlook_1', target: 'discord_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
  {
    id: 'tpl_sharepoint_slack',
    name: 'SharePoint List Check → Slack Notification',
    description: 'Fetch SharePoint list items via Microsoft Graph and broadcast updates to Slack.',
    category: 'Integrations',
    tags: ['Data Sync', 'Notifications'],
    requiredProviders: ['microsoft', 'slack'],
    graph: {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 80, y: 180 },
          data: {
            label: 'Manual Check',
            nodeType: 'manual_trigger',
            config: { label: 'Check SharePoint', testPayload: {} },
          },
        },
        {
          id: 'sp_1',
          type: 'action',
          version: 1,
          position: { x: 370, y: 180 },
          data: {
            label: 'Get SharePoint Items',
            nodeType: 'microsoft_sharepoint',
            config: { operation: 'get_list_items', siteId: '', listId: '' },
          },
        },
        {
          id: 'slack_1',
          type: 'action',
          version: 1,
          position: { x: 670, y: 180 },
          data: {
            label: 'Notify Slack',
            nodeType: 'slack_message',
            config: { channel: '#updates', text: 'SharePoint list items fetched.' },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger_1', target: 'sp_1', sourceHandle: 'out', targetHandle: 'in' },
        { id: 'e2', source: 'sp_1', target: 'slack_1', sourceHandle: 'out', targetHandle: 'in' },
      ],
    },
  },
];
