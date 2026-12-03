import { expect, type TestFixtures } from 'e2e';
import { openCreateList, openList, test } from './fixtures/app';

async function openProvenance(screen: TestFixtures['screen']) {
  await screen.getByRole('button', { name: 'Share' }).click();
  await screen.getByRole('button', { name: 'Originals Provenance' }).click();
}

test('save a Bitcoin snapshot and detect completing a task', async ({ screen, scenario }) => {
  await scenario.open('/d', { actionRecordStatus: 'signed' });
  await openCreateList(screen);
  await screen.getByLabel('List name').fill('Demo checklist');
  await screen.getByRole('button', { name: 'Create List' }).click();
  await screen.getByRole('button', { name: 'Go to list' }).click();
  await expect(screen.getByRole('heading', { name: 'Demo checklist' })).toBeVisible();
  await screen.getByPlaceholder('Add item...').fill('Pack samples');
  await screen.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(screen.getByRole('button', { name: 'Check Pack samples' })).toBeVisible();

  await openProvenance(screen);
  await expect(screen.getByText('List creation record')).toBeVisible();
  await screen.getByRole('button', { name: 'Save Bitcoin snapshot' }).click();
  await expect(screen.getByText('Pending Bitcoin evidence')).toBeVisible();
  await screen.getByRole('button', { name: 'Check snapshot and Bitcoin evidence' }).click();
  await expect(screen.getByText('List matches this snapshot.')).toBeVisible();
  await screen.getByRole('button', { name: 'Done', exact: true }).click();

  await screen.getByRole('button', { name: 'Check Pack samples' }).click();
  await expect(screen.getByRole('button', { name: /^Done/ })).toBeVisible();
  await openProvenance(screen);
  await screen.getByRole('button', { name: 'Check snapshot and Bitcoin evidence' }).click();
  await expect(screen.getByText('List changed since this snapshot.')).toBeVisible();
  await expect(screen.getByText('Pending Bitcoin evidence')).toBeVisible();
});

test('simulated inscriptions carry no explorer link or Bitcoin verification claim', async ({ screen, scenario }) => {
  await openList(scenario, screen, { simulateAnchor: true });
  await openProvenance(screen);
  await screen.getByRole('button', { name: 'Save Bitcoin snapshot' }).click();
  await expect(screen.getByText('Simulated (off-chain)')).toBeVisible();
  await screen.getByRole('button', { name: 'Check snapshot and Bitcoin evidence' }).click();
  await expect(screen.getByText('List matches this snapshot.')).toBeVisible();
  await expect(screen.getByText('Simulated (off-chain)')).toBeVisible();
  await expect(screen.getByRole('link', { name: 'View transaction on Mempool' })).not.toBeVisible();
  await expect(screen.getByText(/Anchored to Bitcoin|Verified Bitcoin evidence/i)).not.toBeVisible();
});
