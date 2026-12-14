import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { IssueText } from "./IssueText";

afterEach(cleanup);

const title = { value: "Original", label: "Title", required: true, readOnly: false, maxLength: 500 };

test("Back commits the dirty field once against the version the author started editing", () => {
  const saves: string[] = [];
  const view = render(<IssueText {...title} onSave={async text => saves.push(text)} />);
  const field = view.getByLabelText("Title");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "  My edit  " } });
  view.rerender(<IssueText {...title} value="Remote change" onSave={async () => saves.push("wrong revision")} />);
  expect((field as HTMLTextAreaElement).value).toBe("  My edit  ");
  view.unmount();
  expect(saves).toEqual(["My edit"]);
});

test("blank titles revert, and a blur followed by close saves only once", async () => {
  const saves: string[] = [];
  const view = render(<IssueText {...title} onSave={async text => saves.push(text)} />);
  const field = view.getByLabelText("Title") as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "  " } });
  fireEvent.blur(field);
  expect(field.value).toBe(title.value);
  fireEvent.change(field, { target: { value: "A\nnew title" } });
  await act(async () => { fireEvent.blur(field); });
  view.unmount();
  expect(saves).toEqual(["A new title"]);
});

test("a failed save keeps the draft for an explicit retry", async () => {
  const saves: string[] = [];
  const view = render(<IssueText {...title} onSave={async text => {
    saves.push(text);
    if (saves.length === 1) throw new Error("Unavailable");
  }} />);
  const field = view.getByLabelText("Title") as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "Keep this" } });
  await act(async () => { fireEvent.blur(field); });
  expect(field.value).toBe("Keep this");
  await act(async () => { fireEvent.click(view.getByRole("button")); });
  expect(saves).toEqual(["Keep this", "Keep this"]);
});
