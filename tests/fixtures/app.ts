import { test as webTest } from '@e2e-dev/web';
import { expect, type JsonValue, type TestFixtures } from 'e2e';

export const LIST_ID = 'lists:mocklist0';
export const CHECKOUT_URL = 'https://checkout.stripe.com/pay/cs_test_e2e_fixture';

export interface ScenarioOptions {
  lists?: number;
  /** Role reported by the access query, for testing view-only controls. */
  listRole?: 'owner' | 'editor' | 'viewer';
  /** Each item's tags, by name from `tags`. */
  items?: { name: string; description?: string; url?: string; priority?: 'high' | 'medium' | 'low'; checked?: boolean; groceryAisle?: string; order?: number; tags?: string[]; updatedAt?: number; columnEnteredAt?: number; needsBrianTo?: string }[];
  comments?: { itemId: string; text: string; agentName?: string }[];
  /** Extra localStorage entries seeded before the app loads. */
  storage?: Record<string, string>;
  /** The first list's tags. */
  tags?: { name: string; color: string }[];
  /** The first list's own categories (board columns). */
  itemCategories?: { id: string; name: string; emoji: string; order: number }[];
  /** The first list's saved view. */
  itemViewMode?: 'alphabetical' | 'categorized' | 'board';
  published?: boolean;
  failCreateList?: boolean;
  loseTemplateResponseOnce?: boolean;
  /** Holds each itemCategories:setUpBoard call until releaseBoardSetup; it then runs against the state at release. */
  holdBoardSetup?: boolean;
  holdNote?: boolean;
  pendingReferralCode?: string;
  authenticated?: boolean;
  onboarding?: boolean;
  inviteNudgeDone?: boolean;
  /** Status every recorded action settles to (default unsigned, as in production). */
  actionRecordStatus?: 'pending' | 'signed' | 'failed' | 'unsigned';
  /** Bitcoin anchors on the first list. */
  anchors?: {
    txid: string; status: 'pending' | 'inscribed' | 'confirmed' | 'failed'; network?: 'signet' | 'mainnet' | 'regtest';
    /** Defaults to 64 zeros. A row passes the record check only with a v3 snapshotVersion and a stateSnapshot hashing to this. */
    contentHash?: string; stateSnapshot?: string; snapshotVersion?: number;
    blockHeight?: number; confirmations?: number;
  }[];
  /** Removes crypto.subtle before the app loads, as on a plain-HTTP origin. */
  insecureContext?: boolean;
  /** Active API keys the account already has (Settings → API keys). */
  apiKeys?: { label: string; createdAt?: number; scopes?: string[] }[];
}

/** One request to the fixture's /api/v1/keys, as the app sent it. */
export interface ApiKeyCall {
  method: string;
  authorization: string | undefined;
  keyId: string | null;
  body: Record<string, unknown> | null;
}

/** A fixture key row. `key` is a fake pa_live_ value made by the fixture, never a real key. */
interface FixtureApiKey { id: string; prefix: string; label: string; scopes: string[]; createdAt: number; key: string; revoked: boolean }

const DEFAULT_AGENT_SCOPES = ['lists:read', 'items:read'];
const AGENT_SCOPES = [...DEFAULT_AGENT_SCOPES, 'items:write', 'lists:write'];
const fakeApiKey = (n: number) => `pa_live_E2EFIXTURE${String(n).padStart(4, '0')}`.padEnd(48, 'x');

interface FixtureState {
  lists: { _id: string; name: string; itemCategories?: { id: string; name: string }[]; itemViewMode?: string }[];
  items: { _id: string; name: string; checked: boolean; groceryAisle?: string; order?: number; tags?: string[] }[];
  calls: { path: string; args: Record<string, unknown> }[];
  errors: string[];
  /** Refusals a person can read (CategoryError messages) not yet claimed with takeRefusals. */
  refusals: string[];
  published: boolean;
  receipts: { operationId: string; result: unknown; revisions: Record<string, string> }[];
}

export interface Scenario {
  open(path: string, options?: ScenarioOptions): Promise<void>;
  state(): Promise<FixtureState>;
  resumeTemplateResponses(): Promise<void>;
  /** Lets held setUpBoard calls run (see holdBoardSetup) and resolves once one has arrived. */
  releaseBoardSetup(): Promise<void>;
  releaseNote(): Promise<void>;
  /** Returns and clears the readable refusals so far; any left unclaimed fail the test. */
  takeRefusals(): Promise<string[]>;
  /** Simulates a backend outage for this account; optionally commit and then lose replay responses. */
  setBackend(options: { online: boolean; dropReplayResponses?: number }): Promise<void>;
  /** Commits another member's edit to an item, bypassing this client's receipts. */
  collaboratorEdit(itemId: string, changes: Record<string, unknown>): Promise<void>;
  httpCalls: { path: string; body: Record<string, unknown> }[];
  /** Requests to /api/v1/keys, oldest first. */
  apiKeyCalls: ApiKeyCall[];
  /** Fake raw keys the fixture has handed out, newest last. */
  issuedApiKeys(): string[];
  /** Holds each key-list (GET) response this long; the answer is still taken when the request arrives. */
  apiKeyTiming: { listDelayMs: number };
}

export const test = webTest.extend<{ scenario: Scenario }>({
  scenario: async ({ app, browser }, runTest) => {
    let token: string | undefined;
    const httpCalls: Scenario['httpCalls'] = [];
    const apiKeyCalls: ApiKeyCall[] = [];
    const apiKeys: FixtureApiKey[] = [];
    const apiKeyTiming = { listDelayMs: 0 };
    // Mirrors convex/apiKeysHttp.ts: JWT only, label required, unknown scopes dropped,
    // the raw key returned once by create, never by list.
    const answerApiKeys = (method: string, url: URL, headers: Readonly<Record<string, string>>, postData?: string): { status: number; json: JsonValue } => {
      const authorization = headers['authorization'];
      const keyId = url.searchParams.get('keyId');
      const body = postData ? JSON.parse(postData) as Record<string, unknown> : null;
      apiKeyCalls.push({ method, authorization, keyId, body });
      if (authorization !== `Bearer ${token}`) return { status: 401, json: { error: 'Authentication required' } };
      if (method === 'GET') {
        return { status: 200, json: { keys: apiKeys.filter(k => !k.revoked).map(({ id, prefix, label, scopes, createdAt }) => ({ id, prefix, label, scopes, createdAt })) } };
      }
      if (method === 'POST') {
        const label = typeof body?.label === 'string' ? body.label.trim() : '';
        if (!label) return { status: 400, json: { error: 'label is required' } };
        const requested = body?.scopes === undefined ? DEFAULT_AGENT_SCOPES : Array.isArray(body.scopes) ? body.scopes as string[] : [];
        const scopes = requested.filter(scope => AGENT_SCOPES.includes(scope));
        if (scopes.length === 0) return { status: 400, json: { error: `scopes must be a non-empty subset of: ${AGENT_SCOPES.join(', ')}` } };
        const key = fakeApiKey(apiKeys.length + 1);
        const row = { id: `agentApiKeys:e2e${apiKeys.length + 1}`, prefix: key.slice(0, 12), label, scopes, createdAt: Date.now(), key, revoked: false };
        apiKeys.push(row);
        return { status: 200, json: { id: row.id, key, prefix: row.prefix } };
      }
      if (method === 'DELETE') {
        const row = apiKeys.find(k => k.id === keyId && !k.revoked);
        if (!keyId) return { status: 400, json: { error: 'keyId query parameter is required' } };
        if (!row) return { status: 404, json: { error: 'API key not found' } };
        row.revoked = true;
        return { status: 200, json: { success: true } };
      }
      return { status: 405, json: { error: 'Method not allowed' } };
    };
    const base = new URL(app.baseUrl!);
    const state = async (): Promise<FixtureState> => {
      const response = await fetch(new URL('/__e2e/state', base), { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error(`Fixture state failed: ${response.status}`);
      return response.json();
    };
    try {
      await runTest({
        httpCalls, state, apiKeyCalls,
        issuedApiKeys: () => apiKeys.map(k => k.key),
        apiKeyTiming,
        async releaseNote() {
          const response = await fetch(new URL('/__e2e/release-note', base), { method: 'POST', headers: { authorization: `Bearer ${token}` } });
          if (!response.ok) throw new Error('Could not release note');
        },
        async releaseBoardSetup() {
          // The page may still be sending the call; wait for it to arrive rather than release nothing.
          for (const deadline = Date.now() + 5_000; ;) {
            const response = await fetch(new URL('/__e2e/release-board-setup', base), { method: 'POST', headers: { authorization: `Bearer ${token}` } });
            if (response.ok) return;
            if (response.status !== 409 || Date.now() > deadline) throw new Error('No held board setup to release');
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        },
        async takeRefusals() {
          const response = await fetch(new URL('/__e2e/refusals', base), { method: 'POST', headers: { authorization: `Bearer ${token}` } });
          if (!response.ok) throw new Error('Could not read fixture refusals');
          return response.json();
        },
        async resumeTemplateResponses() {
          const response = await fetch(new URL('/__e2e/resume-template', base), {method:'POST',headers:{authorization:`Bearer ${token}`}});
          if (!response.ok) throw new Error('Could not resume fixture responses');
        },
        async setBackend(options) {
          const response = await fetch(new URL('/__e2e/network', base), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(options) });
          if (!response.ok) throw new Error('Could not change fixture network');
        },
        async collaboratorEdit(itemId, changes) {
          const response = await fetch(new URL('/__e2e/collaborator-edit', base), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ itemId, changes }) });
          if (!response.ok) throw new Error('Could not apply collaborator edit');
        },
        async open(path, options = {}) {
          if (token) throw new Error('Use app.open/browser.reload after scenario.open; a scenario is seeded once per test.');
          const response = await fetch(new URL('/__e2e/seed', base), {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(options),
          });
          if (!response.ok) throw new Error(`Fixture seed failed: ${response.status}`);
          const auth = await response.json();
          token = auth.token;
          for (const [i, seeded] of (options.apiKeys ?? []).entries()) {
            const key = fakeApiKey(i + 1);
            apiKeys.push({ id: `agentApiKeys:e2e${i + 1}`, prefix: key.slice(0, 12), label: seeded.label, key, revoked: false,
              scopes: seeded.scopes ?? DEFAULT_AGENT_SCOPES, createdAt: seeded.createdAt ?? Date.UTC(2026, 0, 15 + i, 12) });
          }
          await browser.route('**/*', async route => {
            const url = new URL(route.request.url);
            if (url.href === CHECKOUT_URL) {
              await route.fulfill({ headers: { 'content-type': 'text/html' }, body: '<h1>Test checkout destination</h1>' });
              return;
            }
            if (url.hostname === '127.0.0.1' && url.pathname === '/api/v1/keys') {
              const cors = { 'access-control-allow-origin': base.origin, 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
                'access-control-allow-headers': 'Content-Type, Authorization, X-API-Key' };
              if (route.request.method === 'OPTIONS') { await route.fulfill({ status: 204, headers: cors }); return; }
              const { status, json } = answerApiKeys(route.request.method, url, route.request.headers, route.request.postData);
              if (route.request.method === 'GET' && apiKeyTiming.listDelayMs > 0) {
                await new Promise(resolve => setTimeout(resolve, apiKeyTiming.listDelayMs));
              }
              await route.fulfill({ status, json, headers: cors });
              return;
            }
            if (url.hostname === '127.0.0.1' && ['/auth/initiate', '/auth/verify', '/auth/logout', '/api/billing/checkout'].includes(url.pathname)) {
              const body = JSON.parse(route.request.postData || '{}');
              httpCalls.push({ path: url.pathname, body });
              const json = url.pathname === '/auth/initiate'
                ? { sessionId: 'e2e-otp', otpEncryptionTargetBundle: auth.otpEncryptionTargetBundle }
                : url.pathname === '/auth/verify' ? auth
                : url.pathname === '/api/billing/checkout' ? { url: CHECKOUT_URL } : {};
              await route.fulfill({ json });
              return;
            }
            if (url.origin !== base.origin) {
              // Fonts, analytics, and other third-party requests never leave the fixture.
              await route.abort();
              return;
            }
            await route.continue();
          });
          // A test-only same-origin page seeds storage before loading the real app.
          // The backend still has to accept the app's actorSession.establish call.
          await app.open(`/__e2e/start?${new URLSearchParams({ token: auth.token, path })}`);
        },
      });
      if (token) {
        const final = await state();
        expect(final.errors).toEqual([]);
        expect(final.refusals).toEqual([]);
      }
    } finally {
      if (token) await fetch(new URL('/__e2e/account', base), {
        method: 'DELETE', headers: { authorization: `Bearer ${token}` },
      });
    }
  },
});

export async function openCreateList(screen: TestFixtures['screen']) {
  await screen.getByRole('button', 'Create new list or note').tap();
  await screen.getByRole('button', /^List Items you check off/).tap();
  await expect(screen.getByRole('heading', 'Choose a Template')).toBeVisible();
  await screen.getByRole('button', /Blank List/).tap();
  await expect(screen.getByLabel('List name')).toBeVisible();
}

export async function openList(scenario: Scenario, screen: TestFixtures['screen'], options: ScenarioOptions = {}) {
  await scenario.open(`/list/${LIST_ID}`, { lists: 1, ...options });
  await expect(screen.getByRole('heading', 'Test List 1')).toBeVisible();
}

export async function openSettings(scenario: Scenario, screen: TestFixtures['screen'], options: ScenarioOptions = {}) {
  await scenario.open('/d', options);
  await screen.getByRole('button', 'Settings').tap();
  await expect(screen.getByRole('heading', 'Settings')).toBeVisible();
}
