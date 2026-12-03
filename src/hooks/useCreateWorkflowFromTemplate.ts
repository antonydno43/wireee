import { useCallback } from 'react';
import { apiFetch } from '../lib/api';
import { useRouter } from '../lib/router';
import { useAppStore } from '../stores/useAppStore';
import { WORKFLOW_TEMPLATES } from '../core/templates';

/**
 * Shared "create workflow (optionally from a template)" action used by the
 * dashboard and the templates page. Keeps the POST /api/workflows payload and
 * the navigate-to-editor flow in one place.
 */
export function useCreateWorkflowFromTemplate() {
  const { addToast } = useAppStore();
  const { navigate } = useRouter();

  return useCallback(
    async (templateId?: string): Promise<string | null> => {
      const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === templateId);
      try {
        const res = await apiFetch<{ id: string }>('/api/workflows', {
          method: 'POST',
          body: JSON.stringify({
            name: tpl ? tpl.name : 'Untitled Automation',
            description: tpl ? tpl.description : '',
            tags: tpl ? tpl.tags : [],
            graph: tpl?.graph,
          }),
        });
        if (tpl) {
          addToast({ type: 'success', title: `Created "${tpl.name}"` });
        }
        navigate(`/workflows/${res.id}/editor`);
        return res.id;
      } catch (err) {
        addToast({
          type: 'error',
          title: 'Could not create workflow',
          message: err instanceof Error ? err.message : 'Unknown error',
        });
        return null;
      }
    },
    [addToast, navigate]
  );
}
