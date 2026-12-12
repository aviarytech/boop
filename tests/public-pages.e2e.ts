import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('landing page renders the hero and signup link', async ({ app, screen }) => {
  await app.open('/');
  await expect(screen.getByRole('heading', /Every checkmark/, { level: 1 }))
    .toContainText('says who made it.');
  await expect(screen.getByRole('link', 'Start a list, free').first()).toBeVisible();
  await expect(screen.getByRole('link', 'Start a list, free').first()).toHaveAttribute('href', '/login');
});

test('landing quickstart link opens the docs', async ({ app, screen, browser }) => {
  await app.open('/');
  await screen.getByRole('link', 'Read the API quickstart').tap();
  await expect(browser).toHaveURL('/docs/quickstart');
  await expect(screen.getByRole('heading', 'An agent completing a task in 5 minutes, with curl.', { level: 1 }))
    .toBeVisible();
});

test('quickstart loads directly with the task walkthrough and endpoint reference', async ({ app, screen, browser }) => {
  await app.open('/docs/quickstart');
  await expect(browser).toHaveURL('/docs/quickstart');
  await expect(screen.getByRole('heading', 'An agent completing a task in 5 minutes, with curl.', { level: 1 }))
    .toBeVisible();
  for (const heading of ['0 · Grab a list', '1 · Get an API key', '2 · Add an item', '3 · Check it off', '4 · See what happened', 'Endpoint reference']) {
    await expect(screen.getByRole('heading', heading, { level: 2 })).toBeVisible();
  }
  await expect(screen.getByRole('table')).toContainText('POST /api/items/add');
  await expect(screen.getByRole('table')).toContainText('POST /api/items/check');

  await screen.getByRole('link', 'boop').tap();
  await expect(browser).toHaveURL('/');
  await expect(screen.getByRole('heading', /Every checkmark/, { level: 1 }))
    .toContainText('says who made it.');
});

test('skill page loads from the quickstart with install, key and work steps', async ({ app, screen, browser }) => {
  await app.open('/docs/quickstart');
  await screen.getByRole('link', 'Install the boop skill').tap();
  await expect(browser).toHaveURL('/docs/skill');
  await expect(screen.getByRole('heading', 'Give your agent a list to work.', { level: 1 }))
    .toBeVisible();
  // The link sits near the bottom of the quickstart; the skill page opens at its top.
  expect(await browser.evaluate(() => window.scrollY)).toBe(0);
  for (const heading of ['1 · Install', '2 · Give it a key', '3 · Ask it to work', 'Using another agent?']) {
    await expect(screen.getByRole('heading', heading, { level: 2 })).toBeVisible();
  }
});

test('Back and Forward between the docs pages keep the reader\'s place', async ({ app, screen, browser }) => {
  const scrollY = () => browser.evaluate(() => window.scrollY);
  // evaluate takes no arguments, so the target is written into the function's source.
  const scrollTo = (top: number) =>
    browser.evaluate(`() => { window.scrollTo({ top: ${Number(top)}, behavior: 'instant' }); return null; }`);
  await app.open('/docs/quickstart');
  const link = screen.getByRole('link', 'Install the boop skill');
  await expect(link).toBeVisible();
  // The link sits at the bottom, so the tap needs no scroll of its own.
  await scrollTo(1_000_000);
  const quickstartY = await scrollY();
  expect(quickstartY).toBeGreaterThan(500);
  await link.tap();
  await expect(screen.getByRole('heading', 'Give your agent a list to work.', { level: 1 })).toBeVisible();
  await expect.poll(scrollY).toBe(0);
  await scrollTo(400);
  await expect.poll(scrollY).toBe(400);

  await browser.evaluate(() => { history.back(); return null; });
  await expect(browser).toHaveURL('/docs/quickstart');
  await expect(screen.getByRole('heading', '1 · Get an API key', { level: 2 })).toBeAttached();
  // Not reset to the top. The browser restores the place itself, so the exact
  // pixel is its business (it can clamp or race the lazy page), not this test's.
  await expect.poll(async () => (await scrollY()) > 500).toBe(true);

  await browser.evaluate(() => { history.forward(); return null; });
  await expect(browser).toHaveURL('/docs/skill');
  await expect(screen.getByRole('heading', '1 · Install', { level: 2 })).toBeAttached();
  await expect.poll(async () => (await scrollY()) > 0).toBe(true);
});
