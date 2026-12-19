import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { getFunctionName } from 'convex/server';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { loadReplayModules, replayFixture } from './helpers/replay-fixture.mjs';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement: h } = await import('react');
const { MemoryRouter } = await import('react-router-dom');
const { render, fireEvent, waitFor, cleanup, act } = await import('@testing-library/react');
const modules = await loadReplayModules('item-details-replay');
for (const name of ['assignees', 'tags']) {
  const outfile = `tmp/item-details-${name}.mjs`;
  await build({ entryPoints: [`convex/${name}.ts`], outfile, bundle: true, platform: 'node', format: 'esm', external: ['convex/*'] });
  modules[name] = await import(pathToFileURL(`${process.cwd()}/${outfile}`));
}

// Render the real modal, portal, and all server-only child components. Only
// transport/context boundaries are replaced; reject invalid IDs even when the
// backend is reachable but the create has not yet been acknowledged.
await build({ stdin: { contents: 'export { ItemDetailsModal } from "./src/components/ItemDetailsModal"; export { NestedListItem } from "./src/components/NestedListItem"; export { useOptimisticItems } from "./src/hooks/useOptimisticItems"; export { matchesItemId } from "./src/lib/optimisticItems";', resolveDir: process.cwd() }, outfile: 'tmp/item-details-offline.mjs', bundle: true, jsx: 'automatic', platform: 'node', format: 'esm', packages: 'external', define: { 'import.meta.env.MODE': '"test"' }, plugins: [{ name: 'detail-contexts', setup(b) {
  b.onResolve({ filter: /^convex\/react$/ }, args => args.importer.endsWith('/ItemDetailsModal.tsx') ? { path: args.path, namespace: 'detail-fixture' } : undefined);
  b.onResolve({ filter: /\/(authenticatedConvex|useOffline|useSettings|useAuth|useCurrentUser|originals|observability)$/ }, args => ({ path: args.path, namespace: 'detail-fixture' }));
  b.onLoad({ filter: /.*/, namespace: 'detail-fixture' }, ({ path }) => ({ contents:
    path === 'convex/react' ? 'export const useConvexConnectionState=()=>({isWebSocketConnected:globalThis.__detailFixture.connected ?? true});' :
    path.endsWith('/authenticatedConvex') ? `export const useQuery=(ref,args)=>globalThis.__detailFixture.query(ref,args); export const useMutation=ref=>args=>globalThis.__detailFixture.mutate(ref,args); export const useAction=useMutation; export const sessionArgs=(ref,args)=>args;` :
    path.endsWith('/useOffline') ? 'export const useOffline=()=>globalThis.__detailFixture.offline;' :
    path.endsWith('/useAuth') ? 'export const useAuth=()=>({token:null});' :
    path.endsWith('/useSettings') ? 'export const useSettings=()=>({haptic:()=>{}});' :
    path.endsWith('/useCurrentUser') ? 'export const useCurrentUser=()=>({did:globalThis.__detailFixture.did});' :
    path.endsWith('/observability') ? 'export const recordLatencyMs=()=>{};' :
    'export const verifyList=async()=>null;export const isLegacyAssetDid=d=>!!d&&!d.startsWith("did:vh:");export const mintList=async()=>{};export const buildListSnapshot=(name,items)=>({name,items});export const recordPublishedVersion=async()=>({});export const setListAuthorSource=()=>{};export const getListAuthor=async()=>null;export class ListNotAuthorableError extends Error {}',
  }));
} }] });
const { ItemDetailsModal, NestedListItem, useOptimisticItems, matchesItemId } = await import(pathToFileURL(`${process.cwd()}/tmp/item-details-offline.mjs`));
for (const acknowledgeWhileEditing of [false, true]) {
  test(`rendered temporary details preserve and queue edits ${acknowledgeWhileEditing ? 'across reconnect acknowledgment' : 'while offline'}`, async () => {
    const f = await replayFixture(modules);
    const account = f.session.accountId;
    const store = modules.offline;
    await store.queueMutation(account, { type: 'addItem', payload: { listId: 'L1', name: 'Draft original', createdAt: 1, createdByDid: f.owner.user.did } });
    const source = modules.optimistic.projectItems([], await store.getOperations(account), 'L1')[0];
    const calls = [];
    const validate = (ref, args) => {
      const name = getFunctionName(ref);
      assert.ok(!JSON.stringify(args).includes('temp-'), `${name} sent a temporary ID`);
      calls.push({ name, args });
      return name;
    };
    globalThis.__detailFixture = {
      did: f.owner.user.did,
      offline: { isOnline: false, queueMutation: (mutation, snapshots) => store.queueMutation(account, mutation, snapshots) },
      query(ref, args) {
        if (args === 'skip') return undefined;
        const name = validate(ref, args);
        if (name === 'lists:getList') return f.rows.lists[0];
        if (name === 'users:getUsersByDids') return {};
        return [];
      },
      mutate(ref, args) { validate(ref, args); throw Error('Draft edits must use the durable queue'); },
    };
    let closed = false;
    const props = { userDid: f.owner.user.did, canEdit: true, onClose: () => { closed = true; } };
    const tree = item => h(MemoryRouter, null, h(ItemDetailsModal, { ...props, item }));
    const view = render(tree(source));
    try {
      assert.equal(view.getByRole('button', { name: /notes/i }).disabled, true);
      assert.equal(view.queryByRole('button', { name: 'Originals Provenance' }), null);
      fireEvent.change(view.getByDisplayValue('Draft original'), { target: { value: 'Draft edited' } });
      fireEvent.click(view.getByRole('button', { name: /High/ }));
      fireEvent.change(view.getByRole('combobox'), { target: { value: f.owner.user.did } });
      if (acknowledgeWhileEditing) {
        globalThis.__detailFixture.offline.isOnline = true;
        view.rerender(tree({ ...source })); // connected, create still in flight
        await new modules.sync.SyncManager().sync(f.client, f.session);
        const current = modules.optimistic.projectItems([], await store.getOperations(account), 'L1')[0];
        assert.ok(!current._id.startsWith('temp-'));
        view.rerender(tree(current));
        assert.equal(view.getByDisplayValue('Draft edited').value, 'Draft edited');
        assert.equal(view.getByRole('button', { name: /notes/i }).disabled, false);
        assert.ok(view.getByRole('button', { name: 'Originals Provenance' }));
        for (const name of ['bitcoinAnchors:getItemAnchors', 'attachments:getAttachmentUrls', 'comments:getItemComments', 'items:getSubItems', 'tags:getListTags']) {
          assert.ok(calls.some(call => call.name === name), `${name} should resume with the server ID`);
        }
      } else {
        assert.ok(!calls.some(call => call.args.itemId || call.args.parentId));
      }
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(() => assert.equal(closed, true));
      const operations = await store.getOperations(account);
      const edit = operations.find(op => op.type === 'updateItem');
      assert.equal(edit.payload.name, 'Draft edited');
      assert.equal(edit.payload.priority, 'high');
      assert.deepEqual(edit.payload.assigneeDids, [f.owner.user.did]);
      assert.ok(edit.expected.some(expected => expected.predecessor === source._operationId));
      await new modules.sync.SyncManager().sync(f.client, f.session);
      assert.equal((await store.getQueuedMutations(account)).length, 0);
      const created = f.rows.items.find(item => item.name === 'Draft edited');
      assert.equal(created.priority, 'high');
      assert.equal(created.assigneeDid, f.owner.user.did);
    } finally { view.unmount(); cleanup(); }
  });
}

for (const receiptSource of ['live', 'cache']) {
  test(`open row modal survives ${receiptSource} create receipt before mutation response and queue observer`, async () => {
    const f = await replayFixture(modules);
    const store = modules.offline;
    const accountId = f.session.accountId;
    await store.queueMutation(accountId, { type: 'addItem', payload: { listId: 'L1', name: 'Draft regression', createdAt: 1, createdByDid: f.owner.user.did } });
    const operations = await store.getOperations(accountId);
    const tempId = `temp-${operations[0].operationId}`;
    const state = globalThis.__detailFixture = {
      did: f.owner.user.did, snapshot: undefined,
      offline: { accountId, operations, isOnline: false, queueMutation: (m, snapshots) => store.queueMutation(accountId, m, snapshots) },
      query(ref, args) {
        if (args === 'skip') return undefined;
        const name = getFunctionName(ref);
        assert.ok(!JSON.stringify(args).includes('temp-'), `${name} sent temporary ID`);
        if (name === 'items:getListItemsForReplay') return state.snapshot;
        if (name === 'lists:getList') return f.rows.lists[0];
        if (name === 'users:getUsersByDids') return {};
        return [];
      },
      mutate() { throw Error('Unexpected direct mutation'); },
    };
    let projected;
    function Rows() {
      const { items } = useOptimisticItems('L1');
      projected = items;
      return items.map(item => h(NestedListItem, { key: item._localKey ?? item._id, item, userDid: f.owner.user.did, canEdit: true }));
    }
    const tree = () => h(MemoryRouter, null, h(Rows));
    const view = render(tree());
    let releaseResponse;
    const responseGate = new Promise(resolve => { releaseResponse = resolve; });
    let sync;
    try {
      fireEvent.click(view.getByText('Draft regression'));
      const input = await view.findByDisplayValue('Draft regression');
      fireEvent.click(view.getByRole('button', { name: /High/ }));
      let committed;
      const commitGate = new Promise(resolve => { committed = resolve; });
      sync = new modules.sync.SyncManager().sync({ mutation: async (...args) => {
        const result = await f.client.mutation(...args);
        committed();
        await responseGate;
        return result;
      } }, f.session);
      await commitGate;
      const snapshot = await f.call('items', 'getListItemsForReplay', { listId: 'L1', operationIds: operations.map(m => m.operationId) });
      assert.equal(operations[0].ack, undefined, 'queue observer still lacks create result');
      state.offline.isOnline = true;
      if (receiptSource === 'live') {
        state.snapshot = snapshot;
        view.rerender(tree());
      } else {
        await act(async () => {
          await store.cacheListSnapshot(accountId, 'L1', snapshot.items, snapshot.acknowledgments);
          state.offline.operations = [...operations]; // refresh cache while observer remains stale
          view.rerender(tree());
        });
      }
      await waitFor(() => assert.ok(projected.some(item => item._localKey === operations[0].operationId && !item._id.startsWith('temp-'))));
      assert.equal(view.getByDisplayValue('Draft regression'), input, 'open modal must never remount');
      const created = projected.find(item => matchesItemId(item, tempId));
      assert.ok(created, 'keyboard selection captured as temporary ID must still resolve');
      assert.equal(created._id, snapshot.acknowledgments[0].result);
      if (receiptSource === 'live') {
        state.snapshot = undefined; // last snapshot fallback must carry the alias too
        view.rerender(tree());
        assert.equal(view.getByDisplayValue('Draft regression'), input);
      }
      await act(async () => { releaseResponse(); await sync; });
      state.offline.operations = await store.getOperations(accountId);
      view.rerender(tree());
      assert.equal(view.getByDisplayValue('Draft regression'), input, 'later queue acknowledgment must keep the same key');
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(async () => assert.ok((await store.getOperations(accountId)).some(m => m.type === 'updateItem')));
      await waitFor(() => assert.ok(!view.queryByDisplayValue('Draft regression')));
      const edit = (await store.getOperations(accountId)).find(m => m.type === 'updateItem');
      assert.equal(edit.payload.priority, 'high', 'unsaved priority survives receipt and delayed response');
      assert.equal(edit.expected[0].predecessor, operations[0].operationId);
      await new modules.sync.SyncManager().sync(f.client, f.session);
      assert.equal(f.rows.items.find(item => item._id === created._id).priority, 'high');
    } finally { releaseResponse(); await sync; view.unmount(); cleanup(); }
  });
}

test('sleeping tab keeps an open temporary draft when another tab acknowledges and compacts its create', async () => {
  const f = await replayFixture(modules), store = modules.offline, accountId = f.session.accountId;
  await store.queueMutation(accountId, { type: 'addItem', payload: { listId: 'L1', name: 'Sleeping draft', createdAt: 1, createdByDid: f.owner.user.did } });
  const operations = await store.getOperations(accountId), create = operations[0];
  const enqueue = (m, snapshots) => store.queueMutation(accountId, m, snapshots);
  const state = globalThis.__detailFixture = {
    did: f.owner.user.did, snapshot: undefined,
    offline: { accountId, operations, isOnline: false, queueMutation: enqueue },
    query(ref, args) {
      if (args === 'skip') return undefined;
      const name = getFunctionName(ref);
      assert.ok(!JSON.stringify(args).includes('temp-'), `${name} sent temporary ID`);
      if (name === 'items:getListItemsForReplay') return state.snapshot;
      if (name === 'lists:getList') return f.rows.lists[0];
      if (name === 'users:getUsersByDids') return {};
      return [];
    },
    mutate() { throw Error('Unexpected direct mutation'); },
  };
  function Rows() {
    return useOptimisticItems('L1').items.map(item => h(NestedListItem, { key: item._localKey ?? item._id, item, userDid: f.owner.user.did, canEdit: true }));
  }
  const tree = () => h(MemoryRouter, null, h(Rows));
  const view = render(tree());
  try {
    fireEvent.click(view.getByText('Sleeping draft'));
    const input = await view.findByDisplayValue('Sleeping draft');
    fireEvent.click(view.getByRole('button', { name: /High/ }));
    await new modules.sync.SyncManager().sync(f.client, f.session);
    const observe = async () => {
      const ops = await store.getOperations(accountId);
      const snap = await f.call('items', 'getListItemsForReplay', { listId: 'L1', operationIds: store.replayOperationIds(ops, 'L1') });
      await store.cacheListSnapshot(accountId, 'L1', snap.items, snap.acknowledgments, snap.sequence);
    };
    await observe();
    const realId = (await store.getOperations(accountId))[0].ack.result;
    for (let index = 0; index < 40; index++) {
      await store.queueMutation(accountId, { type: 'updateItem', payload: { itemId: 'I1', name: `Other item ${index}` } }, f.rows.items);
      await new modules.sync.SyncManager().sync(f.client, f.session);
      await observe();
    }
    assert.ok(!(await store.getOperations(accountId)).some(m => m.operationId === create.operationId));
    // Wake: both the queue and durable aliases arrive in one observer read.
    const saved = await store.getOfflineState(accountId);
    state.offline = { ...saved, compaction: saved, accountId, isOnline: true, queueMutation: enqueue };
    state.snapshot = await f.call('items', 'getListItemsForReplay', { listId: 'L1', operationIds: [] });
    view.rerender(tree());
    assert.ok(view.queryByDisplayValue('Sleeping draft') === input, 'same mounted draft survives the missed acknowledgment');
    await f.call('items', 'updateItem', { itemId: realId, name: 'Collaborator while sleeping' }, f.collaborator);
    state.snapshot = await f.call('items', 'getListItemsForReplay', { listId: 'L1', operationIds: [] });
    view.rerender(tree());
    assert.ok(view.queryByDisplayValue('Sleeping draft') === input);
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    await waitFor(() => assert.ok(!view.queryByDisplayValue('Sleeping draft')));
    const edit = (await store.getQueuedMutations(accountId))[0];
    assert.equal(edit.payload.priority, 'high');
    assert.equal(edit.expected[0].predecessor, create.operationId);
    await new modules.sync.SyncManager().sync(f.client, f.session);
    assert.equal((await store.getQueuedMutations(accountId))[0].state, 'conflict');
    assert.equal(f.rows.items.find(i => i._id === realId).name, 'Collaborator while sleeping');
  } finally { view.unmount(); cleanup(); }
});


test('rendered details retain multiple API assignees through unrelated save, API removal and explicit browser edits', async () => {
  const f = await replayFixture(modules), store = modules.offline, account = f.session.accountId;
  for (const assigneeDid of ['agent:one', 'agent:two']) await f.call('assignees', 'assignItem', { itemId: 'I1', assigneeDid });
  const snapshot = async () => (await f.call('items', 'getListItemsForReplay', { listId: 'L1', operationIds: [] })).items[0];
  globalThis.__detailFixture = {
    did: f.owner.user.did,
    offline: { isOnline: true, queueMutation: (m, snapshots) => store.queueMutation(account, m, snapshots) },
    query(ref, args) {
      if (args === 'skip') return undefined;
      const name = getFunctionName(ref);
      if (name === 'lists:getList') return f.rows.lists[0];
      if (name === 'users:getUsersByDids') return {};
      return [];
    },
    mutate() { throw Error('Edits must use the queue'); },
  };
  const tree = item => h(MemoryRouter, null, h(ItemDetailsModal, { item, userDid: f.owner.user.did, canEdit: true, onClose() {} }));
  let view = render(tree(await snapshot()));
  try {
    assert.ok(view.getByRole('button', { name: 'Remove assignee agent:one' }));
    assert.ok(view.getByRole('button', { name: 'Remove assignee agent:two' }));
    fireEvent.change(view.getByDisplayValue('Milk'), { target: { value: 'Renamed' } });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    await waitFor(async () => assert.ok((await store.getOperations(account)).length));
    assert.equal((await store.getOperations(account))[0].payload.assigneeDids, undefined);
    await new modules.sync.SyncManager().sync(f.client, f.session);
    assert.deepEqual((await snapshot()).assigneeDids, ['agent:one','agent:two']);
    view.unmount(); cleanup();
    view = render(tree(await snapshot()));
    await f.call('assignees', 'unassignItem', { itemId: 'I1', assigneeDid: 'agent:one' });
    view.rerender(tree(await snapshot()));
    await waitFor(() => assert.equal(view.queryByRole('button', { name: 'Remove assignee agent:one' }), null));
    fireEvent.change(view.getByRole('combobox', { name: 'Add assignee' }), { target: { value: f.owner.user.did } });
    fireEvent.click(view.getByRole('button', { name: 'Remove assignee agent:two' }));
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    await waitFor(async () => assert.equal((await store.getQueuedMutations(account)).length, 1));
    await new modules.sync.SyncManager().sync(f.client, f.session);
    assert.deepEqual((await snapshot()).assigneeDids, [f.owner.user.did]);
  } finally { view.unmount(); cleanup(); }
});

test('unknown and null-name long-DID assignees have compact labels and remain removable', async () => {
  const f = await replayFixture(modules), store = modules.offline, account = f.session.accountId;
  const longDid = `did:webvh:${'Q'.repeat(70)}:example.test:users:unknown-person`;
  for (const profile of [undefined, { displayName: null }]) {
    await f.call('items','updateItem',{itemId:'I1',assigneeDids:[longDid]});
    const item = (await f.call('items','getListItems',{listId:'L1'}))[0];
    globalThis.__detailFixture = {
      did: f.owner.user.did,
      offline: { isOnline: true, queueMutation: (m, snapshots) => store.queueMutation(account, m, snapshots) },
      query(ref, args) {
        if (args === 'skip') return undefined;
        const name = getFunctionName(ref);
        if (name === 'lists:getList') return f.rows.lists[0];
        if (name === 'users:getUsersByDids') return { [longDid]: profile };
        return [];
      },
      mutate() { throw Error('Edits must use the queue'); },
    };
    const view = render(h(MemoryRouter, null, h(ItemDetailsModal, { item, userDid:f.owner.user.did, canEdit:true, onClose(){} })));
    try {
      const label = view.getByText(`${longDid.slice(0,16)}…${longDid.slice(-8)}`);
      assert.equal(label.title,longDid);
      fireEvent.click(view.getByRole('button',{name:`Remove assignee ${longDid}`}));
      assert.equal(view.queryByText(label.textContent),null);
      fireEvent.click(view.getByRole('button',{name:'Save'}));
      await waitFor(async()=>assert.equal((await store.getQueuedMutations(account)).length,1));
      await new modules.sync.SyncManager().sync(f.client,f.session);
      assert.deepEqual((await f.call('items','getListItems',{listId:'L1'}))[0].assigneeDids,[]);
    } finally { view.unmount(); cleanup(); }
  }
});

test('real name-only modal save exports only authored fields after revocation, including explicit clears without untouched private data', async () => {
  const f = await replayFixture(modules), store = modules.offline, account = f.session.accountId;
  const item = { ...f.rows.items[0], description: 'Untouched private source description', url: 'https://private.test/original', recurrence: { frequency: 'daily' }, priority: 'high' };
  await store.cacheItems(account, [item], 'L1');
  globalThis.__detailFixture = { did: f.owner.user.did,
    offline: { accountId: account, isOnline: false, queueMutation: (m, snapshots) => store.queueMutation(account, m, snapshots) },
    query: (ref, args) => args === 'skip' ? undefined : getFunctionName(ref) === 'lists:getList' ? f.rows.lists[0] : getFunctionName(ref) === 'users:getUsersByDids' ? {} : [],
    mutate() { throw Error('Use queue'); },
  };
  const view = render(h(MemoryRouter, null, h(ItemDetailsModal, { item, userDid: f.owner.user.did, canEdit: true, onClose() {} })));
  try {
    fireEvent.change(view.getByDisplayValue(item.name), { target: { value: 'Only my new name' } });
    fireEvent.change(view.getByDisplayValue(item.url), { target: { value: '' } });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    await waitFor(async () => assert.equal((await store.getOperations(account)).length, 1));
    const [queued] = await store.getOperations(account);
    assert.deepEqual(queued.payload, { itemId: 'I1', name: 'Only my new name', clearUrl: true });
    await store.reconcileOfflineAccess(account, [{ listId: 'L1', canRead: false, canEdit: false }]);
    const exported = store.exportSavedEdits(await store.getOperations(account));
    assert.deepEqual(exported.edits[0].payload, queued.payload);
    assert.ok(!JSON.stringify(exported).includes(item.description));
    assert.ok(!JSON.stringify(exported).includes(item.url));
    assert.ok(!JSON.stringify(exported).includes('daily'));
  } finally { view.unmount(); cleanup(); }
});

test('Save closes a reverted details form without sending a second edit for separately saved notes or tags', async () => {
  const f = await replayFixture(modules);
  const item = { ...f.rows.items[0], description: 'Saved notes' };
  const queued = [];
  globalThis.__detailFixture = { did: f.owner.user.did,
    offline: { isOnline: true, queueMutation: async m => queued.push(m) },
    query: (ref, args) => args === 'skip' ? undefined : getFunctionName(ref) === 'lists:getList' ? f.rows.lists[0] : getFunctionName(ref) === 'users:getUsersByDids' ? {} : [],
    mutate() { throw Error('Unexpected write'); },
  };
  let closed = false;
  const tree = item => h(MemoryRouter, null, h(ItemDetailsModal, { item, userDid: f.owner.user.did, canEdit: true, onClose() { closed = true; } }));
  const view = render(tree(item));
  try {
    const title = view.getByDisplayValue(item.name);
    fireEvent.change(title, { target: { value: 'Temporary title' } });
    fireEvent.change(title, { target: { value: item.name } });
    view.rerender(tree({ ...item, tags: ['T1'] }));
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    await waitFor(() => assert.ok(closed));
    assert.deepEqual(queued, []);
  } finally { view.unmount(); cleanup(); }
});

for (const change of ['tags', 'notes', 'competing rename']) {
  test('a dirty title survives a separate write to ' + change + ' without overwriting another title', async () => {
    const f = await replayFixture(modules), store = modules.offline, account = f.session.accountId;
    globalThis.__detailFixture = { did: f.owner.user.did,
      offline: { accountId: account, isOnline: true, queueMutation: (m, snapshots) => store.queueMutation(account, m, snapshots) },
      query: (ref, args) => args === 'skip' ? undefined : getFunctionName(ref) === 'lists:getList' ? f.rows.lists[0] : getFunctionName(ref) === 'users:getUsersByDids' ? {} : [],
      mutate() { throw Error('Use queue'); },
    };
    const tree = () => h(MemoryRouter, null, h(ItemDetailsModal, {
      item: structuredClone(f.rows.items[0]), userDid: f.owner.user.did, canEdit: true, onClose() {},
    }));
    const view = render(tree());
    try {
      fireEvent.change(view.getByDisplayValue('Milk'), { target: { value: 'Renamed' } });
      if (change === 'notes') await f.call('items', 'updateItem', { itemId: 'I1', description: 'Already saved' });
      else Object.assign(f.rows.items[0], { tags: ['T1'], updatedAt: Date.now() });
      const conflict = change === 'competing rename';
      if (conflict) await f.call('items', 'updateItem', { itemId: 'I1', name: 'Their title' }, f.collaborator);
      view.rerender(tree());
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(async () => assert.equal((await store.getQueuedMutations(account)).length, 1));
      await new modules.sync.SyncManager().sync(f.client, f.session);
      assert.equal(f.rows.items[0].name, conflict ? 'Their title' : 'Renamed');
      assert.deepEqual((await store.getQueuedMutations(account)).map(m => m.state), conflict ? ['conflict'] : []);
      if (change === 'notes') assert.equal(f.rows.items[0].description, 'Already saved');
      else assert.deepEqual(f.rows.items[0].tags, ['T1']);
    } finally { view.unmount(); cleanup(); }
  });
}

for (const scenario of ['offline', 'tag after reopening', 'disconnect during write', 'socket lost', 'competing rename']) {
  test('offline title and tag edits survive reconnect: ' + scenario, async () => {
    const f = await replayFixture(modules), store = modules.offline, accountId = f.session.accountId;
    const reopen = scenario === 'tag after reopening';
    let item = structuredClone(f.rows.items[0]);
    f.rows.tags = [{ _id: 'T1', listId: 'L1', name: 'Shopping', color: '#ef4444' }];
    const calls = [];
    let releaseTag;
    const pending = new Promise(resolve => { releaseTag = resolve; });
    const state = globalThis.__detailFixture = {
      did: f.owner.user.did,
      offline: { accountId, isOnline: !reopen && scenario !== 'offline', queueMutation: (m, snapshots) => store.queueMutation(accountId, m, snapshots) },
      query(ref, args) {
        if (args === 'skip') return undefined;
        const name = getFunctionName(ref);
        if (name === 'lists:getList') return f.rows.lists[0];
        if (name === 'users:getUsersByDids') return {};
        if (name === 'tags:getListTags') return f.rows.tags;
        return [];
      },
      mutate(ref, args) { calls.push([getFunctionName(ref), args]); return pending; },
    };
    let closed = false;
    const tree = () => h(MemoryRouter, null, h(ItemDetailsModal, {
      item, userDid: f.owner.user.did, canEdit: true, onClose() { closed = true; view.rerender(null); },
    }));
    const view = render(tree());
    try {
      fireEvent.change(view.getByDisplayValue('Milk'), { target: { value: 'Renamed' } });
      const button = name => view.getByRole('button', { name });
      if (reopen) {
        fireEvent.click(button('Save'));
        await waitFor(() => assert.ok(closed));
        closed = false;
        const operations = await store.getQueuedMutations(accountId);
        item = modules.optimistic.projectItems(structuredClone(f.rows.items), operations, 'L1')[0];
        view.rerender(tree());
        assert.ok(view.getByDisplayValue('Renamed'));
      }
      fireEvent.click(button('Shopping'));
      assert.deepEqual(calls, [['tags:addTagToItem', { itemId: 'I1', tagId: 'T1' }]]);
      if (state.offline.isOnline) {
        assert.equal(button('Save').disabled, true);
        assert.equal(button('Shopping').disabled, true);
        if (scenario === 'socket lost') state.connected = false;
        else state.offline.isOnline = false;
        view.rerender(tree());
      }
      assert.equal(button('Save').disabled, false);
      assert.equal(button('Shopping').disabled, false);
      fireEvent.click(button('Save'));
      await waitFor(() => assert.ok(closed));
      const queued = await store.getQueuedMutations(accountId);
      assert.deepEqual(queued.map(m => m.payload), [{ itemId: 'I1', name: 'Renamed' }]);
      // The direct tag mutation can reach the server first on reconnect.
      await f.call('tags', 'addTagToItem', calls[0][1]);
      const conflict = scenario === 'competing rename';
      if (conflict) await f.call('items', 'updateItem', { itemId: 'I1', name: 'Theirs' }, f.collaborator);
      await new modules.sync.SyncManager().sync(f.client, f.session);
      assert.deepEqual(f.rows.items[0].tags, ['T1']);
      assert.equal(f.rows.items[0].name, conflict ? 'Theirs' : 'Renamed');
      assert.deepEqual((await store.getQueuedMutations(accountId)).map(m => m.state), conflict ? ['conflict'] : []);
    } finally { view.unmount(); releaseTag(); cleanup(); }
  });
}
