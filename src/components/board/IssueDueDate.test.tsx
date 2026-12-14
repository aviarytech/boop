import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { localDateValue, localMidnight } from "../../lib/localDate";
import { IssueDueDate } from "./IssueDueDate";

afterEach(cleanup);

function setup() {
  const writes: unknown[] = [];
  const view = render(<IssueDueDate className="" disabled={false} timestamp={localMidnight("2026-01-18")}
    onChange={fields => writes.push(fields)} />);
  const input = view.getByLabelText("Due date") as HTMLInputElement;
  input.focus();
  return { input, writes, view, type: (value: string) => fireEvent.change(input, { target: { value } }) };
}

test("typing year and month only writes the completed date on Enter", () => {
  const { input, writes, type, view } = setup();
  for (const value of ["0002-01-18", "0020-01-18", "0202-01-18", "2027-01-18", "2027-12-18"]) type(value);
  expect(writes).toHaveLength(0);
  fireEvent.keyDown(input, { key: "Enter" });
  view.unmount();
  expect(writes).toEqual([{ dueDate: new Date(2027, 11, 18).getTime() }]);
});

test("partial years revert without sending a date or clearing the existing one", () => {
  const { input, writes, type } = setup();
  type("0002-01-18");
  fireEvent.blur(input);
  expect(writes).toHaveLength(0);
  expect(input.value).toBe("2026-01-18");
  expect(localDateValue(localMidnight("0002-01-18"))).toBe("0002-01-18");
});

test("clearing a due date on blur is distinct from abandoning a partial year", () => {
  const { input, writes, type } = setup();
  type("");
  fireEvent.blur(input);
  expect(writes).toEqual([{ clearDueDate: true }]);
});

test("Back commits a valid local day before unmount", () => {
  const { writes, type, view } = setup();
  type("2026-12-20");
  view.unmount();
  expect(writes).toEqual([{ dueDate: new Date(2026, 11, 20).getTime() }]);
});
