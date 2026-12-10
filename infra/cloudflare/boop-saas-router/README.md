# boop-saas-router (Cloudflare Worker)

Runs on the boop.ad zone for every request (route `*/*`), including Cloudflare for SaaS custom
hostnames. It is what sets `X-Original-Host` and `X-Boop-Edge-Secret`; there is no Transform Rule.

| Visitor's hostname | What the Worker does |
|---|---|
| `boop.ad`, `www.boop.ad` | Passes the request through unchanged. |
| anything else (`<name>.boop.ad`, custom domains) | Sends it to `boop-production-ccdd.up.railway.app` with Host `boop.ad`, `X-Original-Host: <visitor's hostname>` and `X-Boop-Edge-Secret: <ORIGIN_EDGE_SECRET>`, overwriting whatever the visitor sent in those headers. |

The only secret is the Worker secret `ORIGIN_EDGE_SECRET`. It must equal Railway production's
`ORIGIN_EDGE_SECRET` on the `boop` service. It is never in this repo.

## Deploying

Until now this Worker was edited in the dashboard, so before the first deploy from here, compare
`src/index.js` with the live code (Workers & Pages → boop-saas-router → Edit code) and the
settings in `wrangler.toml` with the dashboard. `wrangler.toml` turns the `*.workers.dev`
address off (`workers_dev = false`); the Worker only needs to run on boop.ad. Then:

```sh
cd infra/cloudflare/boop-saas-router
npx wrangler deploy
```

`wrangler deploy` keeps existing secrets. Roll back with Workers & Pages → boop-saas-router →
Deployments → pick the previous version → Rollback.

Rotating the secret and checking that every custom domain goes through the Worker are in
`docs/deployment-runbook.md`, "Trusting `X-Original-Host`".

## Tests

`bun test infra/cloudflare/boop-saas-router` runs `src/index.test.ts` with a stubbed `fetch`.
