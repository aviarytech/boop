# @aviarytech/onekeep-client

Server-side OpenID Connect helpers for Sign in with 1Keep. The package
uses Web Crypto, fetch and jose. No environment variables are read here.

Boop imports the TypeScript entry point directly. See
[the handlers](../../convex/oneKeepHttp.ts) for discovery, PKCE, callback
issuer checks, code exchange and RS256 verification. A verified identity
contains only the issuer and pairwise subject.

The app validates its configuration and owns cookies, rate limits, one-time
flow state, account linking, sessions and redirects. Keep the verifier and
client secret on the server. Bind the callback to the initiating browser
and consume its state once before exchanging a code. For links, pass the
stored flow start time in milliseconds as `authAfter` to `verifyIdToken`.

## Using the package with openid-client

Print can keep its discovery and code grant in openid-client. Pass
`authorizationParameters` to its URL builder, then check the verified
`auth_time` with `isFreshAuthentication` when linking or setting up an account.

```ts
import { authorizationParameters, isFreshAuthentication } from "@aviarytech/onekeep-client";

const url = oidc.buildAuthorizationUrl(config, authorizationParameters(redirectUri, {
  state, nonce, intent, codeChallenge: await oidc.calculatePKCECodeChallenge(verifier),
}));

// After the grant has validated state, PKCE and nonce
const fresh = isFreshAuthentication(claims.auth_time, flow.t0);
```

Both paths request a new login for linking. Print also requests one for
setup and checks freshness using the exact flow start. Boop additionally
sets `max_age=0` for links and uses whole seconds for its cutoff.
Both allow ten seconds of clock skew.

## Local use

With Boop's dependencies installed, run `npm pack` in this directory.
The private package builds ESM and TypeScript declarations into the archive.
Install the local archive in a test consumer with `bun add /path/to/archive.tgz`.
No registry release is needed for local checks.
