// Run with Node. Pass the *failed* run's metadata via env, never shell interpolation.
// BOOP_API_KEY needs items:read and items:write. The workflow must serialize reports
// per repository and branch: /api/items/add has no atomic create-if-absent option.
import { pathToFileURL } from "node:url";

class ReportError extends Error {}

function required(env, key) {
  const value = env[key]?.trim();
  if (!value) throw new ReportError(`Missing ${key}`);
  return value;
}

export async function reportFailure(env, request = fetch) {
  if (required(env, "CI_CONCLUSION") !== "failure") return "skipped";

  const base = new URL(required(env, "BOOP_API_BASE"));
  if (base.protocol !== "https:" || base.username || base.password ||
      base.pathname !== "/" || base.search || base.hash) {
    throw new ReportError("BOOP_API_BASE must be an HTTPS origin");
  }
  const key = required(env, "BOOP_API_KEY");
  const listId = required(env, "BOOP_LIST_ID");
  const repo = required(env, "GITHUB_REPOSITORY");
  const runId = required(env, "CI_RUN_ID");
  const branch = required(env, "CI_BRANCH");
  const job = required(env, "CI_JOB").replace(/\s+/g, " ");
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || !/^[1-9]\d*$/.test(runId) || /\s/.test(branch)) {
    throw new ReportError("Invalid repository, run ID or branch");
  }

  const url = `https://github.com/${repo.toLowerCase()}/actions/runs/${runId}`;
  const heading = `GitHub Actions: ${repo.toLowerCase()} on ${branch}\n`;
  const description = `${heading}Failing job: ${job}\n${url}`;
  if (description.length > 2000) throw new ReportError("Failure details exceed Boop's description limit");

  async function api(path, body) {
    const response = await request(new URL(path, base), {
      method: body ? "POST" : "GET",
      headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new ReportError(`Boop ${body ? "write" : "read"} failed (HTTP ${response.status})`);
    return response.json();
  }

  const { items } = await api(`/api/v1/lists/items?listId=${encodeURIComponent(listId)}`);
  if (!Array.isArray(items)) throw new ReportError("Invalid Boop list response");
  // A replay stays suppressed even after checkoff. A different run can file
  // a new regression once the previous card is done. Leave agent edits intact.
  const duplicate = items.some(item =>
    item.url?.toLowerCase() === url ||
    (!item.checked && item.description?.startsWith(heading))
  );
  if (duplicate) return "duplicate";

  const { itemId } = await api("/api/items/add", {
    listId,
    name: `CI failed: ${job} (${branch})`.slice(0, 500),
    description,
    url,
    priority: "high",
    tags: [repo.split("/")[1].slice(0, 40)],
  });
  if (!itemId) throw new ReportError("Missing Boop item ID");
  return "created";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(`Boop CI report: ${await reportFailure(process.env)}`);
  } catch (error) {
    // Network errors, invalid URLs and response bodies may contain secrets.
    console.error(error instanceof ReportError ? error.message : "Boop CI report failed");
    process.exitCode = 1;
  }
}
