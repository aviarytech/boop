// Ported from e2e/items.spec.ts at 1c61e19^; see docs/e2e-migration.md.
import { expect } from 'e2e';
import { test, openList } from './fixtures/app';

test.describe("Item management", () => {
  test("shows empty state when no items exist", async ({ screen, scenario }) => {
    await openList(scenario, screen);

    await expect(screen.getByText("This list is empty")).toBeVisible();
    await expect(
      screen.getByText("Add your first item below to get started."),
    ).toBeVisible();
  });

  test("adds a new item", async ({ screen, scenario }) => {
    await openList(scenario, screen);

    await screen.getByPlaceholder("Add item...").fill("Milk");
    await screen.getByRole("button", { name: "Add", exact: true }).click();

    await expect(screen.getByText("Milk")).toBeVisible({ timeout: 5000 });
  });

  test("checks and unchecks an item", async ({ screen, scenario }) => {
    await openList(scenario, screen, { items: [{ name: "Bread", checked: false }] });

    await expect(screen.getByText("Bread")).toBeVisible({ timeout: 5000 });

    await screen.getByRole("button", { name: "Check Bread" }).click();

    await screen.getByRole("button", { name: /^Done/ }).click({ timeout: 5000 });

    await expect(
      screen.getByRole("button", { name: "Uncheck Bread" }),
    ).toBeVisible({ timeout: 5000 });

    await screen.getByRole("button", { name: "Uncheck Bread" }).click();

    await expect(
      screen.getByRole("button", { name: "Check Bread" }),
    ).toBeVisible({ timeout: 5000 });
  });

  test("LLM mode reveals Done in place and restores the normal list on exit", async ({ screen, scenario }) => {
    await openList(scenario, screen, { items: [
      { name: "Bread", checked: false },
      { name: "Milk", checked: true },
    ] });
    const milk = screen.getByRole("button", { name: "Uncheck Milk" });
    const done = screen.getByRole("button", { name: /^Done/ });
    await expect(done).toBeVisible();
    await expect(milk).not.toBeVisible();

    await screen.getByRole("button", { name: "Settings", exact: true }).click();
    await screen.getByRole("switch", { name: "Toggle LLM mode" }).click();
    await screen.getByRole("button", { name: "Done", exact: true }).click();
    await expect(milk).toBeVisible();
    await done.click();
    await expect(milk).not.toBeVisible();
    await done.click();
    await expect(milk).toBeVisible();
    await screen.getByRole("button", { name: "Exit LLM mode" }).click();
    await expect(milk).not.toBeVisible();
    await expect(screen.getByRole("button", { name: "Check Bread" })).toBeVisible();
  });

  test("removes an item", async ({ screen, scenario }) => {
    await openList(scenario, screen, { items: [{ name: "Eggs", checked: false }] });

    await expect(screen.getByText("Eggs")).toBeVisible({ timeout: 5000 });

    await screen.getByRole("button", { name: "Remove Eggs" }).click();

    await expect(screen.getByText("Eggs")).not.toBeVisible({ timeout: 5000 });
  });

  test("can navigate back to home", async ({ screen, scenario }) => {
    await openList(scenario, screen);

    await screen.getByRole("link", { name: "Back to lists" }).click();

    await expect(
      screen.getByRole("heading", { name: /Your lists|Welcome in/i }),
    ).toBeVisible({ timeout: 10000 });
  });
});

test("priority sorting is reversible without writing the shared order", async ({ screen, scenario, browser }) => {
  await openList(scenario, screen, { items: [
    { name: "First", order: 0 },
    { name: "Urgent", order: 1, priority: "high" },
    { name: "Finished", order: 2, priority: "high", checked: true },
  ] });
  const toggle = screen.getByRole("button", "Sort by priority");
  const first = browser.locator("[data-item-id]").first();
  const handles = screen.getByRole("button", "Drag to reorder");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(first).toHaveAttribute("data-item-id", "items:mockitem0");
  await expect(handles).toHaveCount(2);

  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(first).toHaveAttribute("data-item-id", "items:mockitem1");
  await expect(handles).toHaveCount(0);
  await expect(browser.locator('[data-item-id] [draggable="true"]')).toHaveCount(0);
  await screen.getByRole("button", /^Done/).click();
  await expect(screen.getByRole("button", "Uncheck Finished")).toBeVisible();
  await expect(handles).toHaveCount(0);

  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(first).toHaveAttribute("data-item-id", "items:mockitem0");
  await expect(handles).toHaveCount(3);
  const state = await scenario.state();
  expect(state.items.map(item => item.order)).toEqual([0, 1, 2]);
  expect(state.calls.filter(call => /reorder|updateItemViewMode|replay/i.test(call.path))).toEqual([]);
});

test("a viewer can sort the flat list without gaining editing controls", async ({ screen, scenario, browser }) => {
  await openList(scenario, screen, { listRole: "viewer", items: [
    { name: "Later", priority: "low" }, { name: "Sooner", priority: "medium" },
  ] });
  const toggle = screen.getByRole("button", "Sort by priority");
  await toggle.click();
  await expect(browser.locator("[data-item-id]").first()).toHaveAttribute("data-item-id", "items:mockitem1");
  await expect(screen.getByRole("button", "Drag to reorder")).toHaveCount(0);
  await expect(screen.getByRole("button", "Check Sooner")).toHaveCount(0);
  await screen.getByRole("button", "Categorized view").click();
  await expect(toggle).toHaveCount(0);
  await screen.getByRole("button", "Calendar view").click();
  await expect(toggle).toHaveCount(0);
  await screen.getByRole("button", "Alphabetical view").click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
});

test("list shortcuts follow live priority changes and skip collapsed Done rows", async ({ screen, scenario, browser }) => {
  await openList(scenario, screen, { items: [
    { name: "Later", priority: "low" },
    { name: "Soon", priority: "medium" },
    { name: "New" },
  ] });
  await screen.getByRole("button", "Sort by priority").click();
  const first = browser.locator("[data-item-id]").first();
  await expect(first).toHaveAttribute("data-item-id", "items:mockitem1");
  await scenario.collaboratorEdit("items:mockitem2", { priority: "high" });
  await expect(first).toHaveAttribute("data-item-id", "items:mockitem2");

  await browser.keyboard.press("j");
  await browser.keyboard.press("x");
  await expect(screen.getByRole("button", "Check New")).toHaveCount(0);
  await expect(first).toHaveAttribute("data-item-id", "items:mockitem1");
  await browser.keyboard.press("j");
  await browser.keyboard.press("j");
  await browser.keyboard.press("x");
  await expect(screen.getByRole("button", "Check Later")).toHaveCount(0);
  await expect(screen.getByRole("button", "Check Soon")).toBeVisible();
});

for (const key of ["x", "d"]) {
  test(`shortcut ${key} follows the focused item when its priority changes`, async ({ screen, scenario, browser }) => {
    await openList(scenario, screen, { items: [
      { name: "Alpha", priority: "medium" },
      { name: "Bravo", priority: "medium" },
      { name: "Charlie", priority: "low" },
    ] });
    await screen.getByRole("button", "Sort by priority").click();
    await browser.keyboard.press("k"); // Start on Charlie at the bottom.
    await scenario.collaboratorEdit("items:mockitem2", { priority: "high" });
    await expect(browser.locator("[data-item-id]").first()).toHaveAttribute("data-item-id", "items:mockitem2");
    await browser.keyboard.press(key);
    await expect(screen.getByRole("button", "Check Charlie")).toHaveCount(0);
    await expect(screen.getByRole("button", "Check Bravo")).toBeVisible();
    if (key === "x") {
      await screen.getByRole("button", /^Done/).click();
      await expect(screen.getByRole("button", "Uncheck Charlie")).toBeVisible();
    } else {
      await expect(browser.locator('[data-item-id="items:mockitem2"]')).toHaveCount(0);
    }
  });
}
