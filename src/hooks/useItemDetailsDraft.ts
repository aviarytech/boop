import { localDateValue } from '../lib/localDate';
import { useState } from 'react';
import type { Doc } from '../../convex/_generated/dataModel';
function fields(item: Doc<'items'> & { assigneeDids?: string[] }) {
  return {
    name: item.name, description: item.description ?? '', url: item.url ?? '',
    dueDate: localDateValue(item.dueDate),
    hasRecurrence: !!item.recurrence,
    recurrenceFrequency: item.recurrence?.frequency ?? 'daily',
    recurrenceInterval: item.recurrence?.interval ?? 1,
    recurrenceEndDate: item.recurrence?.endDate ? new Date(item.recurrence.endDate).toISOString().split('T')[0] : '',
    priority: item.priority ?? '', selectedCategory: item.groceryAisle ?? '', assigneeDids: item.assigneeDids ?? (item.assigneeDid ? [item.assigneeDid] : []),
  };
}
export type ItemDetailsDraft = ReturnType<typeof fields>;
/** Remote refreshes update clean forms; they never erase a user's unsaved draft.
 * Keep the source document too so saving a dirty draft checks the version that
 * the user actually edited, rather than silently rebasing onto a newer one. */
export function useItemDetailsDraft(item: Doc<'items'> & { assigneeDids?: string[]; _localKey?: string }) {
  const [edit, setEdit] = useState<{ source: typeof item; draft: ItemDetailsDraft } | null>(null);
  if (edit && (edit.source._localKey ?? edit.source._id) !== (item._localKey ?? item._id)) {
    setEdit(null);
  }
  // Read clean fields directly so a remote date update has no stale render.
  const draft = edit?.draft ?? fields(item);
  const set = <K extends keyof ItemDetailsDraft>(key: K, value: ItemDetailsDraft[K]) => {
    setEdit(previous => ({
      source: previous?.source ?? item,
      draft: { ...(previous?.draft ?? fields(item)), [key]: value },
    }));
  };
  const getUnsent = () => {
    if (!edit) return {};
    const original = fields(edit.source);
    return Object.fromEntries(Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(original[key as keyof ItemDetailsDraft])));
  };
  return { draft, set, source: { current: edit?.source ?? item }, getUnsent, reset: () => setEdit(null) };
}
