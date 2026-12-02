export type BulkWorkflowAction = 'pause' | 'duplicate' | 'delete';

export function toggleWorkflowSelection(selectedIds: string[], workflowId: string): string[] {
  if (selectedIds.includes(workflowId)) {
    return selectedIds.filter((id) => id !== workflowId);
  }
  return [...selectedIds, workflowId];
}

export function areAllVisibleSelected(selectedIds: string[], visibleIds: string[]): boolean {
  if (visibleIds.length === 0) return false;
  const selectedSet = new Set(selectedIds);
  return visibleIds.every((id) => selectedSet.has(id));
}

export function areSomeVisibleSelected(selectedIds: string[], visibleIds: string[]): boolean {
  if (visibleIds.length === 0) return false;
  const selectedSet = new Set(selectedIds);
  return visibleIds.some((id) => selectedSet.has(id)) && !areAllVisibleSelected(selectedIds, visibleIds);
}

export function toggleSelectAllVisible(selectedIds: string[], visibleIds: string[]): string[] {
  if (visibleIds.length === 0) return selectedIds;
  const visibleSet = new Set(visibleIds);
  if (areAllVisibleSelected(selectedIds, visibleIds)) {
    return selectedIds.filter((id) => !visibleSet.has(id));
  }
  const merged = new Set(selectedIds);
  for (const id of visibleIds) {
    merged.add(id);
  }
  return Array.from(merged);
}

export function pruneSelection(selectedIds: string[], existingIds: string[]): string[] {
  if (selectedIds.length === 0) return selectedIds;
  const existingSet = new Set(existingIds);
  const next = selectedIds.filter((id) => existingSet.has(id));
  return next.length === selectedIds.length ? selectedIds : next;
}
