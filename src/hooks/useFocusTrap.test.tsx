import { test, expect, afterEach } from "bun:test";
import { render, cleanup } from "@testing-library/react";
import { useFocusTrap } from "./useFocusTrap";

afterEach(cleanup);

function Dialog({ autoFocusSecond = false }: { autoFocusSecond?: boolean }) {
  const ref = useFocusTrap<HTMLDivElement>({ onEscape: () => {} });
  return (
    <div ref={ref} role="dialog">
      <button>First</button>
      <button autoFocus={autoFocusSecond}>Second</button>
    </div>
  );
}

const afterInitialFocusTimer = () => new Promise(resolve => setTimeout(resolve, 10));

test("moves focus into the dialog when it is outside", async () => {
  const outside = document.createElement("button");
  document.body.appendChild(outside);
  outside.focus();
  const { getByText } = render(<Dialog />);
  await afterInitialFocusTimer();
  expect(document.activeElement).toBe(getByText("First"));
  outside.remove();
});

test("a late initial-focus timer leaves focus where it already is inside the dialog", async () => {
  // React's autoFocus focuses Second on mount but renders no [autofocus]
  // attribute; then the person tabs on before the timer runs.
  const { getByText } = render(<Dialog autoFocusSecond />);
  expect(document.activeElement).toBe(getByText("Second"));
  await afterInitialFocusTimer();
  expect(document.activeElement).toBe(getByText("Second"));
});
