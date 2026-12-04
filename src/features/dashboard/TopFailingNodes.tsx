import { TrendingDown } from 'lucide-react';

/**
 * E4 — Top Failing Nodes card.
 *
 * Bar list of the most frequently failing node types over the last 7 days
 * (from GET /api/dashboard `top_failing_nodes`). Rendered only when the
 * backend reports at least one failing node type.
 */

export interface FailingNodeStat {
  node_type: string;
  count: number;
}

interface TopFailingNodesProps {
  items: FailingNodeStat[];
}

function formatNodeTypeLabel(nodeType: string): string {
  const cleaned = (nodeType || '').replace(/_/g, ' ').trim();
  if (!cleaned) return 'Unknown node';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function TopFailingNodes({ items }: TopFailingNodesProps) {
  const top = items.slice(0, 5);
  const maxCount = Math.max(...top.map((item) => item.count), 1);

  return (
    <section
      aria-label="Top failing node types"
      data-testid="top-failing-nodes"
      className="rounded-xl fs-panel p-5"
    >
      <div className="flex items-start justify-between gap-2 mb-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <TrendingDown className="w-4 h-4 text-rose-500 dark:text-rose-400 shrink-0" />
            Top Failing Nodes
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Most frequent failing node types · last 7 days
          </p>
        </div>
      </div>

      <ul className="space-y-3">
        {top.map((item, idx) => {
          const pct = Math.max(6, Math.round((item.count / maxCount) * 100));
          const barColor =
            idx === 0 ? 'bg-rose-500' : idx === 1 ? 'bg-rose-400' : 'bg-amber-400';
          return (
            <li key={item.node_type} data-testid={`top-failing-node-${item.node_type}`}>
              <div className="flex items-center justify-between gap-3 mb-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                  {formatNodeTypeLabel(item.node_type)}
                </span>
                <span
                  className={`text-xs tabular-nums shrink-0 font-medium ${
                    idx === 0 ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {item.count} failure{item.count === 1 ? '' : 's'}
                </span>
              </div>
              <div className="h-1.5 rounded-full fs-inset overflow-hidden">
                <div
                  className={`h-full rounded-full ${barColor}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
