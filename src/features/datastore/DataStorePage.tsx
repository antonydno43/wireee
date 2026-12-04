import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

/**
 * DATA STORE (Feature: Data Store tables)
 *
 * Execution rows land in named data tables via the `data_store_append` node
 * and are queried by the `data_store_query` node. This page manages tables
 * and browses their rows.
 */

interface DataStoreTable {
  id: string;
  name: string;
  description: string;
  row_count: number;
  created_at: string;
}

interface DataStoreRow {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
}

export function DataStorePage() {
  const { addToast } = useAppStore();
  const [tables, setTables] = useState<DataStoreTable[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<DataStoreTable | null>(null);
  const [rows, setRows] = useState<DataStoreRow[]>([]);
  const [rowsLoading, setRowsLoading] = useState(false);

  const loadTables = async () => {
    try {
      const data = await apiFetch<{ tables: DataStoreTable[] }>('/api/data-store/tables');
      setTables(data.tables);
    } catch {
      setTables([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTables();
  }, []);

  const openTable = async (table: DataStoreTable) => {
    setSelected(table);
    setRowsLoading(true);
    try {
      const data = await apiFetch<{ rows: DataStoreRow[] }>(
        `/api/data-store/tables/${encodeURIComponent(table.id)}/rows`
      );
      setRows(data.rows);
    } catch {
      setRows([]);
    } finally {
      setRowsLoading(false);
    }
  };

  const clearTable = async () => {
    if (!selected) return;
    try {
      await apiFetch(`/api/data-store/tables/${encodeURIComponent(selected.id)}/rows`, { method: 'DELETE' });
      addToast({ type: 'success', title: 'Table cleared' });
      openTable(selected);
      loadTables();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Clear failed',
        message: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  };

  return (
    <div className="fs-canvas min-h-screen text-ink">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 py-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold font-display">Data Store</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Named tables that workflow runs can append to and query.
            </p>
          </div>
        </div>

        {loading ? (
          <p className="mt-8 text-sm text-slate-500 dark:text-slate-400">Loading data store...</p>
        ) : tables.length === 0 ? (
          <div className="fs-panel mt-8 p-8 text-center">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              No data tables yet. Add a <span className="font-semibold">Store Row</span> node in the workflow editor to
              create one.
            </p>
          </div>
        ) : (
          <div className="mt-8 grid gap-4 lg:grid-cols-[280px_1fr]">
            <div className="fs-panel p-2">
              <ul className="max-h-[70vh] overflow-y-auto">
                {tables.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => openTable(t)}
                      className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                        selected?.id === t.id
                          ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300'
                          : 'hover:bg-slate-100 dark:hover:bg-white/5'
                      }`}
                    >
                      <span className="font-semibold">{t.name}</span>
                      <span className="block text-xs text-slate-400">{t.row_count} rows</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="fs-panel p-4">
              {!selected ? (
                <p className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">Select a table.</p>
              ) : (
                <>
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <h2 className="font-semibold">{selected.name}</h2>
                    <button type="button" onClick={clearTable} className="fs-raised px-3 py-1.5 text-xs font-semibold">
                      Clear rows
                    </button>
                  </div>
                  {rowsLoading ? (
                    <p className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">Loading rows...</p>
                  ) : rows.length === 0 ? (
                    <p className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">No rows yet.</p>
                  ) : (
                    <div className="max-h-[60vh] overflow-auto rounded-xl">
                      <table className="w-full text-left text-xs">
                        <tbody>
                          {rows.map((r) => (
                            <tr key={r.id} className="border-b border-slate-100 dark:border-white/5">
                              <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                                {new Date(r.created_at).toLocaleString()}
                              </td>
                              <td className="px-3 py-2 font-mono">
                                {JSON.stringify(r.data).length > 220
                                  ? `${JSON.stringify(r.data).slice(0, 220)}…`
                                  : JSON.stringify(r.data)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
