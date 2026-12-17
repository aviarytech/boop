import { afterEach, beforeEach, expect, test } from "bun:test";
import { LLM_ICON_ATTR, isIconOnlyButton, markIconOnlyButtons } from "./llmIconLabels";

// Own container, so other test files sharing this DOM are untouched.
let box: HTMLDivElement;
beforeEach(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  box.innerHTML = `
    <button id="icon" aria-label="Settings"><svg></svg></button>
    <button id="text" aria-label="Density: Comfortable. Switch to compact"><svg></svg>Comfortable</button>
    <button id="nolabel"><svg></svg></button>
    <button id="off" aria-label="Drag to reorder" data-llm-label="off"><svg></svg></button>
    <button id="div" aria-label="Check Milk"><div></div></button>
    <button id="two" aria-label="Close"><svg></svg><svg></svg></button>`;
});
afterEach(() => box.remove());

const el = (id: string) => box.querySelector<HTMLElement>(`#${id}`)!;

test("only aria-labelled buttons with no text and a single icon count as icon-only", () => {
  expect(isIconOnlyButton(el("icon"))).toBe(true);
  for (const id of ["text", "nolabel", "off", "div", "two"]) expect(isIconOnlyButton(el(id))).toBe(false);
});

test("marking adds and later removes the attribute as buttons change", () => {
  markIconOnlyButtons(box);
  expect([...box.querySelectorAll(`[${LLM_ICON_ATTR}]`)].map(b => b.id)).toEqual(["icon"]);
  el("icon").append("Settings");
  markIconOnlyButtons(box);
  expect(el("icon").hasAttribute(LLM_ICON_ATTR)).toBe(false);
});
