# Sign in with 1Keep

Off by default. When it's off, the button and the Settings section aren't built in, and every
`/auth/1keep/*` route answers 404.

## What it does

- **Sign in.** "Sign in with 1Keep" on the login page. Works only for a 1Keep that someone has
  already linked to a Boop account. A 1Keep that isn't linked gets: "sign in with your email
  code, then link 1Keep in Settings". No Boop account is ever created through 1Keep.
- **Link / unlink.** Settings → 1Keep. A link is made only from the Boop account's own
  signed-in session, and only by the session that started it.
- **Accounts are keyed on (iss, sub).** Boop never looks up, merges or links accounts by
  email (R7.15). Boop asks 1Keep for `openid` only and never reads an email claim.
- One 1Keep per Boop account and one Boop account per 1Keep.

## How the flow works

Boop is a confidential OIDC client. The code exchange happens in Convex HTTP actions, so the
client secret never reaches the app.

1. The app makes a random `verifier` and keeps it. It sends `POST /auth/1keep/begin` with
   `intent` (`signin`|`link`), `platform` (`web`|`ios`|`android`), `handoffChallenge =
   S256(verifier)`, and for web its `webOrigin`. A `link` must also send the session
   `Authorization: Bearer`.
2. The server creates a flow with `state`, `nonce` and a PKCE (S256) verifier, all random and
   held only on the server, plus the return address. That address is
   `<webOrigin>/auth/1keep/done` for web, where webOrigin must be in `ONEKEEP_WEB_ORIGINS`.
   For the apps it is `https://boop.ad/auth/1keep/app`, a link only the real app can claim.
   - **Web:** the app gets `/auth/1keep/go?flow=…`. That hop sets an HttpOnly,
     `Path=/auth/1keep`, `SameSite=Lax` cookie binding the flow to this browser, then sends
     the browser on to 1Keep. It works once.
   - **iOS/Android:** the app gets the 1Keep authorize URL. Capacitor opens hosts that
     aren't in `allowNavigation` in the system browser.
3. 1Keep sends the browser to `GET /auth/1keep/callback`. The server:
   - looks up the flow by `state`, once only;
   - for web, checks the binding cookie;
   - checks `iss` (RFC 9207);
   - exchanges the code with PKCE (`client_secret_basic`);
   - checks the ID token's signature against 1Keep's JWKS, plus `iss`, `aud`/`azp`, `nonce`
     and expiry. Only RS256 is accepted.

   It then sends the browser back to the app with a one-time handoff `code` in the URL
   *fragment*: a 302 for web, or for the apps a page with a "Open boop" button linking to
   `https://boop.ad/auth/1keep/app#code=…`. It's a tap on purpose: phones hand an https link
   to the app reliably only on a tap.
4. The app sends `POST /auth/1keep/redeem` with `{code, verifier}`. The handoff code alone is
   useless: it works once, within 2 minutes, and only with the verifier held by the app that
   started the flow (RFC 8252 style).
   - `signin` returns a normal Boop session (the same token as email sign-in; persistent
     on mobile).
   - `link` must come from the same Boop session that started it.

If 1Keep's issuer changes between start and redeem, the flow is refused. Flows expire after
10 minutes and are cleaned up hourly.

## Switch and settings

Convex (server):

| Variable | Value |
|---|---|
| `ONEKEEP_SIGNIN` | `true` to turn it on |
| `ONEKEEP_ISSUER` | The 1Keep issuer, exactly as in its discovery document (https; http only on loopback for local tests) |
| `ONEKEEP_CLIENT_ID` | `boop` |
| `ONEKEEP_CLIENT_SECRET` | The secret 1Keep's `new-client.ts` printed. Keep it in the secret store, never in git |
| `ONEKEEP_WEB_ORIGINS` | Comma-separated Boop web origins allowed to start a flow and be returned to, e.g. `https://boop.ad` |

The redirect URI is always `<CONVEX_SITE_URL>/auth/1keep/callback`. `CONVEX_SITE_URL` is set
by Convex itself. If any server setting is missing or invalid, the feature stays off and the
server logs which setting it is.

App (build time): `VITE_ONEKEEP_SIGNIN=true`.

Native: the apps come back on `https://boop.ad/auth/1keep/app`, not a custom URL scheme.
Any app can register a custom scheme, and a malicious app could start its own flow and catch
the code (Vigie's review of #337). An https link is claimed only by the real app:

- iOS: Universal Links. The path is in `public/.well-known/apple-app-site-association`, and
  the app already has the `applinks:boop.ad` entitlement.
- Android: a verified App Link (`autoVerify`) in the manifest. This only works once
  `public/.well-known/assetlinks.json` has the real release signing certificate's SHA-256
  fingerprint; today it holds a placeholder, so until then Android opens the link in the
  browser.

Opened in a browser instead, `/auth/1keep/app` shows "Finish in the boop app" and drops the
code (it is useless without the app's verifier). In the app, `src/lib/deeplinks.ts` sends it
to `/auth/1keep/done`.

## Registering Boop with 1Keep

This must be done once per 1Keep environment, by whoever runs that 1Keep. Run it in the 1keep
repo's `service/` folder:

```sh
bun scripts/new-client.ts boop "Boop" <CONVEX_SITE_URL>/auth/1keep/callback --sector boop.ad
```

- It prints the client secret once. Put it in Boop's Convex env as `ONEKEEP_CLIENT_SECRET`
  for that deployment.
- It also prints the registration entry. Add that entry to the 1Keep's `ONEKEEP_CLIENTS_FILE`.
- Set `--sector` explicitly. Without it the sector defaults to the Convex host, so moving
  Boop's Convex deployment would change every user's `sub` and break every link.

## Limits

- After a 1Keep sign-in there is no Turnkey session on that device. Anything that needs a
  Turnkey signature asks the person to sign in with their email code on that device.
- Accounts without a DID can't use 1Keep sign-in yet. They are refused with a clear message.

## Tests

- `src/__tests__/oneKeep.test.ts` covers ID token checks, discovery, the authorize URL, code
  exchange, RFC 9207, config parsing, the return URL, the cookie, the S256 vector and app
  deep links.
- `scripts/onekeep-flows.test.mjs` runs the real Convex handlers over an in-memory database.
  It covers unlinked, link then sign in, link without a session, link by another account or
  session, verifier and single use, browser binding, the one-to-one rule, issuer change,
  expiry, a deleted account, and cleanup.
- `scripts/onekeep-live-check.ts` is an end-to-end check against a **real** 1Keep service on
  a random loopback port, with a **local** Convex backend. To run it:
  1. Check out aviarytech/1keep and run `bun install` in its `service/` folder.
  2. Run `CONVEX_AGENT_MODE=anonymous npx convex dev` here.
  3. Run `ONEKEEP_REPO=/path/to/1keep bun scripts/onekeep-live-check.ts`.

  It sets this deployment's Convex env, so never point it at a shared deployment.
