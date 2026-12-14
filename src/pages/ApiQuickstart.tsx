/**
 * Mission Control API quickstart — "an agent completing a task in 5 minutes
 * with curl" (docs/business-plan.md §7 Phase 0).
 *
 * Every endpoint shown here exists today in convex/http.ts; keep the examples
 * in sync with those handlers.
 */

import { usePageTitle } from '../hooks/usePageTitle';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { trackQuickstartViewed, trackLandingCtaClicked } from '../lib/analytics';
import { PublicHeader, publicNavButton } from '../components/PublicHeader';
import { useScrollToTopOnArrival } from '../lib/scrollToTop';
import { settingsSectionHref } from '../lib/settingsSections';
import './ApiQuickstart.css';

const API_BASE =
  (import.meta.env.VITE_CONVEX_HTTP_URL as string | undefined) ??
  'https://your-deployment.convex.site';

function Code({ children }: { children: string }) {
  return (
    <pre className="qs-code">
      <code>{children}</code>
    </pre>
  );
}

export function ApiQuickstart() {
  usePageTitle('API quickstart');
  const { isAuthenticated } = useAuth();
  const appHref = isAuthenticated ? '/' : '/login';

  useEffect(() => {
    document.body.classList.add('scrollable-page');
    trackQuickstartViewed();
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
        onClick={() => trackLandingCtaClicked('signup', 'quickstart_nav')}
      >
        Get boop — free
      </Link>
    </PublicHeader>
    <div className="boop-quickstart">
      <main className="qs-wrap qs-main">
        <div className="qs-label">boop mission control</div>
        <h1>An agent completing a task in 5 minutes, with curl.</h1>
        <p className="qs-lede">
          boop's API is plain HTTP + JSON. Your agent authenticates once, then works the same lists
          you see in the app — every change shows up in realtime, attributed to whoever made it.
        </p>

        <section>
          <h2>0 · Grab a list</h2>
          <p>
            <Link to={appHref}>Sign up</Link> (free), create a list, and open it. The list ID is the
            last segment of the URL:
          </p>
          <Code>{`https://boop.ad/list/js77strp35s0br8deqf30bvrxh80pm4t
                   └────────────── listId ──────────────┘`}</Code>
        </section>

        <section id="api-keys">
          <h2>1 · Get an API key</h2>
          <p>
            In the app, open{' '}
            <Link to={settingsSectionHref('api-keys')}>Settings → API keys</Link>, give the key a label, and pick its
            scopes (all three for this walkthrough). The key is shown once: copy it into wherever
            your agent keeps secrets.
          </p>
          <Code>{`export BOOP_API_KEY="pa_live_…"

# check it works
curl -sS ${API_BASE}/api/v1/lists -H "X-API-Key: $BOOP_API_KEY"
# → {"lists": [{"_id": "…", "name": "…", …}]}`}</Code>
          <p className="qs-note">
            boop keeps only a hash of the key, so it can't show it again. Revoke it from the same
            screen at any time. Scripts that sign in as a person can use a session token instead;
            see <code>API.md</code>.
          </p>
        </section>

        <section>
          <h2>2 · Add an item</h2>
          <Code>{`curl -X POST ${API_BASE}/api/items/add \\
  -H "X-API-Key: $BOOP_API_KEY" \\
  -H 'Content-Type: application/json' \\
  -d '{"listId": "<listId>", "name": "Draft release notes"}'
# → {"itemId": "…"}`}</Code>
          <p className="qs-note">
            Keep the app open next to your terminal — the item appears in the list the moment the
            request lands. That's the realtime sync your agent gets for free.
          </p>
        </section>

        <section>
          <h2>3 · Check it off</h2>
          <Code>{`curl -X POST ${API_BASE}/api/items/check \\
  -H "X-API-Key: $BOOP_API_KEY" \\
  -H 'Content-Type: application/json' \\
  -d '{"itemId": "<itemId>"}'
# → {"success": true}`}</Code>
          <p className="qs-note">
            The checkmark is recorded against your account, with the key that made it — anyone on
            the list can see who did it, and when.
          </p>
        </section>

        <section>
          <h2>4 · See what happened</h2>
          <p>Pull the item's action records: who added it, who checked it off, and when:</p>
          <Code>{`curl -sS "${API_BASE}/api/v1/action-records?itemId=<itemId>" \\
  -H "X-API-Key: $BOOP_API_KEY"
# → {"records": [{"payload": "…", "status": "unsigned", …}, …]}`}</Code>
        </section>

        <section>
          <h2>Endpoint reference</h2>
          <table className="qs-table">
            <thead>
              <tr><th>Endpoint</th><th>Body</th><th>Does</th></tr>
            </thead>
            <tbody>
              <tr><td><code>POST /api/items/add</code></td><td><code>{'{listId, name, column?, needsBrianTo?, tags?}'}</code></td><td>Add an item</td></tr>
              <tr><td><code>POST /api/items/update</code></td><td><code>{'{itemId, name?, description?, priority?, url?, dueDate?, column?, needsBrianTo?, tags?, expectedName?, expectedColumn?}'}</code></td><td>Edit an item</td></tr>
              <tr><td><code>POST /api/items/check</code></td><td><code>{'{itemId}'}</code></td><td>Complete an item</td></tr>
              <tr><td><code>POST /api/items/uncheck</code></td><td><code>{'{itemId}'}</code></td><td>Reopen an item</td></tr>
              <tr><td><code>POST /api/items/remove</code></td><td><code>{'{itemId}'}</code></td><td>Delete an item</td></tr>
              <tr><td><code>POST /api/lists/board/setup</code></td><td><code>{'{listId, columns: [{name, emoji?}]}'}</code></td><td>Set a list up as a board</td></tr>
              <tr><td><code>POST /api/lists/delete</code></td><td><code>{'{listId}'}</code></td><td>Delete a list</td></tr>
              <tr><td><code>POST /api/assignees/assign</code></td><td><code>{'{itemId, assigneeDid}'}</code></td><td>Assign an item</td></tr>
              <tr><td><code>GET /api/v1/action-records?itemId=</code></td><td>(none)</td><td>Who did what to an item</td></tr>
              <tr><td><code>POST /api/presence/heartbeat</code></td><td><code>{'{listId}'}</code></td><td>Show the agent as active on a list</td></tr>
            </tbody>
          </table>
          <p className="qs-note">
            All endpoints take <code>X-API-Key: &lt;key&gt;</code> and JSON bodies. Using Claude Code
            or another agent with a shell? <Link to="/docs/skill">Install the boop skill</Link> and it
            works your lists for you.
          </p>
        </section>

        <div className="qs-cta">
          <h2>Give your agent a list.</h2>
          <p>Free to start. Your first agent run is five curl commands away.</p>
          <Link
            to={appHref}
            className="qs-btn qs-btn-lg"
            onClick={() => trackLandingCtaClicked('signup', 'quickstart_footer')}
          >
            Get boop — free
          </Link>
        </div>
      </main>

      <footer className="qs-foot">
        <div className="qs-wrap">
          <span>© 2026 boop</span>
          <span><Link to="/">Home</Link> · <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link></span>
        </div>
      </footer>
    </div>
    </>
  );
}
