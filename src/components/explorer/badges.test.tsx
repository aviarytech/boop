import { test, expect } from "bun:test";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { KindBadge } from "./KindBadge";
import { LayerBadge } from "./LayerBadge";
import { RowVerificationBadge } from "./RowVerificationBadge";

function renderInto(node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<>{node}</>));
  return {
    container,
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

test("KindBadge renders 'list' label", () => {
  const { container, cleanup } = renderInto(<KindBadge kind="list" />);
  expect(container.textContent).toContain("list");
  cleanup();
});

test("KindBadge renders 'page' label for sites", () => {
  const { container, cleanup } = renderInto(<KindBadge kind="site" />);
  expect(container.textContent).toContain("page");
  cleanup();
});

test("LayerBadge renders did:vh / did:webvh / did:btco", () => {
  for (const layer of ["did:vh", "did:webvh", "did:btco"] as const) {
    const { container, cleanup } = renderInto(<LayerBadge layer={layer} />);
    expect(container.textContent).toContain(layer);
    cleanup();
  }
});

test("RowVerificationBadge renders nothing for 'none'", () => {
  const { container, cleanup } = renderInto(<RowVerificationBadge verification="none" />);
  expect(container.textContent).toBe("");
  cleanup();
});

test("RowVerificationBadge renders for 'verified', 'anchored', 'pending'", () => {
  for (const v of ["verified", "anchored", "pending"] as const) {
    const { container, cleanup } = renderInto(<RowVerificationBadge verification={v} />);
    expect(container.textContent?.length).toBeGreaterThan(0);
    cleanup();
  }
});

// #319/#321 follow-up: a list whose anchor fails the record check shows "Unverified", with no Bitcoin or anchor wording.
test("RowVerificationBadge renders 'Unverified' for an anchor the record check rejects", () => {
  const { container, cleanup } = renderInto(<RowVerificationBadge verification="unverified" />);
  expect(container.textContent).toBe("Unverified");
  expect(container.textContent).not.toMatch(/Bitcoin|Anchored/);
  cleanup();
});

// Loupe on #323, finding 3: the Unverified badge says why and where to look.
test("RowVerificationBadge 'Unverified' has a title pointing to Provenance", () => {
  const { container, cleanup } = renderInto(<RowVerificationBadge verification="unverified" />);
  const title = container.querySelector("[title]")?.getAttribute("title") ?? "";
  expect(title).toMatch(/Provenance/);
  expect(title).not.toMatch(/Bitcoin|Anchored/);
  cleanup();
});
