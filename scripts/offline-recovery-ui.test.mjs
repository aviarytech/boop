import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { loadReplayModules, replayFixture } from './helpers/replay-fixture.mjs';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { render, fireEvent, act, waitFor, cleanup } = await import('@testing-library/react');
const fixture = globalThis.__recoveryUI = { user: null, token: null, client: null };
await build({ entryPoints: ['src/components/offline/OfflineRecovery.tsx', 'src/hooks/useOffline.tsx', 'src/lib/offline.ts', 'src/lib/sync.ts'], outdir: 'tmp/offline-recovery-ui', outbase: '.', bundle: true, jsx: 'automatic', splitting: true, platform: 'node', format: 'esm', outExtension: { '.js': '.mjs' }, external: ['react', 'react/jsx-runtime', 'convex/*', 'idb'], plugins: [{ name: 'recovery-context', setup(b) {
  b.onResolve({ filter: /\/useAuth$|\/network$|^convex\/react$/ }, args => ({ path: args.path, namespace: 'fixture' }));
  b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: path.endsWith('/useAuth') ? 'export const useAuth=()=>globalThis.__recoveryUI;' : path.endsWith('/network') ? 'export const getNetworkStatus=()=>false;export const onNetworkChange=()=>()=>{};' : 'export const useConvex=()=>globalThis.__recoveryUI.client;' }));
} }] });
const load = p => import(pathToFileURL(`${process.cwd()}/tmp/offline-recovery-ui/${p}.mjs`));
const { OfflineRecovery } = await load('src/components/offline/OfflineRecovery');
const { useOffline } = await load('src/hooks/useOffline');
const store = await load('src/lib/offline');
const { syncManager } = await load('src/lib/sync');
const modules = await loadReplayModules('recovery-ui-backend');
const { openDB } = await import('idb');
const legacy = await openDB('lisa-offline', 1, { upgrade(db) { db.createObjectStore('mutations', { autoIncrement: true }); } });
legacy.close();
function App() { const state = useOffline(); return React.createElement(React.Fragment, null, React.createElement('div', { 'data-testid': 'sync-state' }, `${state.pendingCount}:${state.syncStatus.status}`), React.createElement(OfflineRecovery)); }
async function setup(edits = ['Root', 'Child', 'Grandchild'].map(name => ({ name }))) {
  const f = await replayFixture(modules), account = f.session.accountId;
  fixture.user = f.owner.user; fixture.token = f.session.token;
  fixture.client = { query: async (_ref, args) => {
    if (args.listId) return [{ _id: 'T1', name: 'Produce' }];
    if (args.dids) return { 'did:helper': { displayName: 'Alex' } };
    return f.call('items', 'getItemForSync', args);
  } };
  const source = structuredClone(f.rows.items);
  for (const fields of edits) await store.queueMutation(account, { type: 'updateItem', payload: { itemId: 'I1', ...fields } }, source);
  const operations = await store.getOperations(account);
  await store.saveOperation(account, { ...operations[0], state: 'conflict' });
  const view = render(React.createElement(App));
  await waitFor(() => assert.ok(view.getByText(`${edits.length} saved edit(s) awaiting sync`)));
  fireEvent.click(view.getByText(`${edits.length} saved edit(s) awaiting sync`));
  return { f, account, source, operations, view };
}
for (const unavailable of ['deleted', 'inaccessible']) test(`rendered ${unavailable} target recovery offers safe export and confirmed cascade discard without a server version`, async () => {
  const { f, account, operations, view } = await setup();
  try {
    if (unavailable === 'deleted') f.rows.items.length = 0;
    else { f.rows.lists[0].ownerDid = f.collaborator.user.did; f.rows.publications.length = 0; }
    fireEvent.click(view.getByText('Review conflict'));
    await waitFor(() => assert.match(view.getByRole('status').textContent, /deleted or are no longer available/));
    assert.equal(view.queryByText('Apply saved edit to this version'), null);
    fireEvent.click(view.getByText('Discard saved edit'));
    assert.match(view.getByRole('alertdialog').textContent, /3 saved edits.*2 dependent edits/);
    assert.ok(view.getByText('Export these edits'));
    fireEvent.click(view.getByText('Cancel discard'));
    assert.equal((await store.getOperations(account)).length, 3);
    fireEvent.click(view.getByText('Discard saved edit'));
    // A prior sync error must disappear along with the last discarded chain.
    await act(async () => { await syncManager.sync({ mutation: async () => { throw Error('Connection lost'); } }, f.session); });
    fireEvent.click(view.getByText('Discard edits'));
    await waitFor(() => assert.equal(view.getByTestId('sync-state').textContent, '0:idle'));
    assert.deepEqual(await store.getOperations(account), []);
    assert.equal(view.queryByRole('alertdialog'), null);
    await store.saveOperation(account, { ...operations[1], state: 'failed' });
    assert.deepEqual(await store.getOperations(account), []);
  } finally { view.unmount(); cleanup(); }
});
for (const transition of ['retry', 'rebase']) test(`rendered discard confirmation becomes invalid after ${transition}`, async () => {
  const { account, source, operations, view } = await setup();
  try {
    fireEvent.click(view.getByText('Discard saved edit'));
    await act(async () => {
      if (transition === 'rebase') await store.rebaseOperation(account, operations[0].id, source);
      else { await store.saveOperation(account, { ...operations[0], state: 'failed' }); await store.prepareOperationForSync(account, operations[0].id, operations[0].operationId); }
    });
    await waitFor(() => assert.match(view.getByRole('alertdialog').textContent, /changed or is already syncing/));
    assert.equal(view.queryByText('Discard edits'), null);
    assert.equal((await store.getOperations(account)).length, 3);
  } finally { view.unmount(); cleanup(); }
});
test('switching accounts closes the discard dialog and suppresses late inspection output', async () => {
  const { account, view } = await setup();
  let release;
  fixture.client.query = () => new Promise(resolve => { release = resolve; });
  try {
    fireEvent.click(view.getByText('Review conflict'));
    fireEvent.click(view.getByText('Discard saved edit'));
    const other = `${account}-other`;
    await store.queueMutation(other, { type: 'addItem', payload: { listId: 'L2', name: 'Other account edit', createdAt: 1 } });
    fixture.user = { turnkeySubOrgId: other, did: 'did:other' }; fixture.token = 'other-token';
    view.rerender(React.createElement(App));
    await waitFor(() => assert.ok(view.getByText('1 saved edit(s) awaiting sync')));
    await act(async () => { release({ _id: 'I1', name: 'Private previous account version' }); });
    assert.equal(view.queryByRole('alertdialog'), null);
    assert.equal(view.queryByText('Current server version'), null);
    assert.equal((await store.getOperations(account)).length, 3);
    assert.equal((await store.getOperations(other)).length, 1);
  } finally { view.unmount(); cleanup(); }
});

test('revocation clears a previously inspected server snapshot and keeps only independent local export/discard', async () => {
  const { account, operations, view } = await setup();
  try {
    fireEvent.click(view.getByText('Review conflict'));
    await waitFor(() => assert.ok(view.getByText('Current server version')));
    await act(async () => { await store.denyOperation(account, operations[0].operationId); });
    assert.ok((await store.getOperations(account)).every(m => m.denied), JSON.stringify(await store.getOperations(account)));
    await waitFor(() => assert.ok(!view.queryByText('Current server version'), view.container.textContent));
    assert.equal(view.queryByText('Apply saved edit to this version'), null);
    assert.equal(view.queryByText('Review conflict'), null);
    assert.ok(view.getByText('Export saved edits'));
    assert.equal(view.getAllByText('Discard saved edit').length, 3);
    await act(async () => { await store.retryOperations(account); });
    assert.ok((await store.getOperations(account)).every(m => m.denied));
  } finally { view.unmount(); cleanup(); }
});

test('an old ID-only conflict can be removed locally without retrying or rewriting the server version', async () => {
  const { f, account, operations, view } = await setup([{ name: 'Placeholder' }]);
  try {
    // An old client stored a row that new clients will no longer enqueue.
    await act(async () => store.saveOperation(account, {
      ...operations[0], state: 'conflict', payload: { itemId: 'I1' }, authoredFields: ['itemId'],
    }));
    Object.assign(f.rows.items[0], { description: 'Already saved notes', tags: ['T1'] });
    const before = structuredClone(f.rows.items);
    await waitFor(() => assert.ok(view.getByText(/No field changes saved/)));
    assert.equal(view.queryByText('Retry failed edits'), null);
    fireEvent.click(view.getByText('Review conflict'));
    await waitFor(() => assert.ok(view.getByText(/nothing to apply/)));
    assert.match(view.container.textContent, /Already saved notes/);
    assert.equal(view.queryByText('Apply saved edit to this version'), null);
    fireEvent.click(view.getByText('Discard saved edit'));
    assert.doesNotMatch(view.getByRole('alertdialog').textContent, /0 dependent|edit\(s\)/);
    assert.match(view.getByRole('alertdialog').textContent, /notes and tags on the server unchanged/);
    assert.equal((await store.getQueuedMutations(account)).length, 1);
    fireEvent.click(view.getByText('Discard edits'));
    await waitFor(() => assert.equal(view.getByTestId('sync-state').textContent, '0:idle'));
    assert.deepEqual(await store.getOperations(account), []);
    assert.deepEqual(f.rows.items, before);
  } finally { view.unmount(); cleanup(); }
});

test('review and discard identify saved notes, clears and the dependent edit at risk', async () => {
  const { f, account, view } = await setup([{ description: 'Local notes', clearUrl: true }, { priority: 'high' }]);
  try {
    f.rows.items[0].url = 'https://example.test/current';
    fireEvent.click(view.getByText('Review conflict'));
    await waitFor(() => assert.ok(view.getByText('Apply 2 saved edits to this version')));
    assert.match(view.container.textContent, /example.test\/current/);
    fireEvent.click(view.getByText('Discard saved edit'));
    const dialog = view.getByRole('alertdialog').textContent;
    assert.match(dialog, /1 dependent edit/);
    assert.match(dialog, /NotesLocal notes/);
    assert.match(dialog, /LinkClear this field/);
    assert.match(dialog, /Priorityhigh/);
    fireEvent.click(view.getByText('Cancel discard'));
    assert.equal((await store.getQueuedMutations(account)).length, 2);
  } finally { view.unmount(); cleanup(); }
});

test('an empty older entry with a dependent change never offers to discard it as harmless', async () => {
  const { account, operations, view } = await setup([{ name: 'Placeholder' }, { description: 'Keep these notes' }]);
  try {
    await act(async () => store.saveOperation(account, {
      ...operations[0], state: 'conflict', payload: { itemId: 'I1' }, authoredFields: ['itemId'],
    }));
    await waitFor(() => assert.ok(view.getByText(/No field changes saved/)));
    fireEvent.click(view.getByText('Review conflict'));
    await waitFor(() => assert.ok(view.getByText('Apply 2 saved edits to this version')));
    assert.equal(view.queryByText(/nothing to apply/), null);
    fireEvent.click(view.getByText('Discard saved edit'));
    const dialog = view.getByRole('alertdialog').textContent;
    assert.doesNotMatch(dialog, /notes and tags on the server unchanged/);
    assert.match(dialog, /1 dependent edit/);
    assert.match(dialog, /Keep these notes/);
    assert.equal((await store.getQueuedMutations(account)).length, 2);
  } finally { view.unmount(); cleanup(); }
});

test('review resolves current names and shows missing values beside clears', async () => {
  const { f, view } = await setup([{ clearUrl: true, name: 'Rename' }]);
  try {
    Object.assign(f.rows.items[0], { tags: ['T1'], assigneeDid: 'did:helper', recurrence: { frequency: 'weekly', interval: 2 } });
    fireEvent.click(view.getByText('Review conflict'));
    await waitFor(() => assert.ok(view.getByText('Current server version')));
    const text = view.container.textContent;
    assert.match(text, /TagsProduce/);
    assert.match(text, /AssigneesAlex/);
    assert.match(text, /RecurrenceEvery 2 weeks/);
    assert.match(text, /LinkNone/);
    assert.match(text, /LinkClear this field/);
  } finally { view.unmount(); cleanup(); }
});
