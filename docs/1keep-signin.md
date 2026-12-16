# Sign in with 1Keep

Off by default. When it's off, the button and the Settings section aren't built in, and every
`/auth/1keep/*` route answers 404.

## What it does

- **Sign in.** "Sign in with 1Keep" on the login page. Works only for a 1Keep that someone has
  already linked to a Boop account. A 1Keep that isn't linked gets: "sign in with your email
  code, then link 1Keep in Settings". No Boop account is ever created through 1Keep.
- **Link / unlink.** Settings → 1Keep. A link is made only from the Boop account's own
  signed-in session, and only by the session that started it. Unlinking ends everything the
  link let in:
  - every session that signed in with that 1Keep, on every device (each is tagged with its
    link in `accessSessions.oneKeepLinkId`), and API keys they made
    (`agentApiKeys.oneKeepLinkId`);
  - the session that made the link (`oneKeepLinks.linkedBySessionId`), unless it's the one
    doing the unlink, so a borrowed or stolen session that linked a 1Keep is signed out too,
    and API keys that session made since the link (`agentApiKeys.accessSessionId`, with
    `createdAt` at or after `linkedAt`). Keys it made before linking stay.

  Unlink asks first. Settings shows what it will end, from `linkStatus.unlinkEffects`: how
  many other 1Keep devices get signed out, whether the device that linked does, whether this
  device does (it signed in with that 1Keep; Settings then signs it out and goes to sign-in;
  if that sign-out can't run, it says the unlink is done and offers "Go to sign-in"), and how
  many API keys stop working. Other email sign-in sessions and their API keys stay.

  Replacing a link made under an earlier issuer ends only that link's own 1Keep sessions and
  their keys. Nobody pressed Unlink, so the device that made the old link stays signed in.

  Still missing:
  - A general "sign out other devices": a stolen session that didn't make the link stays
    signed in. The same goes when the owner unlinks from the very session that made the
    link (say, a copied token): that session is kept.
  - Agent enrollment codes (`convex/agentEnrollment.ts`) aren't revoked on unlink.
    Nothing redeems them yet and `AGENT_ENROLLMENT_CODES` is off; this has to be covered
    before codes can be redeemed.
- **Errors.** If the session can't be recorded because of a server error, sign-in answers 503
  "Couldn't finish signing in. Try again." A 1Keep unlinked mid-sign-in gets 401 "no longer
  linked"; a token for another account than the link's gets 401 "Couldn't sign you in with
  that 1Keep". Retrying can't help either.
- **Accounts are keyed on (iss, sub).** Boop never looks up, merges or links accounts by
  email (R7.15). Boop asks 1Keep for `openid` only and never reads an email claim.
- One 1Keep per Boop account and one Boop account per 1Keep.
- **Link email.** When a 1Keep is newly linked, Boop emails the account's own address (through
  Resend, from `brian@boop.ad`): when (in UTC), and how to unlink it (sign in with the email
  code, then Settings → 1Keep → Unlink, which signs that 1Keep's sessions out). A linked 1Keep
  can sign in, so a link made from a borrowed or stolen session must not go unnoticed. The
  email holds no link that acts on the account and no text the account chose (not even the
  display name). It is sent once per link (a Resend idempotency key), never on sign-in, and
  never when that 1Keep was already linked to the account. A 429, a 5xx or a network failure
  is tried again after 1, 10 and 60 minutes, then logged as given up; other errors aren't
  retried. Without `RESEND_API_KEY` it is skipped and the server logs that. The address is
  read only to send to it, never to find an account (`convex/oneKeepMail.ts`).

## How the flow works

Boop uses the [shared 1Keep client](../packages/onekeep-client) for the OIDC protocol.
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
     aren't in `allowNavigation` in the system browser. The server refuses these unless
     `ONEKEEP_NATIVE=true` (see Native below).
   - **Link only:** the authorize URL also carries `prompt=login` and `max_age=0`, so 1Keep
     asks for a fresh sign-in. On a shared computer, a 1Keep session someone else left
     open must not get linked to the boop account that's signed in now. Sign-in doesn't
     send these: it may use an existing 1Keep session.
3. 1Keep sends the browser to `GET /auth/1keep/callback`. The server:
   - looks up the flow by `state`, once only;
   - for web, checks the binding cookie;
   - checks `iss` (RFC 9207);
   - exchanges the code with PKCE (`client_secret_basic`);
   - checks the ID token's signature against 1Keep's JWKS, plus `iss`, `aud`/`azp`, `nonce`
     and expiry. Only RS256 is accepted;
   - for a link, also checks `auth_time`: it must be present and no earlier than the moment
     the link flow started, less 10 seconds for clock differences (as Print does).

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
10 minutes and are cleaned up hourly, 200 at a time; a full batch runs again straight away.

## Switch and settings

Convex (server):

| Variable | Value |
|---|---|
| `ONEKEEP_SIGNIN` | `true` to turn it on |
| `ONEKEEP_ISSUER` | The 1Keep issuer, exactly as in its discovery document (https; http only on loopback for local tests) |
| `ONEKEEP_CLIENT_ID` | `boop` |
| `ONEKEEP_CLIENT_SECRET` | The secret 1Keep's `new-client.ts` printed. Keep it in the secret store, never in git |
| `ONEKEEP_WEB_ORIGINS` | Comma-separated Boop web origins allowed to start a flow and be returned to, e.g. `https://boop.ad` |
| `ONEKEEP_NATIVE` | `true` to let the iOS and Android apps use it. Off by default: `begin` refuses `ios`/`android` even with `ONEKEEP_SIGNIN` on. Turn it on only once the app links below are live |

The redirect URI is always `<CONVEX_SITE_URL>/auth/1keep/callback`. `CONVEX_SITE_URL` is set
by Convex itself. If any server setting is missing or invalid, the feature stays off and the
server logs which setting it is.

App (build time): `VITE_ONEKEEP_SIGNIN=true`.

Native: the apps come back on `https://boop.ad/auth/1keep/app`, not a custom URL scheme.
Any app can register a custom scheme, and a malicious app could start its own flow and catch
the code (Vigie's review of #337). An https link is claimed only by the real app:

- iOS: Universal Links. The path is in `public/.well-known/apple-app-site-association`, and
  the app already has the `applinks:boop.ad` entitlement.
- Android: a verified App Link (`autoVerify`) in the manifest. It needs the SHA-256 of the
  certificate the installed app is signed with in `public/.well-known/assetlinks.json`, which
  now holds `0C:AE:F0:70:…:38:D8:03:D0`. With Google Play App Signing, apps installed from
  Play are signed with Google's app-signing key, not the upload key, so that key's SHA-256
  (Play Console → Test and release → App integrity → Play app signing → Settings → App signing key certificate) must be in the list. Until the
  right fingerprint is live on boop.ad, Android 12 and later open the link in the browser, and
  Android 7–11 (boop's minSdk is 24) show a chooser in which any app that declares the link can
  appear. That is why `ONEKEEP_NATIVE` stays off until a Play-installed build verifies the link
  (`adb shell pm get-app-links ad.boop.app` shows `boop.ad: verified`).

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

## Analytics and error reports

The return code must never be recorded. At startup, before Sentry or PostHog read the page
address, `src/lib/oneKeepBoot.ts` takes the fragment off `/auth/1keep/*` URLs and holds it for
the return page. PostHog's `before_send` and Sentry's `beforeSend`, `beforeSendTransaction`,
`beforeBreadcrumb`, replay frames and event processors also scrub every string
(`src/lib/scrubUrls.ts`). They replace `code=` and `state=` values in any query or fragment,
in any case, at any depth, and drop the `#…` from any `scheme://` URL or `/path`.

## Limits

- After a 1Keep sign-in there is no Turnkey session on that device, so the person's actions
  (adding and checking items, creating and renaming lists) are recorded **unsigned**, the
  same as when signing fails. Nothing tells them or asks for the email code today. Signing
  in with the email code on that device brings signing back. Prompting for it is a follow-up.
- Accounts without a DID (setup never finished) get no session from 1Keep. They are told to
  finish setting up with their email code first.
- A link made under an earlier `ONEKEEP_ISSUER` can't sign anyone in, and Settings doesn't
  show it as linked. Linking again replaces it.

## Tests

- `src/__tests__/oneKeep.test.ts` covers ID token checks, discovery, the authorize URL, code
  exchange, RFC 9207, config parsing, the return URL, the cookie, the S256 vector and app
  deep links.
- `scripts/onekeep-flows.test.mjs` runs the real Convex handlers over an in-memory database.
  It covers unlinked, link then sign in, link without a session, link by another account or
  session, verifier and single use, browser binding, the one-to-one rule, issuer change,
  expiry, a deleted account, an account with no DID, a link under an earlier issuer, and
  cleanup past one batch.
- `scripts/onekeep-http.test.mjs` runs the HTTP handlers against a small in-process 1Keep:
  `prompt=login`/`max_age=0` on links only, a link refused when `auth_time` is missing or
  older than the flow, sign-in unchanged, and `ONEKEEP_NATIVE`.
- `scripts/onekeep-link-mail.test.mjs` covers the link email (address, idempotency key, no
  acting link or display name, skips, retries with backoff, failures without logging the
  address) and `assetlinks.json`. `scripts/onekeep-flows.test.mjs` also covers tagging 1Keep
  sessions and revoking them on unlink.
- `src/__tests__/oneKeepPages.test.tsx`: `/auth/1keep/app` goes to /login while the switch is off.
- `scripts/onekeep-live-check.ts` is an end-to-end check against a **real** 1Keep service on
  a random loopback port, with a **local** Convex backend. To run it:
  1. Check out aviarytech/1keep and run `bun install` in its `service/` folder.
  2. Run `CONVEX_AGENT_MODE=anonymous npx convex dev` here.
  3. Run `ONEKEEP_REPO=/path/to/1keep bun scripts/onekeep-live-check.ts`.

  It sets this deployment's Convex env, so never point it at a shared deployment.
