# Deployment Runbook

Checklist-format runbook for deploying and rolling back the boop stack.

**Stack:** React 19 frontend on Railway, Convex backend (cloud-hosted).

---

## 1. Deploy Frontend (Railway)

Railway auto-deploys from `main`. No manual steps needed for normal pushes.

**To trigger manually:**
- [ ] Open [Railway dashboard](https://railway.app) → project → service
- [ ] Click **Deploy** → **Deploy latest commit** (or push to `main`)

**Build command (auto-detected by Railway):**
```
bun install && bun run build
```

**Start command without hosted Sites:**
```
bunx serve dist -s -l $PORT
```

**Start command with hosted Sites:**
```
bun server.ts
```

---

## 2. Deploy Convex Backend

Run from the repo root (`app/`):

- [ ] Ensure `CONVEX_DEPLOY_KEY` is set in environment
- [ ] Run:
  ```
  npx convex deploy --prod
  ```
- [ ] Confirm output shows `Deployed Convex functions` with no errors
- [ ] Check [Convex dashboard](https://dashboard.convex.dev) → Functions tab for any runtime errors

**CI deploy:** The `CONVEX_DEPLOY_KEY` env var must be set in Railway (or CI secrets) for automated deploys.

### Dev Convex and PR previews

Railway PR previews run against **dev Convex** (`basic-bloodhound-21`), not production. A preview never reads or writes production data.

- **Dev follows main.** `.github/workflows/deploy-convex-dev.yml` deploys Convex functions and schema to `basic-bloodhound-21` on every push to `main`. It can also be run by hand (Actions → Deploy Convex (dev) → Run workflow), from `main` only. Changes on a PR branch reach dev Convex only after they merge, so a preview of a PR that changes `convex/` runs main's backend.
- **Its own key.** The workflow reads only the secret `CONVEX_DEV_DEPLOY_KEY`, a dev deploy key for `basic-bloodhound-21` (it starts with `dev:basic-bloodhound-21|`). Store it as a secret of the `convex-dev` environment (Settings → Environments → `convex-dev`), with that environment's deployment branches limited to `main`, so a workflow on any other branch can't read it. It never reads `CONVEX_DEPLOY_KEY`, and the production workflow never reads the dev key.
- **Production guard.** Before deploying, `scripts/convex-dev-deploy-guard.mjs` refuses any key that is not a `dev:basic-bloodhound-21|` key: `prod:` keys, keys without a prefix (the Convex CLI treats those as production), preview or project keys, and anything naming `effervescent-jay-955`. The job then fails without deploying. Keys with anything but printable ASCII (spaces, line breaks, control or invisible characters) are refused too, not trimmed. If `CONVEX_DEV_DEPLOY_KEY` is not set, the job passes and says the deploy was skipped. A re-run of an older push is skipped once `main` has moved on, so it can't roll dev back.
- **No secrets shared with production.** Dev Convex shares no secret with production. It has its own `JWT_SECRET`, and it holds no Turnkey keys at all, so Turnkey sign-in doesn't work on dev until a Turnkey test org exists. Its settings are in the Convex dashboard → `basic-bloodhound-21` → Settings → Environment Variables. Never copy production values into dev: preview code comes from unmerged PR branches.
- **Not shared with production deploys.** The dev and production workflows use separate concurrency groups (`convex-dev-deploy` and `convex-prod-deploy`), so each deploys one run at a time and a newer push replaces a queued one. A shared group would let GitHub cancel a queued production deploy when a dev deploy joins it. Each job gets only its own key, on its own runner.
- **Only the production deploy gets the production key.** `CONVEX_DEPLOY_KEY` is read only by `deploy-convex.yaml`, whose job runs in the `convex-production` environment (deployment branches: `main`) and never on a pull request. `mobile-build.yml` gets no deploy key on any event: its `convex codegen` step fails softly and the build uses the committed `convex/_generated` types, so those have to be kept current.

---

## 3. Rollback Frontend (Railway)

- [ ] Open Railway dashboard → service → **Deployments** tab
- [ ] Find the last working deployment
- [ ] Click **⋯** → **Redeploy** on that deployment
- [ ] Wait for green status indicator

---

## 4. Rollback Convex

Convex does not have a one-click rollback. Deploy from the previous commit:

- [ ] `git checkout <previous-commit-sha>`
- [ ] `npx convex deploy --prod`
- [ ] `git checkout main` (or your current branch)

**Alternative:** Use the Convex dashboard to inspect function history and identify the last stable version.

---

## 5. Environment Variables

### Railway (Frontend — set in Railway service variables)

These are injected at build time as `import.meta.env.*`.

| Variable | Required | Description |
|---|---|---|
| `VITE_CONVEX_URL` | ✅ | Convex deployment URL (e.g. `https://effervescent-jay-955.convex.cloud`) |
| `VITE_CONVEX_HTTP_URL` | ✅ | Convex HTTP actions URL (e.g. `https://effervescent-jay-955.convex.site`) |
| `VITE_WEBVH_DOMAIN` | ✅ | Domain used for did:webvh identity creation (e.g. `boop.ad`) |
| `VITE_SITE_BASE_DOMAIN` | ⚪ | Base domain for generated hosted-site links. Defaults to `VITE_WEBVH_DOMAIN`/`boop.ad` in server code. |
| `VITE_CUSTOM_DOMAIN_CNAME_TARGET` | ⚪ | DNS target shown in the custom domain wizard, e.g. `sites.boop.ad`. |
| `VITE_TURNKEY_AUTH_PROXY_CONFIG_ID` | ✅ | Turnkey auth proxy config ID (from Turnkey dashboard) |
| `VITE_TURNKEY_ORGANIZATION_ID` | ✅ | Turnkey organization ID |
| `VITE_STRIPE_PRO_MONTHLY_PRICE_ID` | ✅ | Stripe price ID for Pro monthly plan |
| `VITE_STRIPE_PRO_YEARLY_PRICE_ID` | ✅ | Stripe price ID for Pro yearly plan |
| `VITE_STRIPE_TEAM_PRICE_ID` | ✅ | Stripe price ID for Team plan |
| `VITE_VAPID_PUBLIC_KEY` | ⚪ | VAPID public key for web push notifications |
| `VITE_POSTHOG_KEY` | ⚪ | PostHog analytics project API key (analytics disabled if unset) |
| `VITE_POSTHOG_HOST` | ⚪ | PostHog ingest host (default: `https://us.i.posthog.com`) |
| `VITE_SENTRY_DSN` | ⚪ | Sentry DSN for error monitoring (disabled if unset) |
| `SENTRY_AUTH_TOKEN` | ⚪ | Sentry auth token for source map upload (build-time only) |
| `SENTRY_ORG` | ⚪ | Sentry org slug (build-time only) |
| `SENTRY_PROJECT` | ⚪ | Sentry project slug (build-time only) |

### Convex (set in Convex dashboard → Settings → Environment Variables)

| Variable | Required | Description |
|---|---|---|
| `WEBVH_DOMAIN` | ✅ | Server-side domain for DID creation — must match `VITE_WEBVH_DOMAIN` |
| `TURNKEY_API_PUBLIC_KEY` | ✅ | Turnkey API public key |
| `TURNKEY_API_PRIVATE_KEY` | ✅ | Turnkey API private key |
| `TURNKEY_ORGANIZATION_ID` | ✅ | Turnkey organization ID |
| `JWT_SECRET` | ✅ | Secret used to sign session JWTs — keep long and random |
| `STRIPE_SECRET_KEY` | ✅ | Stripe secret API key (`sk_live_...`) |
| `STRIPE_WEBHOOK_SECRET` | ✅ | Stripe webhook signing secret (`whsec_...`) — get from Stripe dashboard → Webhooks |
| `STRIPE_TEAM_PRICE_ID` | ✅ | Stripe price ID for Team plan (server-side validation) |
| `BILLING_RETURN_ORIGINS` | ⚪ | Extra web origins Stripe may return to after Checkout or the Customer Portal, comma-separated (e.g. `https://staging.example.com,http://localhost:5173`). `https://boop.ad` and `https://www.boop.ad` are always allowed; any other return address is rejected with 400. Production does not need it; a staging or dev deployment does. |
| `RESEND_API_KEY` | ✅ | Resend email API key for OTP delivery |
| `VAPID_PUBLIC_KEY` | ⚪ | VAPID public key for web push (must match `VITE_VAPID_PUBLIC_KEY`) |
| `VAPID_PRIVATE_KEY` | ⚪ | VAPID private key for web push |
| `APNS_BUNDLE_ID` | ⚪ | Apple push notification bundle ID (for iOS push) |
| `APNS_KEY_ID` | ⚪ | Apple push notification key ID |
| `APNS_PRIVATE_KEY` | ⚪ | Apple push notification private key (PEM string) |
| `APNS_TEAM_ID` | ⚪ | Apple developer team ID |
| `SIMULATE_BITCOIN_ANCHOR` | ⚪ | Set `"true"` to skip real Bitcoin anchoring in staging/dev |
| `SITE_BASE_DOMAIN` | ⚪ | Server-side base domain for site creation. Defaults to `WEBVH_DOMAIN` or `boop.ad`. |
| `SITE_KEY_ENCRYPTION_SECRET` | ✅ for Sites | Long random secret used to encrypt custodial site private keys at rest. Rotating this needs a key migration plan. |

### Railway runtime variables for hosted Sites

These are read by `server.ts`, which replaces static `serve dist -s` when Sites host routing is enabled.

| Variable | Required | Description |
|---|---|---|
| `APP_HOSTNAMES` | ✅ | Comma-separated app hostnames that should serve the React app, e.g. `boop.ad,www.boop.ad`. Other hostnames are treated as hosted sites. A Railway PR environment (`…pr-<n>`) also serves the app on its own `*.up.railway.app` domain, from `RAILWAY_PUBLIC_DOMAIN`. |
| `CONVEX_HTTP_URL` | ✅ | Convex HTTP actions URL used to resolve hosted-site hostnames. Can match `VITE_CONVEX_HTTP_URL`. |
| `ORIGIN_EDGE_SECRET` | ✅ for custom domains | Long random value (`openssl rand -hex 32`), shared only with the Cloudflare Worker `boop-saas-router` (see below). When set, `server.ts` trusts `X-Original-Host` only on requests that also carry `X-Boop-Edge-Secret` equal to it; every other request is routed by its Host header. When unset, `X-Original-Host` is trusted from any client (the old behaviour) and the server logs a warning at startup. Set it on **production only**, as a sealed variable: Railway PR environments copy production's variables, and code from any PR branch could read the copy (see "Keeping the secret out of PR environments" below). |
| `ORIGIN_EDGE_SECRET_PREVIOUS` | ⚪ | Only while rotating `ORIGIN_EDGE_SECRET`: a second value the server also accepts. During a rotation it holds the **new** value (see "Rotating `ORIGIN_EDGE_SECRET` without a gap"). Ignored when `ORIGIN_EDGE_SECRET` is unset. Seal it as soon as you add it, before deploying, and remove it once the rotation is done. |

#### Trusting `X-Original-Host` (`ORIGIN_EDGE_SECRET`)

Customer-domain traffic reaches Railway with Host rewritten to `boop.ad`, so `server.ts` learns the customer's hostname from `X-Original-Host`. Any client can send that header, so the server only believes it when the request also carries `X-Boop-Edge-Secret` with the value of `ORIGIN_EDGE_SECRET`, which only our Cloudflare Worker adds. Hostnames that are not plain DNS names get a 400.

**Cloudflare Worker `boop-saas-router`.** Both headers come from this Worker, not from a Transform Rule (the zone has no Transform Rules). It runs on the boop.ad zone for every request (route `*/*`), including Cloudflare for SaaS custom hostnames. Its code and settings are in [`infra/cloudflare/boop-saas-router`](../infra/cloudflare/boop-saas-router/README.md); in the dashboard it is Workers & Pages → boop-saas-router.

| Visitor's hostname | What the Worker does |
|---|---|
| `boop.ad`, `www.boop.ad` | Passes the request through unchanged. |
| anything else (`<name>.boop.ad`, custom domains) | Forwards to the Railway origin with Host `boop.ad`, and **overwrites** `X-Original-Host` with the visitor's hostname and `X-Boop-Edge-Secret` with the Worker secret `ORIGIN_EDGE_SECRET`. Whatever the visitor sent in those two headers never reaches the server. |

The Worker reads the value from its secret binding `ORIGIN_EDGE_SECRET` (Workers & Pages → boop-saas-router → Settings → Variables and Secrets, or `npx wrangler secret put ORIGIN_EDGE_SECRET` from `infra/cloudflare/boop-saas-router`). Never put the value in `wrangler.toml` or anywhere else in this repo. Changing a Worker secret (dashboard or `wrangler secret put`) creates a new Worker version and deploys it straight away; there is no separate deploy step. (With gradual deployments on, it only creates the version, and you deploy it yourself.)

**Rollout order** (done on 2026-12-10 for #322; kept for a rebuild). Each step is safe on its own; doing them out of order breaks custom domains until the next step. Because the Worker *overwrites* `X-Original-Host`, requests that come through Cloudflare are protected from step 2. Step 3 also protects requests that reach Railway directly, without Cloudflare.

1. Deploy the code. With `ORIGIN_EDGE_SECRET` unset nothing changes for custom domains; the server logs `ORIGIN_EDGE_SECRET is not set` at startup.
2. Generate the secret, add it to the Worker as the secret `ORIGIN_EDGE_SECRET`, and deploy the Worker code from `infra/cloudflare/boop-saas-router`. The server ignores `X-Boop-Edge-Secret` while its own secret is unset, so this changes nothing yet.
3. Set `ORIGIN_EDGE_SECRET` in Railway (production only) to the same value and seal it before you deploy the staged change. Railway redeploys; the startup warning is gone.
4. Run the check below.

Setting the Railway secret before the Worker sends it (step 3 before step 2) makes custom domains show the boop app until the Worker sends it. To roll back, remove `ORIGIN_EDGE_SECRET` from Railway first, then from the Worker.

**Check** (after a rollout, a rotation, or any change to the Worker or to custom domains):

- Every custom domain (`siteHostnames` rows with `kind: "custom"` and `status: "active"`) and one `<name>.boop.ad` still serve their own sites.
- Railway's logs for the current deploy do not show `ORIGIN_EDGE_SECRET is not set`.
- Send each custom domain one request with spoofed headers, e.g. `curl -s -H 'X-Original-Host: <another hosted site>' -H 'X-Boop-Edge-Secret: wrong' https://<custom domain>/`. It must return the custom domain's own site, and Railway's logs must **not** show `X-Original-Host ignored` for it. Only the Worker can turn those spoofed headers into the right hostname plus a valid secret, so this proves the domain goes through the Worker. If the Worker did not cover a domain, its request would either fail to reach Boop at all or log `X-Original-Host ignored ... a wrong X-Boop-Edge-Secret`.
- Bypass Cloudflare as a control: send `X-Original-Host: <a hosted site>` to `boop-production-ccdd.up.railway.app`. It must show "Nothing here yet", and Railway's logs must then show `X-Original-Host ignored on 1 request(s) ...; latest had Host boop-production-ccdd.up.railway.app and no X-Boop-Edge-Secret`. The count tells you no earlier request in that minute was ignored. Do the custom-domain requests first, then this one, then read the logs. A request to `https://boop.ad/` proves nothing here: boop.ad passes straight through the Worker.
- The `X-Original-Host ignored` warning is logged **at most once a minute**, with a count of ignored requests since the last line. So a line can be held back and the control's line may not appear when you expect it: before starting, wait until a minute has passed since the last `ignored` line in the logs. If the control's line still doesn't appear, wait a minute and send the control again; the next line's count includes every request that was held back, so a count above the number of controls you sent means something else was ignored in that window (look at its Host). Seeing the warning now and then is normal (anyone can send the header to boop.ad or the Railway address). Seeing it with `Host boop.ad` while a custom domain shows the boop app means the Worker is not sending the secret for that domain.

**Rotating `ORIGIN_EDGE_SECRET` without a gap.** The server accepts both `ORIGIN_EDGE_SECRET` and `ORIGIN_EDGE_SECRET_PREVIOUS` while both are set, whatever each holds. So the new value goes into `ORIGIN_EDGE_SECRET_PREVIOUS` first, next to the current value, and the Worker can switch at any moment after that. You never need to know the current value (sealed variables can't be read back), and custom domains keep working at every step.

1. Generate a new value: `openssl rand -hex 32`. Keep it in your password manager, not in a file, chat or ticket.
2. In Railway (project Friends → `boop` → production), add `ORIGIN_EDGE_SECRET_PREVIOUS` with the **new** value and seal it straight away, before deploying (an unsealed variable is copied into any PR environment created meanwhile). Leave `ORIGIN_EDGE_SECRET` as it is. Deploy the staged change and wait until the new deploy is live. The server now accepts the current value and the new one.
3. Change the Worker secret `ORIGIN_EDGE_SECRET` to the **new** value (`npx wrangler secret put ORIGIN_EDGE_SECRET`, or the dashboard). This deploys a new Worker version straight away. Don't do this before step 2's deploy is live.
4. Run the check above. Every custom domain must still serve its own site. The check passes with either value, so it can't tell whether the Worker really switched: also open Workers & Pages → boop-saas-router → Deployments and confirm that the version created by the secret change is the active one at 100%. If it isn't (gradual deployments, the wrong Worker, a dashboard edit that wasn't saved), step 5 would make every custom domain show the boop app, so fix that first.
5. In Railway, change `ORIGIN_EDGE_SECRET` to the **new** value with the variable's ⋮ menu → Edit (a sealed variable can't be changed in the Raw Editor; it stays sealed) and remove `ORIGIN_EDGE_SECRET_PREVIOUS`, then deploy both staged changes together. From then on only the new value works.

If the check fails after step 3, leave Railway as it is (it still accepts both values), put the new value into the Worker secret again, and run the check again. If it still fails, the Railway side may hold a mistyped value: set `ORIGIN_EDGE_SECRET_PREVIOUS` in Railway to the new value again (sealed), deploy, and run the check again; custom domains show the boop app until it passes. Don't do step 5 until the check passes and step 4's Deployments check is done.

Rotate right away if the value may have leaked (pasted somewhere, copied into a PR environment, shown in a log), and whenever someone with access to it leaves.

**Keeping the secret out of PR environments.** The Friends project's PR environments use production as their base, and the base environment is one setting for the whole project (boop, cipps, loquency and the rest), so it can't be changed for boop alone. Railway copies every production variable into a new PR environment **except sealed ones**. That is why `ORIGIN_EDGE_SECRET` and `ORIGIN_EDGE_SECRET_PREVIOUS` must be sealed (variable's ⋮ menu → Seal; sealing can't be undone), and sealed as soon as they are added, before the staged change is deployed. Production's `ORIGIN_EDGE_SECRET` was sealed on 2026-12-10. Previews don't need the secret: without it they run in legacy mode, and they serve the app on their own `*.up.railway.app` domain by Host. If a PR environment ever has the secret, delete it there and rotate.

### Cloudflare for SaaS setup

Cloudflare for SaaS is now wired through `convex/cloudflare.ts` + `convex/siteActions.ts`. To enable in production:

1. **Enable Cloudflare for SaaS on the `boop.ad` zone.** Cloudflare dashboard → boop.ad → SSL/TLS → Custom Hostnames. The product is available on every Cloudflare plan including Free; the first 100 hostnames are included, then $0.10/hostname/month up to 50,000.

2. **Set the fallback origin to `boop.ad`.** In the Custom Hostnames settings, set "Fallback Origin" to `boop.ad`. Customer-domain traffic flows: customer → CF edge (TLS terminated with the per-hostname cert) → the Worker `boop-saas-router` forwards it to the Railway origin with the customer's hostname in `X-Original-Host` → `server.ts` reads it (only with a valid `X-Boop-Edge-Secret`) (see "Trusting `X-Original-Host`" above) and routes to `serveHostedSite()`.

3. **Generate an API token.** Cloudflare dashboard → My Profile → API Tokens → Create Custom Token. The token only needs one permission, scoped to the `boop.ad` zone:
   - `Zone:SSL and Certificates:Edit`

   The Custom Hostnames API endpoints are gated by this scope — there is no separate "Custom Hostnames" permission. `Zone:Zone:Read` is auto-included by Cloudflare when you save a zone-scoped token.

4. **Set Convex env vars.**
   ```bash
   npx convex env set CLOUDFLARE_API_TOKEN "<token>"
   npx convex env set CLOUDFLARE_ZONE_ID "<zone-id>"
   ```
   The zone ID is shown on the boop.ad zone overview page in the Cloudflare dashboard, right side panel.

5. **Confirm `VITE_CUSTOM_DOMAIN_CNAME_TARGET` is set.** This is what the modal shows users as the CNAME target. Should be `boop.ad`. Set in Railway service env.

The 60-second `pollPendingCustomHostnames` cron picks up new hostnames and walks them from `pending_dns` → `pending_ssl` → `active`, then triggers the WebVH migration automatically.

### CI/CD (GitHub Actions / Railway build)

| Variable | Required | Description |
|---|---|---|
| `CONVEX_DEPLOY_KEY` | ✅ | Convex production deploy key (`prod:...`) — from Convex dashboard → Settings → Deploy keys. Read only by `deploy-convex.yaml`, whose job runs in the `convex-production` environment (deployment branches: `main`). Still a repository secret until it's moved into that environment. |
| `CONVEX_DEV_DEPLOY_KEY` | ⚪ | Dev deploy key for `basic-bloodhound-21` (`dev:basic-bloodhound-21\|...`), stored in the `convex-dev` environment (deployment branches: `main`), used only by `deploy-convex-dev.yml`. Without it the dev deploy is skipped. See "Dev Convex and PR previews". |
| `VITE_STRIPE_PRO_MONTHLY_PRICE_ID`, `VITE_STRIPE_PRO_YEARLY_PRICE_ID`, `VITE_STRIPE_TEAM_PRICE_ID` | ✅ for releases | Repository **variables** (not secrets; price IDs are public) read by `mobile-build.yml`. Same values as the Railway frontend. Without them the iOS and Android apps disable Upgrade; release builds warn. |

---

## 6. Post-Deploy Verification

- [ ] Open `https://boop.ad` — landing page loads
- [ ] Sign in with OTP — auth flow completes
- [ ] Create a list, add items — real-time sync works
- [ ] Open Convex dashboard → **Logs** — no error spikes
- [ ] Check Sentry — no new error spike in last 5 minutes
- [ ] Check PostHog → Live events — events flowing
- [ ] Stripe test: initiate a Pro subscription checkout — Stripe checkout page opens
- [ ] Open `/health` if health endpoint exists — returns 200

**If errors spike after deploy:** roll back immediately (see sections 3–4), then debug in staging.

---

## 7. One-time cleanup after the action-receipts removal (#314)

Boop action receipts (#312) were removed again by #314. If receipts or the
`boop-service` DID were ever set up, clear what they left behind on each
deployment where they were (dev, PR previews, prod):

- [ ] **Convex environment** (dashboard → Settings → Environment Variables):
      unset `ACTION_RECEIPTS_ENABLED` and every `TURNKEY_RECEIPT_API_*`
      variable. Nothing reads them any more.
- [ ] **Service DID log** (dashboard → Data → `didLogs`, filter `path` =
      `boop-service`): delete the row written by the removed
      `serviceDid:publish`. Convex's `/d/` route would otherwise keep serving it.
- [ ] **Turnkey** (parent org): delete what the service-DID setup created: the
      `boop-service-did` wallet (its update and receipt keys), the API-only
      receipt-signer user with its API key, and the policies applied from
      `docs/turnkey/boop-receipt-signer-policies.json` (removed by #314).

The schema no longer has `actionRecords.receipt`, so Convex refuses the deploy
while any row still has one. If the #314 deploy was refused, clear `receipt` on
those `actionRecords` rows in the Convex dashboard, then redeploy. Any
`receipts.issueForRecords` job queued before the deploy fails once the function
is gone; that failure is expected.
