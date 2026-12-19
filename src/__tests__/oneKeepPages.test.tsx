/**
 * With the 1Keep switch off (VITE_ONEKEEP_SIGNIN unset, as in this test run),
 * the app return page doesn't exist: it goes to /login, like /auth/1keep/done.
 */
import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ONEKEEP_SIGNIN_ENABLED } from "../lib/featureFlags";
import { OneKeepOpenInApp } from "../pages/OneKeepDone";

test("/auth/1keep/app redirects to /login while the switch is off", () => {
  expect(ONEKEEP_SIGNIN_ENABLED).toBe(false);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={["/auth/1keep/app"]}>
        <Routes>
          <Route path="/auth/1keep/app" element={<OneKeepOpenInApp />} />
          <Route path="/login" element={<p>login page</p>} />
        </Routes>
      </MemoryRouter>,
    );
  });
  expect(container.textContent).toBe("login page");
  expect(container.textContent).not.toContain("Finish in the boop app");
  act(() => root.unmount());
  container.remove();
});
