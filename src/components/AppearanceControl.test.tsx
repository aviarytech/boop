import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsProvider, useSettings } from "../hooks/useSettings";
import { LlmModeBanner, LlmModeSetting } from "./AppearanceControl";
import { applyAppearance, initDarkMode, setDarkMode, setLlmMode } from "../lib/storage";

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

  test("exiting a temporary mode survives reload and preserves the route", async () => {
    window.history.replaceState({ idx: 3 }, "", "/d?card=123&appearance=llm#details");
    initDarkMode();
    expect(window.location.search).toBe("?card=123");
    expect(window.location.hash).toBe("#details");
    expect(window.history.state).toEqual({ idx: 3 });
    initDarkMode();
    expect(root().classList.contains("llm")).toBe(true);
    await setLlmMode(false, true);
    expect(localStorage.getItem("boop:llmMode")).toBeNull();
    expect(sessionStorage.getItem("boop:llmModeSession")).toBeNull();
    initDarkMode();
    expect(root().classList.contains("llm")).toBe(false);
  });

  test("clearing the tab override respects a saved LLM preference", () => {
    localStorage.setItem("boop:llmMode", "true");
    window.history.replaceState(null, "", "/d?appearance=standard");
    initDarkMode();
    expect(root().classList.contains("llm")).toBe(true);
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

describe("LLM mode switch and banner", () => {
  let container: HTMLDivElement;
  let reactRoot: Root;

  async function mount() {
    container = document.createElement("div");
    document.body.appendChild(container);
    reactRoot = createRoot(container);
    await act(async () => {
      reactRoot.render(
        <SettingsProvider>
          <LlmModeBanner />
          <DarkSwitch />
          <LlmModeSetting />
        </SettingsProvider>,
      );
    });
    await flush();
  }

  // Minimal stand-in for the unchanged Settings dark switch.
  function DarkSwitch() {
    const { darkMode, toggleDarkMode } = useSettings();
    return <button role="switch" aria-checked={darkMode} aria-label="Toggle dark mode" onClick={toggleDarkMode} />;
  }

  beforeEach(() => {
    reset();
    localStorage.setItem("boop:darkMode", "false");
  });

  afterEach(() => {
    act(() => reactRoot.unmount());
    container.remove();
    reset();
  });

  const llmSwitch = () => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Toggle LLM mode"]')!;
  const darkSwitch = () => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Toggle dark mode"]')!;
  const banner = () => container.querySelector('[data-testid="llm-mode-banner"]');

  test("is an off switch with a description, and no banner, by default", async () => {
    await mount();
    expect(llmSwitch().getAttribute("aria-checked")).toBe("false");
    const describedBy = llmSwitch().getAttribute("aria-describedby")!;
    expect(container.querySelector(`#${describedBy}`)?.textContent).toContain("display only");
    expect(banner()).toBeNull();
  });

  test("on shows a labelled banner; exit restores the previous dark theme", async () => {
    await mount();
    await act(async () => darkSwitch().click());
    await flush();
    expect(root().classList.contains("dark")).toBe(true);

    await act(async () => llmSwitch().click());
    await flush();
    expect(llmSwitch().getAttribute("aria-checked")).toBe("true");
    expect(root().classList.contains("llm")).toBe(true);
    expect(root().classList.contains("dark")).toBe(false);
    expect(banner()?.getAttribute("role")).toBe("region");
    expect(banner()?.getAttribute("aria-label")).toBe("LLM mode");
    expect(banner()?.textContent).toContain("Display only");
    expect(localStorage.getItem("boop:llmMode")).toBe("true");

    const exit = [...container.querySelectorAll("button")].find(b => b.textContent === "Exit LLM mode")!;
    await act(async () => exit.click());
    await flush();
    expect(banner()).toBeNull();
    expect(root().classList.contains("llm")).toBe(false);
    expect(root().classList.contains("dark")).toBe(true);
    expect(darkSwitch().getAttribute("aria-checked")).toBe("true");
  });

  test("labels follow dynamic controls and disappear on exit", async () => {
    await mount();
    await act(async () => llmSwitch().click());
    const panel = document.createElement("div");
    panel.innerHTML = '<button aria-label="Options"><svg></svg></button>';
    const button = panel.querySelector("button")!;
    container.append(panel);
    await flush();
    expect(button.hasAttribute("data-llm-icon")).toBe(true);
    button.append("Options");
    await flush();
    expect(button.hasAttribute("data-llm-icon")).toBe(false);
    button.lastChild!.remove();
    await flush();
    expect(button.hasAttribute("data-llm-icon")).toBe(true);
    await act(async () => llmSwitch().click());
    expect(button.hasAttribute("data-llm-icon")).toBe(false);
    panel.remove();
  });

  test("dark switch still saves while LLM mode is on and applies on exit", async () => {
    await mount();
    await act(async () => llmSwitch().click());
    await act(async () => darkSwitch().click());
    await flush();
    expect(localStorage.getItem("boop:darkMode")).toBe("true");
    expect(root().classList.contains("dark")).toBe(false);
    await act(async () => llmSwitch().click());
    await flush();
    expect(root().classList.contains("dark")).toBe(true);
    expect(root().classList.contains("llm")).toBe(false);
  });

  test("a stored preference the startup script missed is applied after load", async () => {
    // As on native, where Preferences (not localStorage) is the source of truth.
    localStorage.setItem("boop:llmMode", "true");
    expect(root().classList.contains("llm")).toBe(false);
    await mount();
    expect(root().classList.contains("llm")).toBe(true);
    expect(llmSwitch().getAttribute("aria-checked")).toBe("true");
  });
});
