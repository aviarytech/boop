import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsProvider } from "../hooks/useSettings";
import { AppearanceControl, LlmModeBanner } from "./AppearanceControl";
import { applyAppearance, initDarkMode, setDarkMode } from "../lib/storage";

const root = () => document.documentElement;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

function reset() {
  localStorage.clear();
  sessionStorage.clear();
  root().className = "";
  delete root().dataset.boopAppearance;
  window.history.replaceState(null, "", "/");
}

describe("appearance storage", () => {
  beforeEach(reset);

  test("LLM mode wins over dark and keeps dark utilities off", () => {
    applyAppearance(true, true);
    expect(root().classList.contains("llm")).toBe(true);
    expect(root().classList.contains("dark")).toBe(false);
    expect(root().dataset.boopAppearance).toBe("llm");
    applyAppearance(true, false);
    expect(root().classList.contains("llm")).toBe(false);
    expect(root().classList.contains("dark")).toBe(true);
    expect(root().dataset.boopAppearance).toBe("dark");
  });

  test("a saved LLM preference applies before first render", () => {
    localStorage.setItem("boop:darkMode", "true");
    localStorage.setItem("boop:llmMode", "true");
    initDarkMode();
    expect(root().classList.contains("llm")).toBe(true);
    expect(root().classList.contains("dark")).toBe(false);
  });

  test("?appearance=llm is tab-only and does not touch saved settings", () => {
    window.history.replaceState(null, "", "/d?appearance=llm");
    initDarkMode();
    expect(root().classList.contains("llm")).toBe(true);
    expect(localStorage.getItem("boop:llmMode")).toBeNull();
    expect(sessionStorage.getItem("boop:llmModeSession")).toBe("true");

    window.history.replaceState(null, "", "/d?appearance=standard");
    initDarkMode();
    expect(root().classList.contains("llm")).toBe(false);
  });

  test("unknown appearance values are ignored", () => {
    window.history.replaceState(null, "", "/d?appearance=<script>");
    initDarkMode();
    expect(root().classList.contains("llm")).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  test("changing dark mode while in LLM mode keeps the LLM palette", async () => {
    applyAppearance(false, true);
    await setDarkMode(true);
    expect(root().classList.contains("dark")).toBe(false);
    expect(root().classList.contains("llm")).toBe(true);
    expect(localStorage.getItem("boop:darkMode")).toBe("true");
  });
});

describe("AppearanceControl", () => {
  let container: HTMLDivElement;
  let reactRoot: Root;

  beforeEach(async () => {
    reset();
    localStorage.setItem("boop:darkMode", "false");
    container = document.createElement("div");
    document.body.appendChild(container);
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot.render(
        <SettingsProvider>
          <LlmModeBanner />
          <AppearanceControl />
        </SettingsProvider>,
      );
    });
    await flush();
  });

  afterEach(() => {
    act(() => reactRoot.unmount());
    container.remove();
  });

  const radio = (value: string) =>
    container.querySelector<HTMLButtonElement>(`[role="radio"][data-appearance="${value}"]`)!;
  const banner = () => container.querySelector('[data-testid="llm-mode-banner"]');

  test("offers three labelled options with exactly one checked", () => {
    const radios = [...container.querySelectorAll('[role="radio"]')];
    expect(radios.map(r => r.textContent?.replace(" (selected)", ""))).toEqual(["Light", "Dark", "LLM"]);
    expect(radios.filter(r => r.getAttribute("aria-checked") === "true").length).toBe(1);
    expect(radio("light").getAttribute("aria-checked")).toBe("true");
    expect(banner()).toBeNull();
  });

  test("LLM on shows the banner; exit restores the previous theme", async () => {
    await act(async () => radio("dark").click());
    await flush();
    expect(root().classList.contains("dark")).toBe(true);

    await act(async () => radio("llm").click());
    await flush();
    expect(radio("llm").getAttribute("aria-checked")).toBe("true");
    expect(root().classList.contains("llm")).toBe(true);
    expect(root().classList.contains("dark")).toBe(false);
    expect(banner()?.textContent).toContain("Display only");
    expect(localStorage.getItem("boop:llmMode")).toBe("true");

    const exit = [...container.querySelectorAll("button")].find(b => b.textContent === "Exit LLM mode")!;
    await act(async () => exit.click());
    await flush();
    expect(banner()).toBeNull();
    expect(root().classList.contains("llm")).toBe(false);
    expect(root().classList.contains("dark")).toBe(true);
    expect(radio("dark").getAttribute("aria-checked")).toBe("true");
  });

  test("choosing Light from LLM leaves both LLM and dark off", async () => {
    await act(async () => radio("dark").click());
    await act(async () => radio("llm").click());
    await act(async () => radio("light").click());
    await flush();
    expect(root().classList.contains("llm")).toBe(false);
    expect(root().classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("boop:llmMode")).toBe("false");
    expect(localStorage.getItem("boop:darkMode")).toBe("false");
  });
});
