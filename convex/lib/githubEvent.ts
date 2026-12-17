import { v, type Infer } from "convex/values";

// Allowed aviarytech repositories and the board tag each one files under.
// Tags match case-insensitively, so an existing "boop" tag is reused for "Boop".
export const repoTags: Readonly<Record<string, string>> = {
  "1keep": "1Keep", "originals.build": "Originals", "originals-print": "Print", "boop": "Boop",
  "didwebvh": "didwebvh", "cipps": "CIPPS", "hub": "Hub", "aviary.tech": "aviary.tech",
  "i.am": "i.am", "originals-spec": "Originals",
};
const repositories = new Set(Object.keys(repoTags));

// Only this projection of a verified payload crosses into the mutation.
export const githubEvent = v.object({
  repo: v.string(),
  number: v.number(),
  url: v.string(),
  create: v.optional(v.object({ name: v.string(), column: v.string() })),
  column: v.optional(v.string()),
  approve: v.optional(v.boolean()),
  checked: v.optional(v.boolean()),
  comment: v.optional(v.string()),
});
export type GitHubEvent = Infer<typeof githubEvent>;

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function excerpt(body: unknown) {
  return typeof body === "string" && body ? "\n" + Array.from(body).slice(0, 600).join("") : "";
}

export function mapGitHubEvent(event: string, payload: unknown): GitHubEvent | null {
  const data = fields(payload);
  const fullName = fields(data.repository).full_name;
  const actor = fields(data.sender).login;
  if (typeof fullName !== "string" || typeof actor !== "string" || !actor || actor.length > 100) return null;
  const [owner, repo, ...extra] = fullName.toLowerCase().split("/");
  if (owner !== "aviarytech" || !repositories.has(repo) || extra.length) return null;

  const issue = event === "issues" || event === "issue_comment";
  const subject = fields(issue ? data.issue : data.pull_request);
  const number = subject.number;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
  // GitHub delivers PR conversation comments as issue_comment.
  const pr = !issue || (event === "issue_comment" && !!subject.pull_request);
  const url = `https://github.com/${owner}/${repo}/${pr ? "pull" : "issues"}/${number}`;
  const html = pr && issue ? fields(subject.pull_request).html_url ?? subject.html_url : subject.html_url;
  if (typeof html !== "string" || html.toLowerCase() !== url) return null;
  const target = { repo, number, url };
  const message = (verb: string) => `${actor} ${verb} #${number} on GitHub`;
  function comment(source: Record<string, unknown>) {
    const link = source.html_url;
    if (typeof link !== "string" || !link.toLowerCase().startsWith(url + "#")) return null;
    return { ...target, comment: message("commented on") + excerpt(source.body) + "\n" + link };
  }

  const { action } = data;
  switch (event) {
    case "pull_request":
    case "issues": {
      if (action === "opened") {
        const { title, body } = subject;
        if (typeof title !== "string" || !title.trim()) return null;
        if (pr && typeof body === "string" &&
          /Generated with \[Claude Code\]|Co-Authored-By: Claude/i.test(body)) return null;
        const name = `#${number} ${title.trim()}`.slice(0, 500);
        return { ...target, create: { name, column: pr ? "in-review" : "planning" } };
      }
      if (action === "reopened") {
        return { ...target, checked: false, comment: message("reopened"), ...(pr ? { column: "in-review" } : {}) };
      }
      if (action !== "closed") return null;
      if (!pr) return { ...target, checked: true, comment: message("closed") };
      if (subject.merged === true) return { ...target, checked: true, comment: message("merged") };
      if (subject.merged === false) return { ...target, column: "held", comment: message("closed without merging") };
      return null;
    }
    case "pull_request_review": {
      if (action !== "submitted") return null;
      const review = fields(data.review);
      switch (typeof review.state === "string" && review.state.toLowerCase()) {
        case "approved": return { ...target, approve: true, comment: message("approved") };
        case "changes_requested": return { ...target, column: "in-progress",
          comment: message("requested changes on") + excerpt(review.body) };
        case "commented": return review.body ? comment(review) : null;
        default: return null;
      }
    }
    case "issue_comment":
    case "pull_request_review_comment":
      return action === "created" ? comment(fields(data.comment)) : null;
    default: return null;
  }
}
