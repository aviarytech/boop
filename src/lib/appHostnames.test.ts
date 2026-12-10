/** Item 4 of the #319 follow-ups: Railway PR previews serve the app on their generated domain. */
import { describe, expect, test } from "bun:test";
import { configuredAppHostnames, railwayPreviewHostname } from "../../shared/appHostnames";

const PREVIEW = { RAILWAY_ENVIRONMENT_NAME: "boop-pr-319", RAILWAY_PUBLIC_DOMAIN: "boop-boop-pr-319.up.railway.app" };

describe("app hostnames", () => {
  test("defaults without APP_HOSTNAMES are unchanged", () => {
    expect([...configuredAppHostnames({})]).toEqual(["boop.ad", "www.boop.ad", "localhost", "127.0.0.1", "0.0.0.0"]);
  });

  test("a PR preview serves the app on its generated domain, even with production's APP_HOSTNAMES copied in", () => {
    const hosts = configuredAppHostnames({ APP_HOSTNAMES: "boop.ad,www.boop.ad", ...PREVIEW });
    expect(hosts.has("boop-boop-pr-319.up.railway.app")).toBe(true);
    expect(hosts.has("boop.ad")).toBe(true);
    expect(configuredAppHostnames(PREVIEW).has("boop-boop-pr-319.up.railway.app")).toBe(true);
  });

  test("production and non-PR environments are unchanged", () => {
    for (const name of ["production", "staging", "pr-preview", "boop-pr-", undefined]) {
      const env = { APP_HOSTNAMES: "boop.ad", RAILWAY_ENVIRONMENT_NAME: name, RAILWAY_PUBLIC_DOMAIN: "boop-production.up.railway.app" };
      expect({ name, hosts: [...configuredAppHostnames(env)] }).toEqual({ name, hosts: ["boop.ad"] });
    }
  });

  test("a PR environment never adds a custom or malformed domain", () => {
    for (const domain of ["boop.ad", "evil.example.com", "up.railway.app", "a.b.up.railway.app", "-.up.railway.app", "-boop.up.railway.app", "boop-.up.railway.app", "", undefined]) {
      expect({ domain, preview: railwayPreviewHostname({ RAILWAY_ENVIRONMENT_NAME: "boop-pr-319", RAILWAY_PUBLIC_DOMAIN: domain }) }).toEqual({ domain, preview: null });
    }
    expect(railwayPreviewHostname({ RAILWAY_ENVIRONMENT_NAME: "boop-pr-319", RAILWAY_PUBLIC_DOMAIN: "https://Boop-Boop-PR-319.up.railway.app/" })).toBe("boop-boop-pr-319.up.railway.app");
  });
});
