import { expect } from 'e2e';
import { test, LIST_ID } from './fixtures/app';

test('a notification opens the named card, shows its bot, and accepts a human reply', async ({ scenario, browser, screen }) => {
  await browser.setViewport({ width: 390, height: 844 });
  const itemId = 'items:mockitem1';
  await scenario.open(`/list/${LIST_ID}?itemId=${encodeURIComponent(itemId)}`, {
    lists: 1, items: [{ name: 'Another card' }, { name: 'Choose a date' }],
    comments: [{ itemId, agentName: 'Cadenas', text: 'Monday or Thursday?' }],
  });
  await expect.poll(() => browser.evaluate(() => {
    const input = document.querySelector('[aria-label="Add a comment"]');
    input?.scrollIntoView({ block: 'center' });
    return !!input;
  })).toBe(true);
  await expect(screen.getByText(/^Cadenas$/)).toBeVisible();
  await expect(screen.getByText(/^bot$/i)).toBeVisible();
  await screen.getByRole('textbox', 'Add a comment').fill('Thursday, please.');
  await screen.getByRole('button', 'Send comment').click();
  await expect(screen.getByText(/^Thursday, please\.$/)).toBeVisible();
});
