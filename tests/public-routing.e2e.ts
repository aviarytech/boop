import { expect } from 'e2e';
import { test } from './fixtures/app';

test('a visitor can recover from a bad link without signing in', async ({ scenario, browser, screen }) => {
  await scenario.open('/docs', { authenticated: false });
  await expect(screen.getByRole('heading', 'Page not found')).toBeVisible();
  await expect(browser).toHaveURL('/docs');
  await expect.poll(() => browser.evaluate(() => document.title)).toBe('Page not found | boop');
  await screen.getByRole('link', 'Back to boop').click();
  await expect(screen.getByRole('heading', /Every checkmark/)).toBeVisible();
  await expect.poll(() => browser.evaluate(() => document.title)).toBe('Shared lists for people and AI agents | boop');
  await screen.getByRole('link', 'Privacy', { exact: true }).first().click();
  await expect(screen.getByRole('heading', 'Privacy Policy')).toBeVisible();
  await expect.poll(() => browser.evaluate(() => document.title)).toBe('Privacy Policy | boop');
});

test('an unknown link still takes a signed-in user to their dashboard', async ({ scenario, browser }) => {
  await scenario.open('/unknown-path');
  await expect(browser).toHaveURL('/d');
});

test('missing lists and comparisons have distinct titles', async ({ app, browser, screen }) => {
  for (const [path, heading] of [['/public/missing', 'List not found'], ['/compare/missing', 'Comparison not found']]) {
    await app.open(path);
    await expect(screen.getByRole('heading', heading)).toBeVisible();
    await expect.poll(() => browser.evaluate(() => document.title)).toBe(heading + ' | boop');
  }
});
