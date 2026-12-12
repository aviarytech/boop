// Board view: columns are the list's item categories, Done is a rail.
// Covers moving cards between columns (pointer, "Move to…", keyboard) and
// completing a card through Done (drop on the rail, the card's checkbox).
import { expect, type TestFixtures } from 'e2e';
import type { Browser } from '@e2e-dev/web';
import { test, openList, type Scenario } from './fixtures/app';

type Screen = TestFixtures['screen'];

const COLUMNS = [
  { id: 'planned', name: 'Planned', emoji: '🗓️', order: 0 },
  { id: 'doing', name: 'Doing', emoji: '🔨', order: 1 },
  { id: 'other', name: 'Other', emoji: '📦', order: 2 },
];

const BOARD = {
  itemCategories: COLUMNS,
  itemViewMode: 'board' as const,
  items: [
    { name: 'Write the brief', groceryAisle: 'planned', order: 0 },
    { name: 'Book the venue', groceryAisle: 'planned', order: 1 },
    { name: 'Fix the login bug', groceryAisle: 'doing', order: 0 },
  ],
};

async function openBoard(scenario: Scenario, screen: Screen, browser: Browser) {
  await browser.setViewport({ width: 1280, height: 860 });
  await openList(scenario, screen, BOARD);
  await expect(screen.getByRole('region', 'Planned')).toBeVisible();
  await expect(screen.getByRole('region', 'Doing')).toBeVisible();
}

async function itemIn(scenario: Scenario, name: string) {
  const item = (await scenario.state()).items.find(i => i.name === name);
  if (!item) throw new Error(`No fixture item named ${name}`);
  return item;
}

/** Centre of the first element matching a selector, in viewport pixels. */
function centreOf(browser: Browser, selector: string) {
  return browser.evaluate((sel: string) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`Nothing matches ${sel}`);
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, selector);
}

async function cardSelector(browser: Browser, name: string) {
  const id = await browser.evaluate((n: string) => {
    for (const li of Array.from(document.querySelectorAll<HTMLElement>('[data-card-id]'))) {
      if (li.querySelector('.board-card-body')?.textContent?.includes(n)) return li.dataset.cardId ?? null;
    }
    return null;
  }, name);
  if (!id) throw new Error(`No card named ${name}`);
  return `[data-card-id="${id}"] .board-card-body`;
}

/** A mouse drag in small steps, as a person would make it. */
async function drag(browser: Browser, from: { x: number; y: number }, to: { x: number; y: number }) {
  await browser.mouse.move(from.x, from.y);
  await browser.mouse.down();
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await browser.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
  }
  await browser.mouse.up();
}

test.describe('Board view', () => {
  test('sets up a board from the starter columns', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    await openList(scenario, screen, { items: [{ name: 'Ship the release' }, { name: 'Old task', checked: true }] });

    await screen.getByRole('button', 'Board').click();
    await expect(screen.getByRole('heading', 'Show this list as a board')).toBeVisible();
    await screen.getByRole('button', 'Create board').click();

    await expect(screen.getByRole('region', 'Waiting on me')).toBeVisible();
    await expect(screen.getByRole('region', 'Held')).toBeVisible();
    await expect(screen.getByRole('button', /^Ship the release\./)).toBeVisible();

    const state = await scenario.state();
    expect(state.lists[0].itemViewMode).toBe('board');
    expect(state.lists[0].itemCategories?.map(c => c.name)).toEqual(['Waiting on me', 'In review', 'In progress', 'Planned', 'Held', 'Other']);
    const first = state.lists[0].itemCategories?.[0].id;
    expect(state.items.find(i => i.name === 'Ship the release')?.groceryAisle).toBe(first);
    // Done items keep their place; only open cards are filed.
    expect(state.items.find(i => i.name === 'Old task')?.groceryAisle).toBeUndefined();
  });

  test('moves a card to another column by dragging it', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    const from = await centreOf(browser, await cardSelector(browser, 'Book the venue'));
    const to = await centreOf(browser, '[data-board-column="doing"] [data-board-cards]');
    await drag(browser, from, { x: to.x, y: to.y + 40 });

    await expect.poll(async () => (await itemIn(scenario, 'Book the venue')).groceryAisle).toBe('doing');
    await expect(screen.getByRole('region', 'Doing').getByRole('button', /^Book the venue\./)).toBeVisible();
    // It went below the card already there.
    const fix = await itemIn(scenario, 'Fix the login bug');
    expect((await itemIn(scenario, 'Book the venue')).order).toBeGreaterThan(fix.order ?? 0);
  });

  test('moves a card with Move to…', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    await screen.getByRole('button', 'Move ‘Write the brief’').click();
    await screen.getByRole('menuitem', /Doing/).click();

    await expect.poll(async () => (await itemIn(scenario, 'Write the brief')).groceryAisle).toBe('doing');
    await expect(screen.getByRole('region', 'Doing').getByRole('button', /^Write the brief\./)).toBeVisible();
    // "Move to" puts it at the top of its new column.
    const fix = await itemIn(scenario, 'Fix the login bug');
    expect((await itemIn(scenario, 'Write the brief')).order).toBeLessThan(fix.order ?? 0);
  });

  test('moves a card with Shift+Arrow and reorders it in its column', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    await browser.locator(await cardSelector(browser, 'Book the venue')).focus();
    await browser.keyboard.press('Shift+ArrowUp');
    await expect.poll(async () => {
      const [book, brief] = [await itemIn(scenario, 'Book the venue'), await itemIn(scenario, 'Write the brief')];
      return (book.order ?? 0) < (brief.order ?? 0);
    }).toBe(true);

    await browser.keyboard.press('Shift+ArrowRight');
    await expect.poll(async () => (await itemIn(scenario, 'Book the venue')).groceryAisle).toBe('doing');
    // Focus follows the card, so the next key still acts on it.
    await expect(screen.getByRole('region', 'Doing').getByRole('button', /^Book the venue\./)).toBeFocused();
  });

  test('marks a card done by dropping it on the Done rail', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    const from = await centreOf(browser, await cardSelector(browser, 'Fix the login bug'));
    const to = await centreOf(browser, '[data-board-done]');
    await drag(browser, from, to);

    await expect.poll(async () => (await itemIn(scenario, 'Fix the login bug')).checked).toBe(true);
    await expect(screen.getByRole('button', /^Done, 1 card/)).toBeVisible();
    await expect(screen.getByRole('region', 'Doing').getByRole('button', /^Fix the login bug\./)).not.toBeVisible();
  });

  test('marks a card done with its checkbox and back again from Done', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    await screen.getByRole('checkbox', 'Mark ‘Write the brief’ done').click();
    await expect.poll(async () => (await itemIn(scenario, 'Write the brief')).checked).toBe(true);

    await screen.getByRole('button', /^Done, 1 card/).click();
    await screen.getByRole('checkbox', 'Mark ‘Write the brief’ not done').click();
    await expect.poll(async () => (await itemIn(scenario, 'Write the brief')).checked).toBe(false);
    // It returns to its own column.
    await expect(screen.getByRole('region', 'Planned').getByRole('button', /^Write the brief\./)).toBeVisible();
  });
});
