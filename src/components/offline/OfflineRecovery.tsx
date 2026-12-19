import { useEffect, useRef, useState } from 'react';
import { useConvex } from 'convex/react';
import { useAuth } from '../../hooks/useAuth';
import { useOffline } from '../../hooks/useOffline';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { localDateValue } from '../../lib/localDate';
import { itemUpdateEntries, exportSavedEdits, rebaseOperation, resolveOperationId, discardCascade, discardOperation, type OfflineItem, type QueuedMutation } from '../../lib/offline';
import { authErrorData } from '../../../convex/lib/authError';
import { exportIdentifiedLegacyWork, hasLegacyWork } from '../../lib/legacyOffline';

const labels: Record<string, string> = {
  checked: 'Completed', tags: 'Tag IDs', name: 'Title', description: 'Notes', dueDate: 'Due date', url: 'Link', priority: 'Priority',
  recurrence: 'Recurrence', groceryAisle: 'Column or aisle', order: 'Position',
  assigneeDids: 'Assignees', assigneeDid: 'Assignee', draftFields: 'Unsent fields',
};

function emptyUpdate(m: QueuedMutation) {
  return m.type === 'updateItem' && !m.legacyRecoveryPending && !itemUpdateEntries(m.payload).length;
}

function SavedEdit({ edit }: { edit: QueuedMutation }) {
  if (edit.legacyRecoveryPending) return <p>Older edit retained for recovery</p>;
  if (edit.type !== 'updateItem') return <pre className="whitespace-pre-wrap break-all">{edit.type}: {JSON.stringify(edit.payload, null, 2)}</pre>;
  const entries = itemUpdateEntries(edit.payload);
  return <>
    <p className="font-semibold">Item {String(edit.payload.itemId ?? '')}</p>
    {entries.length ? <ItemFields entries={entries} saved /> : <p>No field changes saved. Tags are saved separately.</p>}
  </>;
}

function ItemFields({ entries, saved = false }: { entries: [string, unknown][]; saved?: boolean }) {
  return <dl className="space-y-1">
    {entries.map(([key, value]) => {
      if (value === undefined) return null;
      const field = key.replace(/^clear([A-Z])/, (_, initial: string) => initial.toLowerCase());
      const empty = field !== key || value === '' || (Array.isArray(value) && value.length === 0);
      const display = field === 'dueDate' && typeof value === 'number' ? localDateValue(value)
        : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
      return <div key={key}>
        <dt className="font-semibold">{labels[field] ?? field}</dt>
        <dd className="max-h-40 overflow-auto whitespace-pre-wrap break-words">
          {empty ? <em>{saved ? 'Clear this field' : 'None'}</em> : display}
        </dd>
      </div>;
    })}
  </dl>;
}

function CurrentItem({ item }: { item: OfflineItem }) {
  const { name, checked, description, url, priority, dueDate, recurrence, groceryAisle, order, assigneeDids, tags } = item;
  return <ItemFields entries={Object.entries({
    name, checked, description, url, priority, dueDate, recurrence, groceryAisle, order, assigneeDids, tags,
  })} />;
}

function download(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function OfflineRecovery() {
  const { accountId, operations, manualSync, pendingCount } = useOffline();
  const { token } = useAuth();
  const convex = useConvex();
  const [legacy, setLegacy] = useState(false);
  const [message, setMessage] = useState('');
  const [discard, setDiscard] = useState<{ accountId: string; token: string | null | undefined; operationId: string }>();
  const [discarding, setDiscarding] = useState(false);
  const discardPanel = useRef<HTMLDivElement>(null);
  const reviewPanel = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [review, setReview] = useState<{ accountId: string; mutation: QueuedMutation; items: OfflineItem[] }>();
  useEffect(() => { if (discard) discardPanel.current?.focus(); }, [discard]);
  useEffect(() => { if (review) reviewPanel.current?.focus(); }, [review]);
  const current = useRef({ accountId, token }); current.current = { accountId, token };
  const isCurrent = () => mounted.current && current.current.accountId === accountId && current.current.token === token;
  useEffect(() => { void hasLegacyWork().then(setLegacy); }, []);
  useEffect(() => { setReview(undefined); setDiscard(undefined); setMessage(''); setDiscarding(false); }, [accountId, token]);
  useEffect(() => {
    if (review && operations.find(m => m.operationId === review.mutation.operationId)?.denied) setReview(undefined);
  }, [operations, review]);
  if (!accountId || (!pendingCount && !legacy)) return null;
  const pending = operations.filter(m => m.state !== 'acked');
  const inspect = async (mutation: QueuedMutation) => {
    setReview(undefined); setMessage('');
    try {
      const items = await Promise.all(mutation.expected.map(e => convex.query(api.items.getItemForSync, { itemId: resolveOperationId(e.id, operations) as Id<'items'>, authToken: token ?? undefined })));
      if (isCurrent()) setReview({ accountId, mutation, items });
    } catch (error) { if (isCurrent()) setMessage(authErrorData(error)?.code === 'FORBIDDEN'
      ? 'One or more items were deleted or are no longer available to your account. Export the saved edits, or discard this edit and its dependent edits.'
      : 'Cannot load the current version. The saved edit is still available to export.'); }
  };
  const discardRoot = discard?.accountId === accountId && discard.token === token
    ? operations.find(m => m.operationId === discard.operationId && (m.state === 'conflict' || m.state === 'failed')) : undefined;
  const discardEdits = discardRoot ? discardCascade(operations, discardRoot.operationId) : [];
  const reviewDependents = review ? discardCascade(operations, review.mutation.operationId).filter(m => m.operationId !== review.mutation.operationId) : [];
  const confirmDiscard = async () => {
    if (!isCurrent() || !discardRoot || discarding) return;
    setDiscarding(true);
    try {
      await discardOperation(accountId, discardRoot.operationId, discardEdits.map(m => m.operationId), isCurrent);
      if (isCurrent()) { setDiscard(undefined); setReview(undefined); setMessage('Saved edits discarded from this device.'); }
    } catch (error) {
      if (isCurrent()) setMessage(error instanceof Error ? error.message : 'Discard failed. Saved edits are still available.');
    } finally { if (isCurrent()) setDiscarding(false); }
  };
  const exportLegacy = async () => {
    try {
      const identity = await convex.query(api.items.getOfflineAccount, { authToken: token ?? undefined });
      if (identity.accountId !== accountId || !isCurrent()) return;
      const edits = await exportIdentifiedLegacyWork(identity);
      if (!isCurrent()) return;
      if (edits.length) download({ notice: 'Review before manually re-entering. Some edits may already have reached the server. Original records remain saved.', edits }, 'boop-legacy-edits.json');
      setMessage(edits.length ? 'Your identifiable legacy edits were exported. Review them against your lists before re-entering them. Originals remain saved.' : 'No legacy edits could be attributed to this account. Try the original account. Unattributed edits remain retained on this device and are not displayed.');
    } catch { if (isCurrent()) setMessage('Connect and sign in to verify ownership before exporting legacy edits.'); }
  };
  return <details className="fixed bottom-4 right-4 z-50 max-w-[min(28rem,calc(100vw-2rem))] break-words rounded-lg border border-[var(--boop-line)] bg-[var(--boop-card)] p-3 text-sm text-[var(--boop-ink)] shadow-lg">
    <summary className="cursor-pointer">{pendingCount ? `${pendingCount} saved edit(s) awaiting sync` : 'Older offline edits retained'}</summary>
    <div className="max-h-96 overflow-auto space-y-3 pt-3">
      {pendingCount > 0 && <>
        {pending.some(m => m.state === 'failed') && <button className="underline mr-3" onClick={() => void manualSync()}>Retry failed edits</button>}
        <button className="underline" onClick={() => download(exportSavedEdits(pending), 'boop-saved-edits.json')}>Export saved edits</button>
      </>}
      {pending.map(m => <div key={m.operationId} className="border-t pt-2">
        {m.type === 'updateItem' || m.legacyRecoveryPending
          ? <SavedEdit edit={m} />
          : <p>{m.type}: {String(m.payload.name ?? m.payload.itemId ?? 'Selected items')}</p>}
        <p>{m.error ?? 'Waiting for sync or a preceding edit'}</p>
        {m.state === 'conflict' && !m.denied && <button className="underline mr-3" onClick={() => void inspect(m)}>Review conflict</button>}
        {(m.state === 'conflict' || m.state === 'failed') && <button className="underline" onClick={() => { setDiscard({ accountId, token, operationId: m.operationId }); setMessage(''); }}>Discard saved edit</button>}
      </div>)}
      {discard?.accountId === accountId && discard.token === token && <div ref={discardPanel} tabIndex={-1} role="alertdialog" aria-labelledby="discard-edits-title" className="border p-2 space-y-2">
        <p id="discard-edits-title">Discard saved edits?</p>
        {discardRoot ? <>
          {emptyUpdate(discardRoot) && discardEdits.length === 1 && <p>This entry contains no field changes. Discarding it leaves your saved notes and tags on the server unchanged.</p>}
          <p>This permanently removes {discardEdits.length} saved edit(s) from this device, including {discardEdits.length - 1} dependent edit(s). You cannot undo this or retry discarded edits.</p>
          {discardEdits.map(m => <div key={m.operationId} className="border-t pt-1"><SavedEdit edit={m} /></div>)}
          {discardEdits.some(m => m.legacyRecoveryPending) && <p>Some older edits cannot be exported safely. Discarding also permanently removes their retained values.</p>}
          <p>This does not undo edits already sent to the server. A request sent before a connection failure may still finish. Export these edits first if you want to keep a copy.</p>
          <button className="underline mr-3" onClick={() => download(exportSavedEdits(discardEdits), 'boop-discarded-edits-backup.json')}>Export these edits</button>
          <button className="underline mr-3" disabled={discarding} onClick={() => void confirmDiscard()}>Discard edits</button>
        </> : <p>This edit changed or is already syncing. Review the saved edits again before discarding.</p>}
        <button className="underline" disabled={discarding} onClick={() => setDiscard(undefined)}>Cancel discard</button>
      </div>}
      {review?.accountId === accountId && operations.some(m => m.operationId === review.mutation.operationId && !m.denied && m.state === 'conflict') && <div ref={reviewPanel} tabIndex={-1} className="border p-2">
        <p className="font-bold">Current server version</p>
        {review.items.map(item => <CurrentItem key={item._id} item={item} />)}
        <p className="mt-3 font-bold">Your saved edit</p>
        <SavedEdit edit={review.mutation} />
        {/* Later edits that build on this one are reapplied with it. Show them,
            so none overwrites the newer server version without being reviewed. */}
        {reviewDependents.length > 0 && <><p>Later edits applied with it</p>{reviewDependents.map(m => <div key={m.operationId} className="border-t pt-1"><SavedEdit edit={m} /></div>)}</>}
        {emptyUpdate(review.mutation) && !reviewDependents.length
          ? <p>There is nothing to apply. Choose “Discard saved edit” to remove this empty entry from this device.</p>
          : <button className="underline" onClick={async () => {
            try {
              if (!isCurrent()) return;
              await rebaseOperation(accountId, review.mutation.id!, review.items);
              if (isCurrent()) { setReview(undefined); await manualSync(); }
            } catch (error) {
              if (isCurrent()) setMessage(error instanceof Error ? error.message : 'Recovery failed');
            }
          }}>{reviewDependents.length ? `Apply ${reviewDependents.length + 1} saved edits to this version` : 'Apply saved edit to this version'}</button>}
      </div>}
      {legacy && <div className="border-t pt-2"><p>Older offline edits are retained on this device. They have no verified account binding and will not replay automatically.</p><button className="underline" onClick={() => void exportLegacy()}>Export my identifiable legacy edits</button><p>Sign in to the original account to export and manually review its edits. Unattributed entries stay retained and hidden.</p></div>}
      {message && <p role="status">{message}</p>}
    </div>
  </details>;
}
