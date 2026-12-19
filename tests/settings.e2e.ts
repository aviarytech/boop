// Ported from e2e/settings.spec.ts at 1c61e19^; see docs/e2e-migration.md.
import { expect, type TestFixtures } from 'e2e';
import { test, openSettings } from './fixtures/app';

test.describe("Settings panel", () => {
  test("1. settings panel opens when gear icon is clicked", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);
    await expect(
      screen.getByRole("heading", { name: "Settings" }),
    ).toBeVisible();
  });

  test("2. dark mode toggle is visible and interactive", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);

    const darkModeToggle = screen.getByRole("switch", { name: "Toggle dark mode" });
    await expect(darkModeToggle).toBeVisible();
    const ariaChecked = await darkModeToggle.getAttribute("aria-checked");
    expect(["true", "false"]).toContain(ariaChecked);
  });

  test("3. dark mode toggle changes aria-checked on click", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);

    const toggle = screen.getByRole("switch", { name: "Toggle dark mode" });
    const before = await toggle.getAttribute("aria-checked");

    await toggle.click();

    const after = await toggle.getAttribute("aria-checked");
    expect(after).not.toBe(before);
  });

  test("4. Feedback section is present with Send Feedback button", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);

    await expect(screen.getByRole("button", { name: /Send Feedback/ })).toBeVisible();
  });

  test("5. Send Feedback opens feedback modal", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);

    await screen.getByRole("button", { name: /Send Feedback/ }).click();

    await expect(
      screen.getByRole("heading", { name: /Send Feedback/ }),
    ).toBeVisible({ timeout: 5000 });
    await expect(screen.getByText("Category")).toBeVisible();
    await expect(screen.getByPlaceholder("Tell us anything...")).toBeVisible();
  });

  test("6. Feedback modal can be cancelled with Cancel", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);

    await screen.getByRole("button", { name: /Send Feedback/ }).click();
    await expect(
      screen.getByRole("heading", { name: /Send Feedback/ }),
    ).toBeVisible({ timeout: 5000 });

    await screen.getByRole('button', 'Cancel').tap();

    await expect(
      screen.getByRole("heading", { name: /Send Feedback/ }),
    ).not.toBeVisible({ timeout: 5000 });
  });

  test("7. Profile link in settings navigates to /profile", async ({ screen, browser, scenario }) => {
    await openSettings(scenario, screen);

    await screen.getByRole("link", { name: /Your Profile/i }).click();

    await expect(browser).toHaveURL("/profile", { timeout: 10000 });
  });

  test("8. Done button closes the settings panel", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);

    await screen.getByRole("button", { name: "Done" }).click();

    await expect(
      screen.getByRole("heading", { name: "Settings" }),
    ).not.toBeVisible({ timeout: 3000 });
  });
});

test.describe("Settings → API keys", () => {
  const keysSection = (screen: TestFixtures['screen']) => screen.getByRole("region", "API keys");

  test("9. lists existing keys by label, prefix and creation date, never the key itself", async ({ screen, scenario }) => {
    await openSettings(scenario, screen, { apiKeys: [{ label: "Home assistant", createdAt: Date.UTC(2026, 2, 4, 12) }] });

    const section = keysSection(screen);
    await expect(section.getByRole("heading", "API keys")).toBeVisible();
    const row = section.getByRole("listitem").filter({ hasText: "Home assistant" });
    await expect(row).toBeVisible();
    await expect(row.getByText(/pa_live_E2EF…/)).toBeVisible();
    await expect(row.getByText(/Created .*2026/)).toBeVisible();
    // Only the 12-character prefix is ever on screen.
    await expect(screen.getByText(scenario.issuedApiKeys()[0])).toHaveCount(0);
    // Opening Settings only reads (dev StrictMode may read twice).
    expect(scenario.apiKeyCalls.length).toBeGreaterThan(0);
    expect(scenario.apiKeyCalls.every(call => call.method === "GET")).toBe(true);
  });

  test("10. creates a key with read-only scopes by default and shows it once", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    await expect(section.getByText("No API keys yet.")).toBeVisible();

    for (const name of [/Read your lists/, /Read items/]) {
      await expect(section.getByRole("checkbox", name)).toBeChecked();
    }
    for (const name of [/Add, edit and delete items/, /Create, edit and delete lists/]) {
      await expect(section.getByRole("checkbox", name)).not.toBeChecked();
    }
    const create = section.getByRole("button", "Create key");
    await expect(create).toBeDisabled();

    await section.getByLabel("Key label").fill("  CI agent  ");
    await create.tap();

    const shown = section.getByRole("region", "Your new API key");
    await expect(shown.getByText("Key created: CI agent")).toBeVisible();
    const [raw] = scenario.issuedApiKeys();
    expect(raw).toMatch(/^pa_live_/);
    await expect(shown.getByLabel("New API key")).toHaveValue(raw);
    await expect(shown.getByText(/You won't see this key again/)).toBeVisible();

    const post = scenario.apiKeyCalls.find(call => call.method === "POST");
    expect(post?.body).toEqual({ label: "CI agent", scopes: ["lists:read", "items:read"] });
    // Key management is JWT-only: the session token, as a bearer header.
    expect(post?.authorization).toMatch(/^Bearer e2e\./);

    // The list refreshes and shows the new key by prefix.
    await expect(section.getByRole("listitem").filter({ hasText: "CI agent" }).getByText(`${raw.slice(0, 12)}…`)).toBeVisible();

    await shown.getByRole("button", /Done, I've saved it/).tap();
    await expect(section.getByRole("region", "Your new API key")).toHaveCount(0);
    await expect(screen.getByDisplayValue(raw)).toHaveCount(0);
    await expect(section.getByLabel("Key label")).toHaveValue("");
  });

  test("11. copy button copies the new key", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    await section.getByLabel("Key label").fill("Copy me");
    await section.getByRole("button", "Create key").tap();

    const shown = section.getByRole("region", "Your new API key");
    await shown.getByRole("button", "Copy").tap();
    await expect(shown.getByRole("button", "Copied!")).toBeVisible();
  });

  test("12. sends only the ticked scopes, and needs at least one", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    await section.getByLabel("Key label").fill("Read only");

    await section.getByRole("checkbox", /Read items/).uncheck();
    await section.getByRole("checkbox", /Read your lists/).uncheck();
    await expect(section.getByText("Pick at least one permission.")).toBeVisible();
    await expect(section.getByRole("button", "Create key")).toBeDisabled();

    await section.getByRole("checkbox", /Read your lists/).check();
    await section.getByRole("button", "Create key").tap();
    await expect(section.getByRole("region", "Your new API key")).toBeVisible();
    expect(scenario.apiKeyCalls.find(call => call.method === "POST")?.body).toEqual({ label: "Read only", scopes: ["lists:read"] });
  });

  test("opts into list writes independently and resets after creation", async ({ screen, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    await section.getByLabel("Key label").fill("Board setup");
    const listWrite = section.getByRole("checkbox", /Create, edit and delete lists/);
    await listWrite.check();
    await section.getByRole("button", "Create key").tap();
    await section.getByRole("button", /Done, I've saved it/).tap();
    expect(scenario.apiKeyCalls.find(call => call.method === "POST")?.body).toEqual({
      label: "Board setup", scopes: ["lists:read", "items:read", "lists:write"],
    });
    await expect(listWrite).not.toBeChecked();
    await expect(section.getByRole("listitem").getByText(/lists:write/)).toBeVisible();
  });

  test("13. revoking asks first, and Keep key leaves it alone", async ({ screen, scenario }) => {
    await openSettings(scenario, screen, { apiKeys: [{ label: "Old script" }, { label: "Laptop" }] });
    const section = keysSection(screen);

    await section.getByRole("button", "Revoke Old script").tap();
    const confirm = section.getByRole("group", "Confirm revoking Old script");
    await expect(confirm.getByText(/stops working right away/)).toBeVisible();
    await confirm.getByRole("button", "Keep key").tap();
    await expect(section.getByRole("group", "Confirm revoking Old script")).toHaveCount(0);
    expect(scenario.apiKeyCalls.some(call => call.method === "DELETE")).toBe(false);

    await section.getByRole("button", "Revoke Old script").tap();
    await section.getByRole("group", "Confirm revoking Old script").getByRole("button", "Revoke key").tap();

    await expect(section.getByRole("listitem").filter({ hasText: "Old script" })).toHaveCount(0);
    await expect(section.getByRole("listitem").filter({ hasText: "Laptop" })).toBeVisible();
    const del = scenario.apiKeyCalls.find(call => call.method === "DELETE");
    expect(del?.keyId).toBe("agentApiKeys:e2e1");
    expect(del?.authorization).toMatch(/^Bearer e2e\./);
  });

  test("14. a link opens Settings at the API keys section", async ({ screen, browser, scenario }) => {
    await scenario.open("/d?settings=api-keys");
    await expect(screen.getByRole("heading", "Settings")).toBeVisible();
    await expect(keysSection(screen).getByRole("button", "Create key")).toBeVisible();

    await screen.getByRole("button", "Done").tap();
    await expect(screen.getByRole("heading", "Settings")).not.toBeVisible({ timeout: 3000 });
    await expect(browser).toHaveURL("/d");
  });

  test("15. the API quickstart links to Settings → API keys", async ({ screen, browser, scenario }) => {
    await scenario.open("/docs/quickstart");
    await screen.getByRole("link", "Settings → API keys").tap();
    await expect(browser).toHaveURL("/d?settings=api-keys", { timeout: 10000 });
    await expect(keysSection(screen).getByRole("heading", "API keys")).toBeVisible();
  });

  test("16. closing Settings with a new key on screen asks first", async ({ screen, browser, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    await section.getByLabel("Key label").fill("Unsaved");
    await section.getByRole("button", "Create key").tap();
    const [raw] = scenario.issuedApiKeys();
    await expect(section.getByLabel("New API key")).toHaveValue(raw);
    // Focus moves to the key so it can be copied straight away.
    await expect(section.getByLabel("New API key")).toBeFocused();

    const prompt = screen.getByRole("alertdialog", /saved this key/);
    // Escape asks instead of closing; "Go back to the key" keeps everything.
    await browser.keyboard.press("Escape");
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", "Go back to the key").tap();
    await expect(prompt).toHaveCount(0);
    await expect(section.getByLabel("New API key")).toHaveValue(raw);
    await expect(section.getByLabel("New API key")).toBeFocused();

    // The footer Done asks too, and "Close anyway" closes.
    await screen.getByRole("button", /^Done$/).tap();
    await prompt.getByRole("button", "Close anyway").tap();
    await expect(screen.getByRole("heading", "Settings")).not.toBeVisible({ timeout: 3000 });
    await expect(screen.getByDisplayValue(raw)).toHaveCount(0);
  });

  test("17. once the key is saved, Settings closes without asking", async ({ screen, browser, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    await section.getByLabel("Key label").fill("Saved");
    await section.getByRole("button", "Create key").tap();
    await section.getByRole("button", /Done, I've saved it/).tap();
    await expect(section.getByLabel("Key label")).toBeFocused();

    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("heading", "Settings")).not.toBeVisible({ timeout: 3000 });
    await expect(screen.getByRole("alertdialog")).toHaveCount(0);
  });

  test("18. a key created while the list is reloading stays listed after a revoke", async ({ screen, scenario }) => {
    await openSettings(scenario, screen, { apiKeys: [{ label: "Old script" }] });
    const section = keysSection(screen);
    await expect(section.getByRole("listitem").filter({ hasText: "Old script" })).toBeVisible();

    scenario.apiKeyTiming.listDelayMs = 1500;
    await section.getByLabel("Key label").fill("race-new");
    await section.getByRole("button", "Create key").tap();
    await expect(section.getByRole("region", "Your new API key")).toBeVisible();
    // Revoke while the list reload started by the create is still in flight.
    await section.getByRole("button", "Revoke Old script").tap();
    await section.getByRole("group", "Confirm revoking Old script").getByRole("button", "Revoke key").tap();

    await expect(section.getByRole("listitem").filter({ hasText: "race-new" })).toBeVisible({ timeout: 6000 });
    await expect(section.getByRole("listitem").filter({ hasText: "Old script" })).toHaveCount(0);
  });

  test("19. Close anyway finishes what asked: Your Profile and Log out", async ({ screen, browser, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    const prompt = screen.getByRole("alertdialog", /saved this key/);

    await section.getByLabel("Key label").fill("Profile trip");
    await section.getByRole("button", "Create key").tap();
    // Settings only asks once the new key is on screen and reported unsaved; the
    // key field takes focus in the same effect, so wait for that before leaving.
    await expect(section.getByLabel("New API key")).toBeFocused();
    await screen.getByRole("link", /Your Profile/).click();
    await expect(prompt).toBeVisible();
    await expect(browser).toHaveURL("/d");
    await prompt.getByRole("button", "Close anyway").tap();
    await expect(browser).toHaveURL("/profile", { timeout: 10000 });
  });

  test("20. Close anyway after Log out signs out; the prompt keeps Tab inside", async ({ screen, browser, scenario }) => {
    await openSettings(scenario, screen);
    const section = keysSection(screen);
    const prompt = screen.getByRole("alertdialog", /saved this key/);

    await section.getByLabel("Key label").fill("Logout trip");
    await section.getByRole("button", "Create key").tap();
    // Settings only asks once the new key is on screen and reported unsaved; the
    // key field takes focus in the same effect, so wait for that before leaving.
    await expect(section.getByLabel("New API key")).toBeFocused();
    await screen.getByRole("button", /^Log out$/).tap();
    await expect(prompt).toBeVisible();
    expect(scenario.httpCalls.some(call => call.path === "/auth/logout")).toBe(false);

    // Tab cycles between the prompt's two buttons only.
    await expect(prompt.getByRole("button", "Go back to the key")).toBeFocused();
    await browser.keyboard.press("Tab");
    await expect(prompt.getByRole("button", "Close anyway")).toBeFocused();
    await browser.keyboard.press("Tab");
    await expect(prompt.getByRole("button", "Go back to the key")).toBeFocused();

    await prompt.getByRole("button", "Close anyway").tap();
    await expect(screen.getByRole("heading", "Settings")).not.toBeVisible({ timeout: 5000 });
    expect(scenario.httpCalls.some(call => call.path === "/auth/logout")).toBe(true);
  });
});
