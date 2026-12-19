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
      if (li.querySelector('.board-card-body')?.getAttribute('title') === n) return li.dataset.cardId ?? null;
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

  test('a setup the board can\'t hold explains why in plain words', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    const aisles = ['produce', 'bakery', 'deli', 'meat', 'dairy', 'frozen', 'beverages', 'snacks', 'canned', 'pasta', 'condiments', 'baking', 'breakfast', 'household', 'health'];
    await openList(scenario, screen, { items: aisles.map(a => ({ name: `From ${a}`, groceryAisle: a })) });

    await screen.getByRole('button', 'Board').click();
    await screen.getByRole('button', 'Column').click();
    await screen.getByRole('textbox', 'Column 6 name').fill('Shipped');
    await screen.getByRole('button', 'Create board').click();

    const alert = screen.getByRole('alert');
    await expect(alert).toHaveText('This list already uses 15 other aisles, so the board would have more than 20 columns. Start with 5 columns or fewer.');
    expect((await scenario.state()).lists[0].itemCategories).toBeUndefined();
    expect(await scenario.takeRefusals()).toEqual(['This list already uses 15 other aisles, so the board would have more than 20 columns. Start with 5 columns or fewer.']);
  });

  test('on a phone, a refused setup shows why on screen and keeps focus on Create board', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 390, height: 844 });
    const aisles = ['produce', 'bakery', 'deli', 'meat', 'dairy', 'frozen', 'beverages', 'snacks', 'canned', 'pasta', 'condiments', 'baking', 'breakfast', 'household', 'health'];
    await openList(scenario, screen, { items: aisles.map(a => ({ name: `From ${a}`, groceryAisle: a })) });

    await screen.getByRole('button', 'Board').click();
    await screen.getByRole('button', 'Column').click();
    await screen.getByRole('textbox', 'Column 6 name').fill('Shipped');
    await screen.getByRole('button', 'Create board').click();

    await expect(screen.getByRole('alert')).toHaveText(/Start with 5 columns or fewer\./);
    const seen = await browser.evaluate(() => {
      const alert = document.querySelector('[role="alert"]')!.getBoundingClientRect();
      const active = document.activeElement as HTMLElement | null;
      return { top: alert.top, bottom: alert.bottom, height: window.innerHeight, focused: active?.textContent?.trim() ?? null };
    });
    expect(seen.focused).toBe('Create board');
    expect(seen.top).toBeGreaterThanOrEqual(0);
    expect(seen.bottom).toBeLessThanOrEqual(seen.height);
    expect(await browser.evaluate(() => {
      const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Create board');
      return button?.getAttribute('aria-describedby') === document.querySelector('[role="alert"]')?.id;
    })).toBe(true);
    await scenario.takeRefusals();

    // Editing the columns clears the stale refusal: the form's own reason shows instead,
    // and once the columns fit there is no alert at all.
    await screen.getByRole('textbox', 'Column 1 name').fill('In review');
    await expect(screen.getByRole('alert')).toHaveText('Two columns are called “in review”.');
    await screen.getByRole('textbox', 'Column 1 name').fill('Waiting on me');
    await screen.getByRole('button', 'Remove Shipped').click();
    await expect(screen.getByRole('alert')).not.toBeVisible();
  });

  test('removing a starter column moves focus to a nearby control, not the page', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    await openList(scenario, screen, { items: [{ name: 'Ship the release' }] });
    await screen.getByRole('button', 'Board').click();
    await expect(screen.getByRole('heading', 'Show this list as a board')).toBeVisible();
    // The next column's Remove button takes focus…
    await screen.getByRole('button', 'Remove In review').click();
    await expect(screen.getByRole('button', 'Remove In progress')).toBeFocused();
    // …or the previous one's when the last column goes…
    await screen.getByRole('button', 'Remove Held').click();
    await expect(screen.getByRole('button', 'Remove Planned')).toBeFocused();
    await screen.getByRole('button', 'Remove Waiting on me').click();
    await expect(screen.getByRole('button', 'Remove In progress')).toBeFocused();
    await screen.getByRole('button', 'Remove In progress').click();
    await expect(screen.getByRole('button', 'Remove Planned')).toBeFocused();
    // …and Add column once there are none left.
    await screen.getByRole('button', 'Remove Planned').click();
    await expect(screen.getByRole('button', 'Column')).toBeFocused();
    await expect(screen.getByRole('alert')).toHaveText('Add at least one column.');
  });

  test('a double-click on Remove removes one column, not the one that slides under it', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    await openList(scenario, screen, { items: [{ name: 'Ship the release' }] });
    await screen.getByRole('button', 'Board').click();
    await screen.getByRole('button', 'Remove In review').doubleTap();
    await expect(screen.getByRole('textbox', 'Column 2 name')).toHaveValue('In progress');
    await expect(screen.getByRole('button', 'Remove In progress')).toBeVisible();
    await expect(screen.getByRole('textbox', 'Column 4 name')).toHaveValue('Held');
  });

  test('while Create board runs the columns are locked, and a refusal leaves focus where the person was typing', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    const aisles = ['produce', 'bakery', 'deli', 'meat', 'dairy', 'frozen', 'beverages', 'snacks', 'canned', 'pasta', 'condiments', 'baking', 'breakfast', 'household', 'health'];
    await openList(scenario, screen, { items: aisles.map(a => ({ name: `From ${a}`, groceryAisle: a })), holdBoardSetup: true });

    await screen.getByRole('button', 'Board').click();
    await screen.getByRole('button', 'Column').click();
    await screen.getByRole('textbox', 'Column 6 name').fill('Shipped');
    await screen.getByRole('button', 'Create board').click();
    await expect(screen.getByRole('button', 'Creating…')).toBeVisible();

    // The six columns on their way can't be changed under them: Remove and Add are off,
    // and typing or deleting in a name does nothing.
    await expect(screen.getByRole('button', 'Remove Shipped')).toBeDisabled();
    await expect(screen.getByRole('button', 'Column')).toBeDisabled();
    const name = screen.getByRole('textbox', 'Column 6 name');
    await name.click();
    await name.press('Backspace');
    await name.pressSequentially('X');
    await expect(name).toHaveValue('Shipped');
    await expect(name).toHaveAttribute('aria-readonly', 'true');

    await scenario.releaseBoardSetup();

    // The refusal is for exactly these columns, so it says why; focus stays in the name.
    const refusal = 'This list already uses 15 other aisles, so the board would have more than 20 columns. Start with 5 columns or fewer.';
    await expect(screen.getByRole('alert')).toHaveText(refusal);
    await expect(screen.getByRole('button', 'Create board')).toBeEnabled();
    await expect(name).toBeFocused();
    expect(await scenario.takeRefusals()).toEqual([refusal]);
    expect((await scenario.state()).lists[0].itemCategories).toBeUndefined();

    // Unlocked again: the person can fix the columns.
    await screen.getByRole('button', 'Remove Shipped').click();
    await expect(screen.getByRole('textbox', 'Column 6 name')).toHaveCount(0);
  });

  test('a wheel over cards scrolls the column vertically and the board sideways', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 800, height: 860 });
    await openList(scenario, screen, {
      ...BOARD,
      items: Array.from({ length: 24 }, (_, order) => ({ name: `Task ${order}`, groceryAisle: 'planned', order })),
    });
    await expect(screen.getByRole('region', 'Planned')).toBeVisible();
    const card = await centreOf(browser, await cardSelector(browser, 'Task 0'));
    await browser.mouse.move(card.x, card.y);
    await browser.mouse.wheel(0, 160);
    await expect.poll(() => browser.evaluate(() => document.querySelector('[data-board-cards]')!.scrollTop)).toBeGreaterThan(0);
    const boardLeft = () => browser.evaluate(() => document.querySelector('[data-board-scroller]')!.scrollLeft);
    await browser.mouse.wheel(260, 0);
    await expect.poll(boardLeft).toBeGreaterThan(100);

    // Emulate a platform that reports Shift+wheel on Y instead of X.
    const prevented = await browser.evaluate(() => {
      const wheel = new WheelEvent('wheel', { shiftKey: true, deltaY: -260, bubbles: true, cancelable: true });
      document.querySelector('[data-board-cards]')!.dispatchEvent(wheel);
      return wheel.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await expect.poll(boardLeft).toBe(0);

    // Phone columns grow to fit their cards, so vertical scrolling belongs to main.
    await browser.setViewport({ width: 390, height: 844 });
    await expect(screen.getByRole('tablist', 'Columns')).toBeVisible();
    const phoneCard = await centreOf(browser, await cardSelector(browser, 'Task 0'));
    await browser.mouse.move(phoneCard.x, phoneCard.y);
    await browser.mouse.wheel(0, 160);
    await expect.poll(() => browser.evaluate(() => document.querySelector('main')!.scrollTop)).toBeGreaterThan(0);
  });

  test('paging across phone columns keeps the vertical position and reveals the selected tab', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 390, height: 844 });
    const items = Array.from({ length: 30 }, (_, order) => ({ name: `Task ${order}`, groceryAisle: 'planned', order }));
    await openList(scenario, screen, { ...BOARD, items });
    await expect(screen.getByRole('tablist', 'Columns')).toBeVisible();
    const pageTop = () => browser.evaluate(() => document.querySelector('main')!.scrollTop);
    await browser.mouse.move(180, 500);
    await browser.mouse.wheel(0, 600);
    await expect.poll(pageTop).toBe(600);

    await browser.mouse.wheel(1200, 0);
    await expect.poll(() => browser.evaluate(() => {
      const tab = document.querySelector('#board-tab-done[aria-selected="true"]');
      return !!tab && tab.getBoundingClientRect().right <= innerWidth;
    })).toBe(true);
    expect(await pageTop()).toBe(600);
  });

  test('a short desktop window scrolls the page over a column that fits', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1024, height: 520 });
    const items = Array.from({ length: 20 }, (_, order) => ({ name: `Task ${order}`, groceryAisle: 'planned', order }));
    await openList(scenario, screen, { ...BOARD, items: [...items, ...BOARD.items] });
    await expect(screen.getByRole('region', 'Doing')).toBeVisible();
    const card = await centreOf(browser, await cardSelector(browser, 'Fix the login bug'));
    await browser.mouse.move(card.x, card.y);
    await browser.mouse.wheel(0, 120);
    await expect.poll(() => browser.evaluate(() => document.querySelector('main')!.scrollTop)).toBeGreaterThan(0);
  });

  test('moves a card to another column by dragging it', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    const from = await centreOf(browser, await cardSelector(browser, 'Book the venue'));
    const to = await centreOf(browser, '[data-board-column="doing"] [data-board-cards]');
    await drag(browser, from, { x: to.x, y: to.y + 40 });
    await expect(screen.getByRole('dialog')).not.toBeVisible();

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
    await expect(screen.getByRole('button', 'Undo')).toBeVisible();
    await expect(screen.getByRole('region', 'Doing').getByRole('button', /^Fix the login bug\./)).not.toBeVisible();
  });

  test('a cancelled drag puts the card back instead of dropping it', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    const from = await centreOf(browser, await cardSelector(browser, 'Fix the login bug'));
    const to = await centreOf(browser, '[data-board-done]');
    // Remember the mouse's pointer id so the cancel below belongs to this drag.
    await browser.evaluate(() => {
      window.addEventListener('pointermove', e => { (window as unknown as { lastPointerId: number }).lastPointerId = e.pointerId; });
      return null;
    });
    await browser.mouse.move(from.x, from.y);
    await browser.mouse.down();
    for (let i = 1; i <= 12; i++) {
      await browser.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
    }
    // The browser takes the gesture (a scroll, a system sheet): no drop.
    // It fires over the Done rail, where a drop would mark the card done.
    await browser.evaluate((at: { x: number; y: number }) => {
      const pointerId = (window as unknown as { lastPointerId: number }).lastPointerId;
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId, isPrimary: true, clientX: at.x, clientY: at.y }));
      return null;
    }, to);
    await browser.mouse.up();
    await browser.evaluate(() => new Promise<null>(r => setTimeout(() => r(null), 300)));

    expect((await itemIn(scenario, 'Fix the login bug')).checked).toBeFalsy();
    await expect(screen.getByRole('region', 'Doing').getByRole('button', /^Fix the login bug\./)).toBeVisible();
  });

  test('marking the last card done leaves focus on its column', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    await openList(scenario, screen, { ...BOARD, items: [{ name: 'Fix the login bug', groceryAisle: 'doing', order: 0 }] });
    await expect(screen.getByRole('region', 'Doing')).toBeVisible();

    await screen.getByRole('checkbox', 'Mark ‘Fix the login bug’ done').click();
    await expect.poll(async () => (await itemIn(scenario, 'Fix the login bug')).checked).toBe(true);
    await expect(screen.getByRole('button', 'Add card to Doing')).toBeFocused();
  });

  test('setting up a board keeps cards already filed in an aisle', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    await openList(scenario, screen, { items: [{ name: 'Milk', groceryAisle: 'dairy' }, { name: 'Ship the release' }] });

    await screen.getByRole('button', 'Board').click();
    await screen.getByRole('button', 'Create board').click();
    await expect(screen.getByRole('region', 'Waiting on me')).toBeVisible();

    const state = await scenario.state();
    expect(state.items.find(i => i.name === 'Milk')?.groceryAisle).toBe('dairy');
    expect(state.lists[0].itemCategories?.some(c => c.id === 'dairy')).toBe(true);
    expect(state.lists[0].itemCategories?.at(-1)?.id).toBe('other');
    await expect(screen.getByRole('button', /^Milk\./)).toBeVisible();
  });

  test('on a phone, the Done page lines up with the other pages', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 390, height: 844 });
    await openList(scenario, screen, BOARD);
    const pageLeft = (id: string) => browser.evaluate((pid: string) => {
      const el = document.getElementById(`board-page-${pid}`);
      return el ? Math.round(el.getBoundingClientRect().left) : -1;
    }, id);

    await expect.poll(() => pageLeft('planned')).toBe(16);
    await browser.locator('#board-tab-done').click();
    await expect.poll(() => pageLeft('done')).toBe(16);
  });

  test('on a phone, holding a card at the bottom of the screen scrolls down to later slots', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 390, height: 844 });
    const items = Array.from({ length: 40 }, (_, i) => ({ name: `Bulk ${String(i + 1).padStart(3, '0')}`, groceryAisle: 'planned', order: i }));
    await openList(scenario, screen, { ...BOARD, items });
    await expect(screen.getByRole('button', /^Bulk 001\./)).toBeVisible();

    const from = await centreOf(browser, await cardSelector(browser, 'Bulk 001'));
    await browser.mouse.move(from.x, from.y);
    await browser.mouse.down();
    for (let i = 1; i <= 12; i++) await browser.mouse.move(from.x, from.y + ((832 - from.y) * i) / 12);
    await browser.evaluate(() => new Promise<null>(r => setTimeout(() => r(null), 1600)));
    // The page has scrolled on; let go back inside the column.
    for (let i = 1; i <= 6; i++) await browser.mouse.move(from.x, 832 - (232 * i) / 6);
    await browser.mouse.up();

    await expect.poll(async () => {
      const state = await scenario.state();
      const column = state.items.filter(i => i.groceryAisle === 'planned').sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      return column.findIndex(i => i.name === 'Bulk 001');
    }).toBeGreaterThan(15);
  });

  test('Undo restores a completed card at its original position, not the top', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);
    const name = 'Book the venue';
    const before = await itemIn(scenario, name);
    const checkbox = screen.getByRole('checkbox', 'Mark ‘Book the venue’ done');
    // The blank strip below the box used to complete the card too.
    expect(await browser.evaluate(() => {
      const box = document.querySelector('[aria-label="Mark ‘Book the venue’ done"]')!;
      const card = box.closest('li')!.getBoundingClientRect();
      return document.elementFromPoint(card.left + 18, card.bottom - 2)?.closest('[role="checkbox"]') == null;
    })).toBe(true);

    await checkbox.click();
    await expect.poll(async () => (await itemIn(scenario, name)).checked).toBe(true);
    const undo = screen.getByRole('button', 'Undo');
    await undo.click();
    await expect(undo).toHaveCount(0);
    await expect.poll(async () => (await itemIn(scenario, name)).checked).toBe(false);
    await expect(screen.getByRole('region', 'Planned').getByRole('button', /^Book the venue\./)).toBeFocused();
    const after = await itemIn(scenario, name);
    expect(after.groceryAisle).toBe(before.groceryAisle);
    expect(after.order).toBe(before.order);
  });

  test('quick keyboard completions can be undone independently until their toasts expire', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);
    await browser.locator(await cardSelector(browser, 'Write the brief')).focus();
    await browser.keyboard.press('x');
    await expect(screen.getByRole('button', /^Book the venue\./)).toBeFocused();
    await browser.keyboard.press('x');
    const undo = screen.getByRole('button', 'Undo');
    await expect(undo).toHaveCount(2);
    // Focus holds this toast while the other one expires on schedule.
    await browser.locator('button[aria-describedby^="done-"]').first().focus();
    await expect(undo).toHaveCount(1, { timeout: 9000 });
    await expect(undo).toBeFocused();
    await browser.keyboard.press('Enter');
    await expect(screen.getByRole('button', /^Write the brief\./)).toBeFocused();
    await expect(undo).toHaveCount(0);
    expect((await itemIn(scenario, 'Book the venue')).checked).toBe(true);
  });

  test('focus returns to a card when a collaborator reopens it while Undo has focus', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);
    const name = 'Book the venue';
    await screen.getByRole('checkbox', 'Mark ‘Book the venue’ done').click();
    await expect.poll(async () => (await itemIn(scenario, name)).checked).toBe(true);
    await browser.locator('button[aria-describedby^="done-"]').focus();
    const undo = screen.getByRole('button', 'Undo');
    await expect(undo).toBeFocused();
    await scenario.collaboratorEdit((await itemIn(scenario, name))._id, { checked: false });
    await expect(undo).toHaveCount(0);
    await expect(screen.getByRole('button', /^Book the venue\./)).toBeFocused();
  });

  test('the board undo shortcut restores the last completion from the next card', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);
    await browser.locator(await cardSelector(browser, 'Write the brief')).focus();
    await browser.keyboard.press('x');
    await expect(screen.getByRole('button', /^Book the venue\./)).toBeFocused();
    await browser.keyboard.press('Control+z');
    await expect(screen.getByRole('button', /^Write the brief\./)).toBeFocused();
    await expect(screen.getByRole('button', 'Undo')).toHaveCount(0);
    await expect.poll(async () => (await itemIn(scenario, 'Write the brief')).checked).toBe(false);
  });

  test('on a phone, Mark done lives in the card menu and supports Undo', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 390, height: 844 });
    await openList(scenario, screen, BOARD);
    await expect(screen.getByRole('button', /^Write the brief\./)).toBeVisible();
    await expect(screen.getByRole('checkbox', 'Mark ‘Write the brief’ done')).toHaveCount(0);
    await screen.getByRole('button', 'Move ‘Write the brief’').click();
    await screen.getByRole('menuitem', /Mark done/).click();
    await screen.getByRole('button', 'Undo').click();
    await expect(screen.getByRole('button', /^Write the brief\./)).toBeFocused();
    await expect.poll(async () => (await itemIn(scenario, 'Write the brief')).checked).toBe(false);
  });

  test('marks a card done with its checkbox and back again from Done', async ({ screen, scenario, browser }) => {
    await openBoard(scenario, screen, browser);

    await screen.getByRole('checkbox', 'Mark ‘Write the brief’ done').click();
    await expect.poll(async () => (await itemIn(scenario, 'Write the brief')).checked).toBe(true);

    await screen.getByRole('button', /^Done, 1 card/).click();
    await screen.getByRole('checkbox', 'Mark ‘Write the brief’ not done').click();
    await expect(screen.getByRole('button', 'Undo')).toHaveCount(0);
    await expect.poll(async () => (await itemIn(scenario, 'Write the brief')).checked).toBe(false);
    // It returns to its own column.
    await expect(screen.getByRole('region', 'Planned').getByRole('button', /^Write the brief\./)).toBeVisible();
  });

  test('filters by a project tag, keeps it after a reload, and tags cards added under it', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    await openList(scenario, screen, {
      ...BOARD,
      tags: [{ name: 'Boop', color: '#7c3aed' }, { name: '1Keep', color: '#0ea5e9' }],
      items: [
        { name: 'Write the brief', groceryAisle: 'planned', order: 0, tags: ['Boop'] },
        { name: 'Book the venue', groceryAisle: 'planned', order: 1, tags: ['1Keep'] },
        { name: 'Fix the login bug', groceryAisle: 'doing', order: 0, tags: ['Boop'] },
      ],
    });
    // Tags show on the card and in its label.
    await expect(screen.getByRole('button', /^Write the brief\. Planned\. Tagged Boop\./)).toBeVisible();

    const boop = screen.getByRole('button', 'Boop, 2 open cards');
    await boop.click();
    await expect(boop).toHaveAttribute('aria-pressed', 'true');
    await expect(screen.getByRole('button', /^Book the venue\./)).not.toBeVisible();
    await expect(screen.getByRole('region', 'Doing').getByRole('button', /^Fix the login bug\./)).toBeVisible();

    // The chosen tag survives a reload.
    await browser.reload();
    await expect(screen.getByRole('button', 'Boop, 2 open cards')).toHaveAttribute('aria-pressed', 'true');
    await expect(screen.getByRole('button', /^Write the brief\./)).toBeVisible();
    await expect(screen.getByRole('button', /^Book the venue\./)).not.toBeVisible();

    // A card added while filtered gets the tag, so it stays in view.
    await screen.getByRole('button', 'Add card to Planned').click();
    await screen.getByRole('textbox', 'New card in Planned').fill('Draft the post');
    await browser.keyboard.press('Enter');
    await expect.poll(async () => (await itemIn(scenario, 'Draft the post')).tags).toEqual(['tags:mocktag0']);
    await expect(screen.getByRole('button', /^Draft the post\./)).toBeVisible();

    // Keyboard: one Tab stop; arrows move between chips, and All cards clears the filter.
    await screen.getByRole('button', 'Boop, 3 open cards').focus();
    await browser.keyboard.press('Home');
    await expect(screen.getByRole('button', 'All cards')).toBeFocused();
    await browser.keyboard.press('Enter');
    await expect(screen.getByRole('button', 'All cards')).toHaveAttribute('aria-pressed', 'true');
    await expect(screen.getByRole('button', /^Book the venue\./)).toBeVisible();
  });

  test('a saved tag that no longer exists filters nothing and is forgotten', async ({ screen, scenario, browser }) => {
    await browser.setViewport({ width: 1280, height: 860 });
    await openList(scenario, screen, {
      ...BOARD,
      tags: [{ name: 'Boop', color: '#7c3aed' }],
      storage: { 'boop.board.tag.lists:mocklist0': 'tags:deleted' },
    });
    await expect(screen.getByRole('button', 'All cards')).toHaveAttribute('aria-pressed', 'true');
    await expect(screen.getByRole('button', /^Book the venue\./)).toBeVisible();
    await expect(screen.getByRole('button', /^Fix the login bug\./)).toBeVisible();
    await expect.poll(() => browser.evaluate(() => localStorage.getItem('boop.board.tag.lists:mocklist0'))).toBe(null);
  });
});

test('waiting cards show the request, elapsed time and lower bounds', async ({ browser, screen, scenario }) => {
  await browser.setViewport({ width: 390, height: 844 });
  const now = Date.now();
  const day = 86400000;
  const groceryAisle = 'waiting-on-me';
  await openList(scenario, screen, {
    itemViewMode: 'board',
    itemCategories: [{ id: groceryAisle, name: 'Waiting on me', order: 0, emoji: '👋' }, COLUMNS[2]],
    items: [
      { name: 'New', groceryAisle, columnEnteredAt: now - 3600000, needsBrianTo: 'Pick a date.' },
      { name: 'Older', groceryAisle, columnEnteredAt: now - 3 * day },
      { name: 'Legacy', groceryAisle, updatedAt: now - 9 * day },
    ],
  });
  await expect(screen.getByRole('button', /^New\..*Needs you to: Pick a date/)).toBeVisible();
  // Visible copies of the button's accessible name should not be read twice.
  expect(await browser.evaluate(() => {
    const card = document.querySelector('.board-card-body[title="New"]')!.closest('li')!;
    const hidden = Array.from(card.querySelectorAll('[aria-hidden="true"]'), el => el.textContent);
    return ['New', 'Pick a date.'].every(text => hidden.includes(text));
  })).toBe(true);
  expect(await browser.evaluate(() => Array.from(document.querySelectorAll('[data-column-age]'),
    el => [el.getAttribute('data-column-age'), el.textContent]))).toEqual([
    ['neutral', '1h in Waiting on me'], ['amber', '3d in Waiting on me'], ['red', 'at least 9d in Waiting on me'],
  ]);
});

test('a board card has a reloadable URL and saves inline edits on Enter and Back', async ({ browser, screen, scenario }) => {
  await openBoard(scenario, screen, browser);
  const item = await itemIn(scenario, 'Book the venue');
  await screen.getByRole('button', /^Book the venue\./).click();
  const title = screen.getByRole('textbox', 'Title');
  await expect(title).toHaveValue(item.name);
  expect(await browser.evaluate(() => new URL(location.href).searchParams.get('card'))).toBe(item._id);
  await title.fill('Choose the venue');
  await browser.keyboard.press('Enter');
  await expect.poll(async () => (await scenario.state()).items.find(i => i._id === item._id)?.name).toBe('Choose the venue');
  await screen.getByRole('textbox', 'Description').fill('Check capacity first');
  await browser.evaluate(() => { history.back(); return null; });
  await expect(screen.getByRole('button', /^Choose the venue\./)).toBeVisible();
  await expect.poll(async () => (await scenario.state()).receipts.length).toBeGreaterThanOrEqual(2);
  await browser.evaluate(() => { history.forward(); return null; });
  await expect(title).toHaveValue('Choose the venue');
  await browser.reload();
  await expect(screen.getByText('Check capacity first')).toBeVisible();
  await browser.keyboard.press('Escape');
  await expect(screen.getByRole('button', /^Choose the venue\./)).toBeVisible();
  expect(await browser.evaluate(() => new URL(location.href).searchParams.has('card'))).toBe(false);
});

test('a linked waiting card fills a phone and closes onto the board', async ({ browser, screen, scenario }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await scenario.open('/list/lists:mocklist0?card=items%3Amockitem0', {
    lists: 1,
    itemCategories: [{ id: 'waiting-on-me', name: 'Waiting on me', order: 0, emoji: '👋' }, COLUMNS[2]],
    items: [{ name: 'Venue', groceryAisle: 'waiting-on-me', updatedAt: Date.now() - 3 * 86400000, needsBrianTo: 'Choose a date' }],
  });
  await expect(screen.getByRole('textbox', 'Needs you to')).toHaveValue('Choose a date');
  expect(await browser.evaluate(() => {
    const el = document.querySelector('dialog[open]')!;
    return [el.clientWidth === innerWidth, el.scrollWidth === el.clientWidth, el.textContent?.includes('at least 3d in Waiting on me')];
  })).toEqual([true, true, true]);
  await screen.getByRole('button', 'Close card').click();
  await expect(screen.getByRole('button', /^Venue\./)).toBeVisible();
});

test('card activity shows only this thread and appends an editor reply after the bot', async ({ browser, screen, scenario }) => {
  await browser.setViewport({ width: 320, height: 740 });
  await scenario.open('/list/lists:mocklist0?card=items%3Amockitem1', {
    ...BOARD, lists: 1, listRole: 'editor',
    comments: [
      { itemId: 'items:mockitem0', text: 'Unrelated' },
      { itemId: 'items:mockitem1', agentName: 'Loupe', text: 'Which room?' },
    ],
  });
  const activity = screen.getByRole('region', 'Activity');
  await expect(activity.getByText(/^Loupe$/)).toBeVisible();
  await expect(activity.getByText(/^bot$/i)).toBeVisible();
  await expect(activity.getByText('Unrelated')).not.toBeVisible();
  const input = activity.getByRole('textbox', 'Add a comment');
  const send = activity.getByRole('button', 'Send comment');
  await input.fill('   ');
  await expect(send).toBeDisabled();
  await input.fill('  The green room.  ');
  await send.click();
  await expect(input).toHaveValue('');
  await expect(activity.getByText('The green room.')).toBeVisible();
  await browser.reload();
  await expect(activity.getByText('The green room.')).toBeVisible();
  expect(await browser.evaluate(() => {
    const thread = document.querySelector('[aria-label="Activity"]')!;
    return [thread.scrollWidth <= thread.clientWidth, ...Array.from(thread.querySelectorAll('p'), p => p.textContent)];
  })).toEqual([true, 'Which room?', 'The green room.']);
});

test('viewers can read card activity without reply or delete controls', async ({ screen, scenario }) => {
  await scenario.open('/list/lists:mocklist0?card=items%3Amockitem0', {
    ...BOARD, lists: 1, listRole: 'viewer',
    items: [{ ...BOARD.items[0], description: '## Viewer notes' }],
    comments: [{ itemId: 'items:mockitem0', text: '**Review complete**' }],
  });
  await expect(screen.getByRole('heading', 'Viewer notes')).toBeVisible();
  await expect(screen.getByRole('button', 'Edit description')).toHaveCount(0);
  await expect(screen.getByText('Review complete')).toBeVisible();
  await expect(screen.getByRole('textbox', 'Add a comment')).not.toBeVisible();
  await expect(screen.getByRole('button', 'Delete comment')).not.toBeVisible();
});

test('press and release in card padding opens the issue panel', async ({ browser, screen, scenario }) => {
  await openBoard(scenario, screen, browser);
  const point = await browser.evaluate((selector: string) => {
    const card = document.querySelector(selector)!.closest('li')!.getBoundingClientRect();
    return { x: card.left + card.width / 2, y: card.top + 5 };
  }, await cardSelector(browser, 'Write the brief'));
  // A short drag that ends on the very same button still produces a click.
  await drag(browser, point, { x: point.x + 12, y: point.y });
  expect(await browser.evaluate(() => new URL(location.href).searchParams.has('card'))).toBe(false);
  await browser.mouse.move(point.x, point.y);
  await browser.mouse.down();
  await browser.mouse.up();
  await expect(screen.getByRole('dialog', 'Board card: Write the brief')).toBeVisible();
});

test('a card opens with Enter and still moves with Space and arrows', async ({ browser, screen, scenario }) => {
  await openBoard(scenario, screen, browser);
  const card = await cardSelector(browser, 'Book the venue');
  await browser.locator(card).focus();
  await browser.keyboard.press('Space');
  await browser.keyboard.press('ArrowRight');
  await browser.keyboard.press('Space');
  await expect.poll(async () => (await itemIn(scenario, 'Book the venue')).groceryAisle).toBe('doing');
  await expect(screen.getByRole('dialog')).not.toBeVisible();
  await browser.keyboard.press('Enter');
  await expect(screen.getByRole('dialog', 'Board card: Book the venue')).toBeVisible();
});

test('a touch tap on metadata opens the card, while a link keeps its own action', async ({ browser, screen, scenario }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await openList(scenario, screen, {
    ...BOARD, tags: [{ name: 'Event', color: '#fedcba' }],
    items: [{ ...BOARD.items[0], url: 'https://example.test/brief', tags: ['Event'] }],
  });
  const link = screen.getByRole('link', /Link to example.test/);
  await expect(link).toHaveAttribute('href', 'https://example.test/brief');
  // Prevent the test from leaving the fixture.
  await browser.evaluate(() => {
    document.querySelector('.board-card a')!.addEventListener('click', e => e.preventDefault(), { once: true });
    return null;
  });
  await link.click();
  await expect(screen.getByRole('dialog')).not.toBeVisible();
  // The web engine's tap uses a mouse. Exercise the touch pointer path explicitly.
  const point = await centreOf(browser, '[data-card-tag]');
  await browser.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)!;
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerType: 'touch', pointerId: 2, isPrimary: true, clientX: x, clientY: y,
      }));
    }
    return null;
  }, point);
  await expect(screen.getByRole('dialog', 'Board card: Write the brief')).toBeVisible();
});

test('description and bot activity render safe GFM and edit the original source', async ({ browser, screen, scenario }) => {
  const description = [
    '## Release', '', '- [x] Build', '- [ ] Review', '', '[Docs](https://example.test/docs)',
    '', '<img src=x onerror="alert(1)">', '', '[unsafe](javascript:alert)', '',
    '```sh', 'echo ' + 'a'.repeat(100), '```',
  ].join('\n');
  await browser.setViewport({ width: 320, height: 740 });
  await scenario.open('/list/lists:mocklist0?card=items%3Amockitem0', {
    ...BOARD, lists: 1, items: [{ ...BOARD.items[0], description }],
    comments: [{ itemId: 'items:mockitem0', agentName: 'Loupe',
      text: '**Passed** [report](https://example.test/report)\n\n| Test | Result |\n| --- | --- |\n| `build` | OK |' }],
  });
  await expect(screen.getByRole('heading', 'Release')).toBeVisible();
  const activity = screen.getByRole('region', 'Activity');
  await expect(activity.getByRole('table')).toBeVisible();
  await expect(activity.getByRole('cell', 'build')).toBeVisible();
  for (const name of ['Docs', 'report']) {
    const link = screen.getByRole('link', name);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await expect(screen.getByRole('link', 'unsafe')).toHaveCount(0);
  expect(await browser.evaluate(() => {
    const panel = document.querySelector('dialog[open]')!;
    return {
      boxes: Array.from(panel.querySelectorAll<HTMLInputElement>('li input:disabled'), box => box.checked),
      rawImages: panel.querySelectorAll('img[src="x"]').length,
      overflow: panel.scrollWidth > panel.clientWidth,
      code: panel.querySelector('pre code')?.textContent?.startsWith('echo ') ?? false,
    };
  })).toEqual({ boxes: [true, false], rawImages: 0, overflow: false, code: true });

  await screen.getByRole('button', 'Edit description').click();
  const editor = screen.getByRole('textbox', 'Description');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(description);
  await editor.fill('## Updated');
  await browser.keyboard.press('Control+Enter');
  await expect(screen.getByRole('heading', 'Updated')).toBeVisible();
  await expect(screen.getByRole('button', 'Edit description')).toBeFocused();
  await browser.keyboard.press('Enter');
  await expect(editor).toBeFocused();
  await browser.keyboard.press('Meta+Enter');
  await expect(screen.getByRole('button', 'Edit description')).toBeFocused();
  await browser.reload();
  await expect(screen.getByRole('heading', 'Updated')).toBeVisible();
});

// Observe actual clicks after the app's handlers, then cancel external navigation.
async function captureWebLinks(browser: Browser, scope: 'dialog' | '.board-card') {
  await browser.evaluate(() => {
    document.addEventListener('click', event => {
      const link = (event.target as Element).closest('a');
      if (!link || event.defaultPrevented) return;
      event.preventDefault();
      document.body.dataset.followed = JSON.stringify([link.href, link.target, link.rel]);
    });
    return null;
  });
  return async (href: string) => {
    await browser.evaluate(() => { delete document.body.dataset.followed; return null; });
    await browser.locator(`${scope} a[href="${href}"]`).click();
    expect(await browser.evaluate(() => document.body.dataset.followed ?? null))
      .toBe(JSON.stringify([href, '_blank', 'noopener noreferrer']));
  };
}

test('bare URLs, GitHub PRs and Markdown links work throughout an issue, only over HTTP(S)', async ({ browser, screen, scenario }) => {
  const pr = 'https://github.com/aviarytech/boop/pull/123';
  const docs = 'http://example.test/docs';
  const card = 'https://example.test/card';
  const report = 'https://example.test/report';
  await scenario.open('/list/lists:mocklist0?card=items%3Amockitem0', {
    ...BOARD, lists: 1,
    items: [{ ...BOARD.items[0], url: card, description: `Read ${docs}. [mail](mailto:a@example.test) [data](data:text/plain,x)` }],
    comments: [{ itemId: 'items:mockitem0', agentName: 'Loupe',
      text: `See ${pr} and [report](${report}). [local](/settings) [script](javascript:alert) [ftp](ftp://example.test)` }],
  });
  await expect(screen.getByRole('region', 'Activity').getByRole('link', pr)).toBeVisible();
  const follow = await captureWebLinks(browser, 'dialog');
  for (const href of [docs, card, pr, report]) await follow(href);
  await expect(browser.locator('dialog a')).toHaveCount(4);
  await expect(screen.getByRole('button', 'Edit description')).toBeVisible();
});

test('card URLs and PR chips work in both densities and ignore the click after a drag', async ({ browser, screen, scenario }) => {
  const pr = 'https://github.com/aviarytech/boop/pull/123';
  const title = 'https://a.test/x_(y)';
  const request = 'http://b.test/info_(x(y))';
  const site = 'https://example.test/card';
  const groceryAisle = 'waiting-on-me';
  await browser.setViewport({ width: 1280, height: 860 });
  await openList(scenario, screen, {
    itemViewMode: 'board',
    itemCategories: [{ id: groceryAisle, name: 'Waiting on me', order: 0, emoji: '👋' }, COLUMNS[2]],
    items: [
      { name: `See (${title}).`, url: pr, groceryAisle, needsBrianTo: `Read (${request}).` },
      { name: 'More info', url: site, groceryAisle },
      { name: 'No link', url: 'data:text/plain,x', groceryAisle },
    ],
  });
  const follow = await captureWebLinks(browser, '.board-card');
  await expect(screen.getByRole('link', 'Pull request boop #123')).toBeVisible();
  await expect(screen.getByRole('link', title)).toBeVisible();
  await expect(screen.getByRole('link', request)).toBeVisible();
  const point = await centreOf(browser, '.board-card a[aria-label^="Pull request"]');
  await drag(browser, point, { x: point.x + 12, y: point.y });
  expect(await browser.evaluate(() => document.body.dataset.followed ?? null)).toBe(null);
  // Escape cancels the drag while the pointer is still held over the link.
  await browser.mouse.move(point.x, point.y);
  await browser.mouse.down();
  await browser.mouse.move(point.x + 12, point.y);
  await expect(browser.locator('.board-lift')).toHaveCount(1);
  await browser.keyboard.press('Escape');
  await expect(browser.locator('.board-lift')).toHaveCount(0);
  await browser.mouse.up();
  expect(await browser.evaluate(() => document.body.dataset.followed ?? null)).toBe(null);
  for (const compact of [false, true]) {
    if (compact) await screen.getByRole('button', /Density: Comfortable/).click();
    await expect(browser.locator('.board-card a')).toHaveCount(4);
    for (const href of [pr, title, request, site]) await follow(href);
    await expect(screen.getByRole('dialog')).not.toBeVisible();
  }
});

test('a URL-only title offers both the destination and an explicit way to open the card', async ({ browser, screen, scenario }) => {
  const name = 'https://github.com/aviarytech/boop/pull/362';
  await browser.setViewport({ width: 1280, height: 860 });
  await openList(scenario, screen, { ...BOARD, items: [{ ...BOARD.items[0], name }] });
  await screen.getByRole('button', /Density: Comfortable/).click();
  const follow = await captureWebLinks(browser, '.board-card');
  await follow(name);
  const point = await centreOf(browser, '.board-card [data-open-card]');
  await screen.tapAt(point);
  await expect(screen.getByRole('dialog', `Board card: ${name}`)).toBeVisible();
});

test('Markdown headings stay below the card title on phone and desktop', async ({ browser, screen, scenario }) => {
  await scenario.open('/list/lists:mocklist0?card=items%3Amockitem0', {
    ...BOARD, lists: 1, items: [{ ...BOARD.items[0], description: '# Description heading' }],
    comments: [{ itemId: 'items:mockitem0', agentName: 'Loupe', text: '# Activity heading' }],
  });
  await expect(screen.getByRole('heading', 'Activity heading')).toBeVisible();
  for (const width of [390, 1280]) {
    await browser.setViewport({ width, height: 840 });
    const [title, description, comment] = await browser.evaluate(() =>
      Array.from(document.querySelectorAll('dialog textarea[aria-label="Title"], dialog h1'),
        el => parseFloat(getComputedStyle(el).fontSize)));
    expect(description).toBeLessThan(title);
    expect(comment).toBeLessThan(description);
  }
});

test('progress appears live on a narrow card and open panel, then disappears on completion', async ({ browser, screen, scenario }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await openList(scenario, screen, BOARD);
  const card = await itemIn(scenario, 'Write the brief');
  const now = Date.now();
  const minute = 60_000;
  await scenario.collaboratorEdit(card._id, {
    workStartedAt: now - 150 * minute, progressUpdatedAt: now, step: 2, totalSteps: 4,
    etaAt: now + 20 * minute, note: 'Reviewing the draft',
  });
  await screen.getByRole('button', /^Write the brief\..*step 2 of 4.*min left/).click();
  await expect(screen.getByText('Reviewing the draft')).toBeVisible();
  const tones = () => browser.evaluate(() => Array.from(document.querySelectorAll('[data-work-progress]'),
    el => el.getAttribute('data-work-progress')));
  await expect.poll(tones).toEqual(['active', 'active']);
  await scenario.collaboratorEdit(card._id, { etaAt: now - 15 * minute });
  await expect.poll(tones).toEqual(['amber', 'amber']);
  await scenario.collaboratorEdit(card._id, { progressUpdatedAt: now - 120 * minute });
  await expect.poll(tones).toEqual(['red', 'red']);
  expect(await browser.evaluate(() => {
    const dialog = document.querySelector('dialog[open]')!;
    return dialog.clientWidth === dialog.scrollWidth && dialog.textContent?.includes('no update 2h');
  })).toBe(true);
  await scenario.collaboratorEdit(card._id, { checked: true, checkedAt: Date.now() });
  await expect.poll(tones).toEqual([]);
});
