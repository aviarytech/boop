/**
 * The boop Agent Skill (skills/boop in this repo, issue #194): what it is,
 * how to install it, and how to give it a key. Sits next to /docs/quickstart
 * and shares its styles.
 */

import { usePageTitle } from '../hooks/usePageTitle';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { trackLandingCtaClicked } from '../lib/analytics';
import { PublicHeader, publicNavButton } from '../components/PublicHeader';
import { useScrollToTopOnArrival } from '../lib/scrollToTop';
import './ApiQuickstart.css';

const API_BASE =
  (import.meta.env.VITE_CONVEX_HTTP_URL as string | undefined) ??
  'https://your-deployment.convex.site';

const REPO = 'https://github.com/aviarytech/boop';

/** Installs skills/boop from main into ~/.claude/skills/boop, and removes its temp folder even when the download fails. */
const SKILL_INSTALL_COMMAND =
  'd=$(mktemp -d) && { curl -fsSL https://codeload.github.com/aviarytech/boop/tar.gz/main | tar -xz -C "$d" --strip-components=2 boop-main/skills/boop && mkdir -p ~/.claude/skills && rm -rf ~/.claude/skills/boop && mv "$d/boop" ~/.claude/skills/; s=$?; rm -rf "$d"; [ $s = 0 ]; }';

function Code({ children }: { children: string }) {
  return (
    <pre className="qs-code">
      <code>{children}</code>
    </pre>
  );
}

export function AgentSkill() {
  usePageTitle('Agent skill');
  const { isAuthenticated } = useAuth();
  const appHref = isAuthenticated ? '/' : '/login';

  useEffect(() => {
    document.body.classList.add('scrollable-page');
    return () => document.body.classList.remove('scrollable-page');
  }, []);
  // A link from the bottom of the other docs page would otherwise land here scrolled down.
  useScrollToTopOnArrival();

  return (
    <>
    <PublicHeader>
      <Link
        to={appHref}
        className={publicNavButton}
        onClick={() => trackLandingCtaClicked('signup', 'skill_nav')}
      >
        Get boop — free
      </Link>
    </PublicHeader>
    <div className="boop-quickstart">
      <main className="qs-wrap qs-main">
        <div className="qs-label">boop agent skill</div>
        <h1>Give your agent a list to work.</h1>
        <p className="qs-lede">
          The boop skill teaches Claude Code, and any agent that reads Agent Skills, how to work a
          boop list: find the next task, claim it, do it, leave context for whoever comes next, and
          check it off. It's a few Markdown files over boop's plain HTTP API. Nothing to host.
        </p>

        <section>
          <h2>1 · Install</h2>
          <p>Copy the skill into your Claude Code skills folder:</p>
          <Code>{SKILL_INSTALL_COMMAND}</Code>
          <p className="qs-note">
            That puts <code>SKILL.md</code> and its references in <code>~/.claude/skills/boop</code>.
            For one project only, use <code>.claude/skills</code> in that project instead. Run it
            again to update: it downloads first, then replaces the folder. The source is <a href={`${REPO}/tree/main/skills/boop`}>skills/boop</a> in
            the boop repo.
          </p>
        </section>

        <section>
          <h2>2 · Give it a key</h2>
          <p>
            In the app, open <strong>Settings → API keys</strong> and create a key with a label you'll
            recognise. New keys have <code>lists:read</code> and <code>items:read</code> by default.
            Add <code>items:write</code> to work on tasks. Choose <code>lists:write</code> only if
            the agent needs to manage lists or set up boards. Copy the key when it appears and
            store it in your agent’s environment.
          </p>
          <Code>{`export BOOP_API_BASE="${API_BASE}"
export BOOP_API_KEY="pa_live_…"

# check it
curl -sS "$BOOP_API_BASE/api/v1/lists" -H "X-API-Key: $BOOP_API_KEY"`}</Code>
          <p className="qs-note">
            The agent never sees your account, only what the key's scopes allow. Revoke the key in
            Settings and it stops working at once.
          </p>
        </section>

        <section>
          <h2>3 · Ask it to work</h2>
          <Code>{`> Pick up the next task on my "Launch" list in boop.
> What's waiting on me on the team board?
> Add "Write release notes" to Launch, high priority.`}</Code>
          <p>For each task, the skill has the agent:</p>
          <table className="qs-table">
            <tbody>
              <tr><td>Find it</td><td>Unchecked, highest priority, top of the list first</td></tr>
              <tr><td>Claim it</td><td>Renames it <code>In progress · …</code>, only if nobody else claimed it first</td></tr>
              <tr><td>Report</td><td>Sets <code>url</code> to the PR, and rewrites <code>description</code> as context for the next agent</td></tr>
              <tr><td>Finish</td><td>Checks it off. Checked means done; nothing else does</td></tr>
            </tbody>
          </table>
          <p className="qs-note">
            Team boards use name prefixes for where an item stands: <code>Waiting on Brian · </code>,{' '}
            <code>In progress · </code>, <code>In review · </code> and <code>Held · </code>. Every
            add, checkmark and edit the agent makes is recorded against your account, with the key
            that made it.
          </p>
        </section>

        <section>
          <h2>Using another agent?</h2>
          <p>
            The skill is plain Markdown: point any agent with a shell at{' '}
            <a href={`${REPO}/blob/main/skills/boop/SKILL.md`}>SKILL.md</a>. Prefer to wire it up
            yourself? The <Link to="/docs/quickstart">API quickstart</Link> walks the same calls with
            curl.
          </p>
        </section>

        <div className="qs-cta">
          <h2>Give your agent a list.</h2>
          <p>Free to start.</p>
          <Link
            to={appHref}
            className="qs-btn qs-btn-lg"
            onClick={() => trackLandingCtaClicked('signup', 'skill_footer')}
          >
            Get boop — free
          </Link>
        </div>
      </main>

      <footer className="qs-foot">
        <div className="qs-wrap">
          <span>© 2026 boop</span>
          <span><Link to="/">Home</Link> · <Link to="/docs/quickstart">API quickstart</Link> · <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link></span>
        </div>
      </footer>
    </div>
    </>
  );
}
