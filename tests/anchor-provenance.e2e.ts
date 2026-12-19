// PR #319 review: the provenance panel never calls a simulated or unverified anchor "on Bitcoin",
// and a genuine signet transaction links to mempool.space's signet explorer.
import { createHash } from 'node:crypto';
import { expect } from 'e2e';
import { test, openList } from './fixtures/app';

const REAL_TXID = 'ab'.repeat(32);
// A row as createAnchorRecordInternal writes it: the v3 column, and a snapshot that hashes to contentHash.
const V3_SNAPSHOT = '{"items":[],"list":{"id":"lists:mocklist0"},"version":3}';
const GENUINE_V3 = { contentHash: createHash('sha256').update(V3_SNAPSHOT).digest('hex'), stateSnapshot: V3_SNAPSHOT, snapshotVersion: 3 };
// Timeline events carry a "by …" child, so their text only starts with the label.
const SIMULATED_EVENT = /^Simulated anchor \(not on Bitcoin\)/;
const ANCHORED_EVENT = /^Anchored to Bitcoin/;

async function openProvenance(screen: Parameters<typeof openList>[1]) {
  await screen.getByRole('button', { name: 'Share', exact: false }).click({ timeout: 10000 });
  await screen.getByRole('button', { name: /Originals Provenance/i }).click({ timeout: 5000 });
}

test.describe('Bitcoin anchors in provenance (#319)', () => {
  test('a simulated anchor says it is simulated, with no explorer link', async ({ screen, scenario }) => {
    await openList(scenario, screen, { anchors: [{ txid: 'signet:0123456789abcdef:1700000000000', status: 'inscribed', network: 'signet' }] });
    await openProvenance(screen);

    await expect(screen.getByText('Simulated, not on Bitcoin', { exact: true })).toBeVisible({ timeout: 5000 });
    // The timeline sits below the fold, and visibility here means on screen.
    await screen.getByText(SIMULATED_EVENT).scrollIntoView();
    await expect(screen.getByText(SIMULATED_EVENT)).toBeVisible();
    // Counts, not visibility: an off-screen element is "not visible" whether or not it exists.
    await expect(screen.getByText(ANCHORED_EVENT)).toHaveCount(0);
    await expect(screen.getByText('Inscribed', { exact: true })).toHaveCount(0);
    await expect(screen.getByRole('link', { name: /View on Mempool/i })).toHaveCount(0);
    await expect(screen.getByText(/has been anchored to Bitcoin/)).toHaveCount(0);
  });

  test('a genuine signet anchor links to the signet explorer', async ({ screen, scenario }) => {
    await openList(scenario, screen, { anchors: [{ txid: REAL_TXID, status: 'inscribed', network: 'signet', blockHeight: 231337, confirmations: 6, ...GENUINE_V3 }] });
    await openProvenance(screen);

    await expect(screen.getByText('Inscribed', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(screen.getByText('Block Height', { exact: true })).toHaveCount(1);
    await expect(screen.getByText(/6 confirmations\)/)).toHaveCount(1);
    await screen.getByText(ANCHORED_EVENT).scrollIntoView();
    await expect(screen.getByText(ANCHORED_EVENT)).toBeVisible();
    await screen.getByText(/has been anchored to Bitcoin/).scrollIntoView();
    await expect(screen.getByText(/has been anchored to Bitcoin/)).toBeVisible();
    await expect(screen.getByRole('link', { name: /View on Mempool/i })).toHaveAttribute('href', `https://mempool.space/signet/tx/${REAL_TXID}`);
  });

  // Loupe, #319 at 573d009: a row with a real-looking txid but no v3 column or snapshot was shown as on Bitcoin.
  test('an anchor verification rejects is never shown as on Bitcoin', async ({ screen, scenario }) => {
    await openList(scenario, screen, { anchors: [{ txid: REAL_TXID, status: 'inscribed', network: 'signet' }] });
    await openProvenance(screen);

    await expect(screen.getByText('Unverified (older format)', { exact: true })).toBeVisible({ timeout: 5000 });
    await screen.getByText(/^Anchor recorded, not verified/).scrollIntoView();
    await expect(screen.getByText(/^Anchor recorded, not verified/)).toBeVisible();
    await expect(screen.getByText('Inscribed', { exact: true })).toHaveCount(0);
    await expect(screen.getByText(ANCHORED_EVENT)).toHaveCount(0);
    await expect(screen.getByText(/has been anchored to Bitcoin/)).toHaveCount(0);
    await expect(screen.getByRole('link', { name: /View on Mempool/i })).toHaveCount(0);
  });

  // Loupe, #321 at 2adab09: the row body still showed block height, confirmations and a "Confirmed" date from the row itself.
  test('an unverified row shows no block height, confirmations or confirmed date', async ({ screen, scenario }) => {
    await openList(scenario, screen, { anchors: [{ txid: REAL_TXID, status: 'confirmed', network: 'signet', blockHeight: 231337, confirmations: 6 }] });
    await openProvenance(screen);

    await expect(screen.getByText('Unverified (older format)', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(screen.getByText('Block Height', { exact: true })).toHaveCount(0);
    await expect(screen.getByText(/confirmations\)/)).toHaveCount(0);
    await expect(screen.getByText(/• Confirmed /)).toHaveCount(0);
  });

  test('a v3 row whose snapshot does not hash to contentHash is unverified', async ({ screen, scenario }) => {
    await openList(scenario, screen, { anchors: [{ txid: REAL_TXID, status: 'confirmed', network: 'signet', ...GENUINE_V3, stateSnapshot: '{"version":3}' }] });
    await openProvenance(screen);

    await expect(screen.getByText('Unverified', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(screen.getByText('Confirmed', { exact: true })).toHaveCount(0);
    await expect(screen.getByText(/^Bitcoin anchor confirmed/)).toHaveCount(0);
    await expect(screen.getByRole('link', { name: /View on Mempool/i })).toHaveCount(0);
  });
});

// Loupe, #319/#321 follow-up: the explorer list called any "confirmed" row anchored to Bitcoin.
test.describe('Bitcoin anchors in the explorer list', () => {
  const listRow = (screen: Parameters<typeof openList>[1], label: RegExp) => screen.getByRole('link', { name: label });

  test('a confirmed anchor verification rejects shows Unverified, not Anchored', async ({ screen, scenario }) => {
    await scenario.open('/e', { lists: 1, anchors: [{ txid: REAL_TXID, status: 'confirmed', network: 'signet', blockHeight: 231337 }] });

    await expect(listRow(screen, /^Test List 1.*Unverified/)).toBeVisible({ timeout: 10000 });
    await expect(listRow(screen, /^Test List 1.*Anchored/)).toHaveCount(0);
    await expect(screen.getByText(/Bitcoin/)).toHaveCount(0);
    await expect(screen.getByRole('link', { name: /Mempool/i })).toHaveCount(0);
  });

  test('a genuine confirmed anchor shows Anchored', async ({ screen, scenario }) => {
    await scenario.open('/e', { lists: 1, anchors: [{ txid: REAL_TXID, status: 'confirmed', network: 'signet', ...GENUINE_V3 }] });

    await expect(listRow(screen, /^Test List 1.*Anchored/)).toBeVisible({ timeout: 10000 });
    await expect(listRow(screen, /^Test List 1.*Unverified/)).toHaveCount(0);
  });
});

// Loupe's optional wording on #321: on plain HTTP the hash can't be checked, which is not the same as failing.
test.describe('Bitcoin anchors on a plain-HTTP connection', () => {
  test("a genuine anchor says it couldn't be checked, not Unverified, with no explorer link", async ({ screen, scenario }) => {
    await openList(scenario, screen, { insecureContext: true, anchors: [{ txid: REAL_TXID, status: 'confirmed', network: 'signet', ...GENUINE_V3 }] });
    await openProvenance(screen);

    await expect(screen.getByText("Couldn't check on this connection", { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(screen.getByText('Unverified', { exact: true })).toHaveCount(0);
    await expect(screen.getByText('Confirmed', { exact: true })).toHaveCount(0);
    await expect(screen.getByText(ANCHORED_EVENT)).toHaveCount(0);
    await expect(screen.getByRole('link', { name: /View on Mempool/i })).toHaveCount(0);
  });

  test('an anchor that fails a check needing no hash is still unverified', async ({ screen, scenario }) => {
    await openList(scenario, screen, { insecureContext: true, anchors: [{ txid: REAL_TXID, status: 'confirmed', network: 'signet' }] });
    await openProvenance(screen);

    await expect(screen.getByText('Unverified (older format)', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(screen.getByText("Couldn't check on this connection", { exact: true })).toHaveCount(0);
  });
});
