// Render the real TagSelector (the app's tag editor). Only Convex and device services are mocked.
// One list never holds two tags whose names differ only in case; convex/tags.ts refuses them too.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: 'http://localhost/' });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { render, cleanup, fireEvent, act } = await import('@testing-library/react');
const fixture = globalThis.__tagSelectorUi = {};

await build({
  entryPoints: ['src/components/TagSelector.tsx'],
  outdir: 'tmp/tag-selector-ui', outExtension: { '.js': '.mjs' },
  bundle: true, jsx: 'automatic', platform: 'node', format: 'esm',
  external: ['react', 'react/jsx-runtime', 'react-dom', 'convex/*'],
  plugins: [{ name: 'tag-selector-services', setup(b) {
    const mocks = {
      '/lib/authenticatedConvex': 'export const useQuery=()=>globalThis.__tagSelectorUi.tags; export const useMutation=ref=>(...args)=>globalThis.__tagSelectorUi.call(ref,...args);',
      '/_generated/api': 'export const api={tags:{getListTags:"getListTags",createTag:"createTag",addTagToItem:"addTagToItem",removeTagFromItem:"removeTagFromItem"}};',
      '/hooks/useSettings': 'export const useSettings=()=>({haptic:value=>globalThis.__tagSelectorUi.feedback.push(value)});',
      '/lib/toast': 'export const showGlobalToast=(...args)=>{globalThis.__tagSelectorUi.toasts.push(args);return true;};',
    };
    b.onResolve({ filter: /.*/ }, args => {
      const key = Object.keys(mocks).find(key => args.path.endsWith(key));
      return key ? { path: key, namespace: 'fixture' } : undefined;
    });
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: mocks[path] }));
  } }],
});
const { TagSelector } = await import(pathToFileURL(`${process.cwd()}/tmp/tag-selector-ui/TagSelector.mjs`));

afterEach(() => cleanup());

const selector = () => React.createElement(TagSelector, { listId: 'L', itemId: 'I', selectedTagIds: [], userDid: 'did:owner', canEdit: true });

test('pending tags show placeholders until a populated or empty result arrives', () => {
  fixture.tags = undefined;
  const view = render(selector());
  assert.doesNotMatch(view.container.textContent, /No tags yet/);
  assert.ok(view.getByRole('status', { name: 'Loading tags' }));
  fixture.tags = [{ _id: 'T1', name: 'Print', color: '#ef4444' }];
  view.rerender(selector());
  assert.ok(view.getByRole('button', { name: 'Print' }));
  assert.equal(view.queryByRole('status', { name: 'Loading tags' }), null);
  assert.doesNotMatch(view.container.textContent, /No tags yet/);
  fixture.tags = [];
  view.rerender(selector());
  assert.ok(view.getByText(/No tags yet/));
  assert.ok(view.getByRole('button', { name: 'New tag' }));
});

function mount(tags = [{ _id: 'T1', listId: 'L', name: 'Print', color: '#ef4444' }]) {
  const calls = [];
  Object.assign(fixture, { tags, feedback: [], toasts: [], call: async (ref, args) => {
    calls.push([ref, args]);
    return ref === 'createTag' ? 'T-new' : undefined;
  } });
  const view = render(selector());
  fireEvent.click(view.getByRole('button', { name: /New tag/ }));
  const input = view.getByRole('textbox', { name: 'New tag name' });
  const create = view.getByRole('button', { name: 'Create' });
  const type = value => fireEvent.change(input, { target: { value } });
  return { view, calls, input, create, type };
}

test('a name the list already has in another case is refused before anything is sent', async () => {
  const { view, calls, input, create, type } = mount();
  for (const name of ['print', 'PRINT', '  pRiNt ', 'Print']) {
    type(name);
    const alert = view.getByRole('alert');
    assert.match(alert.textContent, /already has the tag “Print”.*use that tag above/, JSON.stringify(name));
    assert.match(alert.className, /dark:text-red-400/, 'readable on the dark panel');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(input.getAttribute('aria-describedby'), alert.id);
    assert.equal(create.disabled, true, 'Create is off');
    // Enter submits the form even so; the editor still refuses.
    await act(async () => { fireEvent.submit(input.form); });
  }
  assert.deepEqual(calls, [], 'no createTag or addTagToItem');
  assert.ok(fixture.feedback.includes('error'));
});

test('a different name is created and added, and the warning goes away', async () => {
  const { view, calls, input, create, type } = mount();
  type('print');
  assert.ok(view.queryByRole('alert'));
  type('Printing');
  assert.equal(view.queryByRole('alert'), null);
  assert.equal(input.hasAttribute('aria-invalid'), false);
  assert.equal(create.disabled, false);
  await act(async () => { fireEvent.click(create); });
  assert.deepEqual(calls.map(([ref, args]) => [ref, args.name ?? args.tagId]), [['createTag', 'Printing'], ['addTagToItem', 'T-new']]);
});

test("the server's refusal (a tag another device just made) is shown as a toast", async () => {
  const { calls, create, type } = mount([]);
  fixture.call = async (ref, args) => {
    calls.push([ref, args]);
    const error = new Error('refused');
    error.data = { code: 'TAG', message: 'This list already has a tag with that name (tag names ignore capitals). Use that tag, or pick another name.' };
    throw error;
  };
  type('print');
  const logged = console.error;
  console.error = () => {};
  try { await act(async () => { fireEvent.click(create); }); } finally { console.error = logged; }
  assert.deepEqual(calls.map(([ref]) => ref), ['createTag']);
  assert.deepEqual(fixture.toasts, [['This list already has a tag with that name (tag names ignore capitals). Use that tag, or pick another name.', 'error']]);
});
