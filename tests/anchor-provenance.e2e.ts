// PR #319 review: the provenance panel never calls a simulated anchor "on Bitcoin",
// and a signet transaction links to mempool.space's signet explorer.
import { expect } from 'e2e';
import { test, openList } from './fixtures/app';

const REAL_TXID = 'ab'.repeat(32);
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

  test('a real signet anchor links to the signet explorer', async ({ screen, scenario }) => {
    await openList(scenario, screen, { anchors: [{ txid: REAL_TXID, status: 'inscribed', network: 'signet' }] });
    await openProvenance(screen);

    await expect(screen.getByText('Inscribed', { exact: true })).toBeVisible({ timeout: 5000 });
    await screen.getByText(ANCHORED_EVENT).scrollIntoView();
    await expect(screen.getByText(ANCHORED_EVENT)).toBeVisible();
    await screen.getByText(/has been anchored to Bitcoin/).scrollIntoView();
    await expect(screen.getByText(/has been anchored to Bitcoin/)).toBeVisible();
    await expect(screen.getByRole('link', { name: /View on Mempool/i })).toHaveAttribute('href', `https://mempool.space/signet/tx/${REAL_TXID}`);
  });
});
