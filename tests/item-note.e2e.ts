import { expect } from 'e2e';
import { test } from './fixtures/app';

test('a late item note shows line one below the toolbar on its first render', async ({ scenario, browser, screen }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await scenario.open('/note/items:mockitem0', {
    lists: 1, holdNote: true,
    items: [{ name: 'Long note', description: 'Line one\n' + 'More text\n'.repeat(200) }],
  });
  await expect(screen.getByRole('status', 'Loading note')).toBeVisible();
  await browser.evaluate(() => {
    const main = document.getElementById('main-content')!;
    // A scroll while loading used to survive autofocus, leaving line one under the sticky header.
    main.scrollTop = 78;
    const observer = new MutationObserver(() => {
      const note = main.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note body"]');
      if (!note) return;
      observer.disconnect();
      const header = main.querySelector('header')!.getBoundingClientRect();
      const body = note.getBoundingClientRect();
      note.dataset.firstLineVisible = String(
        note.value.startsWith('Line one\n') && note.scrollTop === 0 &&
        body.top >= header.bottom && body.top + parseFloat(getComputedStyle(note).lineHeight) <= innerHeight
      );
    });
    observer.observe(main, { childList: true, subtree: true });
    return null;
  });

  await scenario.releaseNote();
  await expect(screen.getByRole('textbox', 'Note body')).toBeVisible();
  expect(await browser.evaluate(() => {
    const note = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note body"]')!;
    const header = document.querySelector('#main-content header')!;
    return {
      firstLineVisible: note.dataset.firstLineVisible === 'true',
      belowHeader: note.getBoundingClientRect().top >= header.getBoundingClientRect().bottom,
      scrollTop: note.scrollTop,
      focused: document.activeElement === note,
    };
  })).toEqual({ firstLineVisible: true, belowHeader: true, scrollTop: 0, focused: true });
});
