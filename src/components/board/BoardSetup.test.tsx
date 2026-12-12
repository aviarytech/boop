import { afterEach, expect, setSystemTime, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BoardSetup, REMOVE_GUARD_MS } from "./BoardSetup";

type Columns = { name: string; emoji: string }[];

/** A create the test answers by hand, so it can act while Create board is still running. */
function pendingCreate() {
  const calls: Columns[] = [];
  let settle: { resolve: () => void; reject: (e: unknown) => void } | null = null;
  const onCreate = (columns: Columns) => {
    calls.push(columns);
    return new Promise<void>((resolve, reject) => {
      settle = { resolve, reject };
    });
  };
  return {
    calls,
    onCreate,
    resolve: () => settle!.resolve(),
    reject: (e: unknown) => settle!.reject(e),
  };
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  setSystemTime();
});

function render(onCreate: (columns: Columns) => Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<BoardSetup canEdit onCreate={onCreate} onUseGrocery={() => {}} />));
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  const byLabel = <T extends Element>(label: string) => container.querySelector<T>(`[aria-label="${label}"]`)!;
  const button = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === text)!;
  const names = () =>
    Array.from(container.querySelectorAll<HTMLInputElement>('input[aria-label$=" name"]')).map((i) => i.value);
  return { container, byLabel, button, names };
}

/** Types into a controlled input the way a browser does, so React's onChange runs. */
function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const flush = () => act(async () => {});
// Names the focused element by its label or text: printing a DOM node on failure hangs bun.
const focused = () => {
  const el = document.activeElement;
  return el?.getAttribute("aria-label") ?? el?.textContent?.trim() ?? null;
};

test("a refusal that arrives while a column name has focus leaves focus there", async () => {
  const create = pendingCreate();
  const { byLabel, button, container } = render(create.onCreate);

  const createBoard = button("Create board");
  createBoard.focus();
  act(() => createBoard.click());
  const name = byLabel<HTMLInputElement>("Column 2 name");
  name.focus();

  create.reject(new Error("Uncaught Error: Board can't hold that"));
  await flush();

  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Board can't hold that");
  expect(focused()).toBe("Column 2 name");
});

test("a refusal with nothing else focused still puts focus on Create board", async () => {
  const create = pendingCreate();
  const { button } = render(create.onCreate);

  const createBoard = button("Create board");
  createBoard.focus();
  act(() => createBoard.click());
  createBoard.blur();

  create.reject(new Error("nope"));
  await flush();

  expect(focused()).toBe("Create board");
});

test("while Create board runs the columns are locked, so the board is made from what is on screen", async () => {
  const create = pendingCreate();
  const { byLabel, button, names } = render(create.onCreate);
  const before = names();

  act(() => button("Create board").click());
  expect(create.calls).toHaveLength(1);

  const name = byLabel<HTMLInputElement>("Column 1 name");
  const emoji = byLabel<HTMLInputElement>("Column 1 emoji");
  expect(name.readOnly).toBe(true);
  expect(emoji.readOnly).toBe(true);
  expect(byLabel<HTMLButtonElement>("Remove Waiting on me").disabled).toBe(true);
  expect(button("Column").disabled).toBe(true);

  // Even an edit that reaches React (a change event in the same tick) is refused.
  typeInto(name, "Edited mid-create");
  act(() => byLabel<HTMLButtonElement>("Remove In review").click());
  act(() => button("Column").click());
  expect(names()).toEqual(before);

  create.resolve();
  await flush();
  expect(create.calls[0].map((c) => c.name)).toEqual(before);
});

test("after a refusal the columns unlock and can be edited again", async () => {
  const create = pendingCreate();
  const { byLabel, button, names } = render(create.onCreate);

  act(() => button("Create board").click());
  create.reject(new Error("nope"));
  await flush();

  const name = byLabel<HTMLInputElement>("Column 1 name");
  expect(name.readOnly).toBe(false);
  typeInto(name, "Mine");
  expect(names()[0]).toBe("Mine");
});

test("a fast double-click on one Remove removes one column, not two", () => {
  setSystemTime(new Date("2026-12-12T12:00:00Z"));
  const { byLabel, names } = render(async () => {});

  // First click removes "Waiting on me"; "In review"'s Remove slides under the pointer.
  act(() => byLabel<HTMLButtonElement>("Remove Waiting on me").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  act(() => byLabel<HTMLButtonElement>("Remove In review").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })));
  expect(names()).toEqual(["In review", "In progress", "Planned", "Held"]);

  // A second single click inside the guard window is ignored too (OS double-click reported as two singles).
  setSystemTime(new Date(Date.now() + REMOVE_GUARD_MS - 1));
  act(() => byLabel<HTMLButtonElement>("Remove In review").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  expect(names()).toEqual(["In review", "In progress", "Planned", "Held"]);
});

test("removing two columns one after the other still works", () => {
  setSystemTime(new Date("2026-12-12T12:00:00Z"));
  const { byLabel, names } = render(async () => {});

  act(() => byLabel<HTMLButtonElement>("Remove Waiting on me").click());
  setSystemTime(new Date(Date.now() + REMOVE_GUARD_MS));
  act(() => byLabel<HTMLButtonElement>("Remove In review").click());
  expect(names()).toEqual(["In progress", "Planned", "Held"]);
});
