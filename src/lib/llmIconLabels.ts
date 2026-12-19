/**
 * LLM mode: mark icon-only buttons so CSS can print their accessible name
 * beside the icon (index.css, `button[data-llm-icon]::after`).
 *
 * CSS alone cannot tell whether a button also has visible text, so a button
 * like "Comfortable ▾" with an aria-label would be labelled twice. This marks
 * only buttons with no text whose single child is an icon. It reads the DOM
 * and sets one data attribute; it never clicks, focuses or fetches anything.
 */

import { useEffect } from 'react';

export const LLM_ICON_ATTR = 'data-llm-icon';

export function isIconOnlyButton(button: Element): boolean {
  if (!button.hasAttribute('aria-label') || button.getAttribute('data-llm-label') === 'off') return false;
  if ((button.textContent ?? '').trim() !== '') return false;
  return button.children.length === 1 && button.children[0].localName === 'svg';
}

function markButton(button: Element): void {
  button.toggleAttribute(LLM_ICON_ATTR, isIconOnlyButton(button));
}

export function markIconOnlyButtons(root: ParentNode = document): void {
  for (const button of root.querySelectorAll('button')) markButton(button);
}

/** While `enabled`, keeps the marks current as React adds and changes buttons. */
export function useLlmIconLabels(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof MutationObserver === 'undefined') return;
    markIconOnlyButtons();
    // A keystroke or timer tick should not rescan a whole board.
    const observer = new MutationObserver(records => {
      for (const { target, addedNodes } of records) {
        const element = target instanceof Element ? target : target.parentElement;
        const button = element?.closest('button');
        if (button) markButton(button);
        for (const node of addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches('button')) markButton(node);
          else if (node.childElementCount) markIconOnlyButtons(node);
        }
      }
    });
    // Our own attribute is not observed, so marking never re-triggers itself.
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'data-llm-label'],
    });
    return () => {
      observer.disconnect();
      for (const button of document.querySelectorAll(`[${LLM_ICON_ATTR}]`)) button.removeAttribute(LLM_ICON_ATTR);
    };
  }, [enabled]);
}
