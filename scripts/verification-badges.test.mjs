import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { render, cleanup, fireEvent } = await import('@testing-library/react');

// Small local component transforms only: no app build, backend or network.
await build({
  entryPoints: {
    header: 'src/components/VerificationBadge.tsx',
    public: 'src/components/publish/VerificationBadge.tsx',
  },
  outdir: 'tmp/verification-badges', outExtension: { '.js': '.mjs' },
  bundle: true, jsx: 'automatic', platform: 'node', format: 'esm',
  external: ['react', 'react/jsx-runtime'],
});
const { ListVerificationBadge, ItemVerificationBadge } = await import(pathToFileURL(`${process.cwd()}/tmp/verification-badges/header.mjs`));
const { VerificationBadge: PublicBadge } = await import(pathToFileURL(`${process.cwd()}/tmp/verification-badges/public.mjs`));
afterEach(cleanup);

function assertNoVerificationClaim(container) {
  assert.doesNotMatch(container.textContent, /\bVerified\b|✓|✅|Verifiable Credential|cryptographic proof|cryptographically proves/i);
  // The old shield/checkmark must not survive a copy-only fix.
  assert.equal(container.querySelector('path[d^="M9 12l2 2 4-4"]'), null);
}

for (const did of [undefined, '', 'did:cel:recorded', 'not-a-valid-did']) {
  test(`header identifier ${JSON.stringify(did)} is never verification`, () => {
    const { container, getByLabelText } = render(React.createElement(ListVerificationBadge, { did }));
    // One chip states both claims: the identifier and, separately, the anchor.
    const badge = getByLabelText(`${did ? 'Unverified ID' : 'No ID'} · not anchored`);
    fireEvent.mouseEnter(badge.parentElement);
    assert.match(container.textContent, did ? /does not verify authenticity, ownership, or authorship/ : /No decentralized identifier is recorded/);
    assert.match(container.textContent, /has not been anchored/);
    assertNoVerificationClaim(container);
  });

  test(`compact item identifier ${JSON.stringify(did)} is neutral or absent`, () => {
    const { container, getByLabelText } = render(React.createElement(ItemVerificationBadge, { did }));
    if (did) {
      fireEvent.mouseEnter(getByLabelText('Unverified ID · not anchored').parentElement);
      assert.match(container.textContent, /does not verify authenticity, ownership, or authorship/);
    } else {
      assert.equal(container.childElementCount, 0);
    }
    assertNoVerificationClaim(container);
  });
}

for (const anchorStatus of ['verified', 'pending', 'none']) {
  test(`anchor ${anchorStatus} retains its separate evidence state`, () => {
    const { container, getByLabelText } = render(React.createElement(ListVerificationBadge, {
      did: 'did:cel:recorded', anchorStatus, anchorBlockHeight: 123456, anchorTxId: 'anchor-transaction',
    }));
    const anchor = { verified: 'anchored', pending: 'anchoring', none: 'not anchored' }[anchorStatus];
    fireEvent.mouseEnter(getByLabelText(`Unverified ID · ${anchor}`).parentElement);
    assert.match(container.textContent, /does not verify authenticity, ownership, or authorship/);
    if (anchorStatus === 'verified') {
      assert.match(container.textContent, /Anchored to Bitcoin/);
      assert.match(container.textContent, /Block: 123,456/);
      assert.match(container.textContent, /Tx: anchor-transaction/);
    } else if (anchorStatus === 'pending') {
      assert.match(container.textContent, /awaiting confirmation/);
      assert.doesNotMatch(container.textContent, /immutable proof of existence/);
    } else {
      assert.match(container.textContent, /has not been anchored/);
      assert.doesNotMatch(container.textContent, /immutable proof of existence/);
    }
  });
}

test('compact item keeps a confirmed anchor without a DID', () => {
  const { getByLabelText, container } = render(React.createElement(ItemVerificationBadge, { anchorStatus: 'verified' }));
  fireEvent.mouseEnter(getByLabelText('No ID · anchored').parentElement);
  assert.match(container.textContent, /Anchored to Bitcoin/);
});

for (const [name, didDocument] of [
  ['absent', undefined], ['null', null], ['empty', ''], ['malformed JSON', '{oops'],
  ['JSON null', 'null'], ['primitive', '42'], ['array', '[]'],
  ['empty object', '{}'], ['malformed method', '{"verificationMethod":[null]}'],
  ['declared key', JSON.stringify({ id: 'did:webvh:published', verificationMethod: [{ id: 'did:webvh:published#key-1' }] })],
]) {
  test(`public badge with ${name} document remains explicitly unverified`, () => {
    const { container, getByRole } = render(React.createElement(PublicBadge, { did: 'did:webvh:published', didDocument }));
    const button = getByRole('button', { name: 'Identifier details' });
    assert.equal(button.textContent.trim(), 'DID (unverified)');
    assertNoVerificationClaim(container);
    fireEvent.click(button);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.match(container.textContent, /does not verify the DID document or the list's authenticity, ownership, or authorship/);
    assert.match(container.textContent, /Historical attribution records may be unsigned/);
    assertNoVerificationClaim(container);
    if (name === 'declared key') {
      assert.match(container.textContent, /Declared verification method \(unverified\)/);
      assert.match(container.textContent, /did:webvh:published#key-1/);
    }
    fireEvent.click(button);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
  });
}

test('a list whose signed history verified on this device says Signed, with the version', () => {
  const { container, getByLabelText } = render(React.createElement(ListVerificationBadge, {
    did: 'did:vh:recorded', signature: { status: 'signed', checkpoint: '2-zabc' },
  }));
  fireEvent.mouseEnter(getByLabelText('Signed · not anchored').parentElement);
  assert.match(container.textContent, /checked every signature, the owner's key and the content, as of version 2/);
  assert.match(container.textContent, /has not been anchored/);
});

test('a check still running or one that failed makes no signed claim', () => {
  const checking = render(React.createElement(ListVerificationBadge, { did: 'did:vh:recorded', signature: { status: 'checking' } }));
  checking.getByLabelText('Checking · not anchored');
  assertNoVerificationClaim(checking.container);
  checking.unmount();
  const failed = render(React.createElement(ListVerificationBadge, { did: 'did:vh:recorded', signature: { status: 'failed' } }));
  fireEvent.mouseEnter(failed.getByLabelText('Unverified ID · not anchored').parentElement);
  assert.match(failed.container.textContent, /does not verify authenticity, ownership, or authorship/);
  assert.doesNotMatch(failed.container.textContent, /\bSigned\b/);
});

test('a signed result without an identifier claims nothing', () => {
  const { getByLabelText } = render(React.createElement(ListVerificationBadge, { signature: { status: 'signed', checkpoint: '1-z' } }));
  getByLabelText('No ID · not anchored');
});

test('checklist header can defer all anchor claims to provenance', () => {
  const { container, getByLabelText } = render(React.createElement(ListVerificationBadge, {
    did: 'did:vh:checklist', anchorStatus: null, anchorTxId: 'historical-tx',
  }));
  fireEvent.mouseEnter(getByLabelText('Unverified ID').parentElement);
  assert.doesNotMatch(container.textContent, /anchored|historical-tx/i);
});
