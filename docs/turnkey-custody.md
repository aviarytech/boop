# Turnkey custody: who can act in an author's sub-org

Decided on #286: the author's Turnkey Ed25519 key controls the author's did:webvh,
and only the author's own client can use it. boop's backend never signs as a user.

This document says what the code enforces, what it relies on Turnkey to enforce,
and what an operator still has to apply. **The policy guarantee below does not
hold until an operator has applied and checked the policies.** Nothing in
`docs/turnkey/boop-api-user-policies.json` has been submitted to the live
Turnkey API yet.

## What the code does (PR a)

Login is Turnkey's encrypted OTP flow
([OTP migration guide](https://docs.turnkey.com/features/authentication/otp-migration-guide)):

1. `/auth/initiate`: Convex submits `ACTIVITY_TYPE_INIT_OTP_V3` in the parent org
   and returns `otpId`'s enclave encryption target (`otpEncryptionTargetBundle`).
2. The client makes a non-extractable P-256 session key in IndexedDB
   (`@turnkey/core` `createApiKeyPair`; the Capacitor WebView uses the same store)
   and encrypts the code to the enclave together with that public key
   (`encryptOtpCodeToBundle`). That function checks the target bundle's enclave
   signature first, so a server that substitutes its own target is refused.
3. `/auth/verify`: Convex relays the ciphertext with `ACTIVITY_TYPE_VERIFY_OTP_V2`.
   It refuses a plaintext `code` with 426. The verification token Turnkey
   returns is bound to the client's session key. Only now, with the email
   verified, does a new account get a sub-org (`CREATE_SUB_ORGANIZATION_V8`
   with `disableEmailAuth`, `disableEmailRecovery`, `disableSmsAuth`).
4. The client checks the token is bound to its own key and calls `loginWithOtp`,
   an attested `STAMP_LOGIN` sent straight to `api.turnkey.com`, for a 7-day
   session. It refreshes silently when under 2 days remain, never with
   `invalidateExisting` (Turnkey allows 10 expiring keys per user).
5. At every login the client removes `EMAIL_AUTH`, `EMAIL_RECOVERY`,
   `ROOT_USER_EMAIL_RECOVERY` and `SMS_AUTH` from its sub-org (sub-orgs made
   before #286 have them), then audits the sub-org: one user, that user alone in
   the root quorum, no passkeys, OAuth providers or phone number, and no API
   key that outlives a 7-day session. boop creates sub-orgs with no
   credentials, so anything else was put there by someone else, possibly the
   parent at creation. As a tripwire only, the sign-up device's first login
   (its key created within 60 s of the sub-org) also flags any key older than
   its own, and keeps that finding. **This does not stop a compromised
   backend**: see "Residual risk". The result is stored per device
   (`lastSubOrgAudit`); DID updates refuse to sign without a clean audit (PR b).

The server signers (`convex/didCreation.ts`, `convex/lib/turnkeySigner.ts`,
`convex/lib/turnkeyClient.ts`, `convex/turnkeyHelpers.ts`) are deleted. They
could never have signed: a parent-org key cannot stamp sub-org activities
(production logged `organization mismatch`, `7bbba38`).

A Turnkey login failure does not block sign-in to an existing account: one
with any DID the server holds, including a legacy `did:key` or `did:temp`,
which is re-minted (rows moved through `remintDid`) once it can be. It
only blocks DID updates and Originals signing until the next login that
succeeds. A **new** account is different: the server refuses every call from
an account without a DID, and its author DID can only be minted through the
Turnkey session, so sign-up finishes only once that DID exists. If the
Turnkey login or the sub-org audit fails at sign-up, sign-up fails and the
user requests a new code. Sign-up already depends on Turnkey to send the
code, so this adds no new outage. A device with a sticky audit finding can't
finish a sign-up at all.

## The author DID (PR b)

Each account has two Turnkey Ed25519 keys in its sub-org's default wallet,
both used only through the client-side session above:

| Key | Path | In the did:webvh | Signs |
| --- | --- | --- | --- |
| Author key | `m/44'/501'/0'/0'` | the only update key; `#key-0` in `authentication` | DID updates (genesis included) |
| Assertion key | `m/44'/501'/1'/0'` | `#orig-1` in `assertionMethod`, not an update key | Originals 5 entries (`eddsa-jcs-2022`) and action records (`docs/action-records.md`, domain `boop.action-record/v2`) |

Every verification method's `controller` is the DID (written with the
`{SCID}` placeholder at genesis), as Originals 5 requires. Sub-orgs created by
boop already hold an Ed25519 account at the assertion path; one that lacks it
gets it from the user's session (`CREATE_WALLET_ACCOUNTS` in the sub-org).
Both keys sign through `SIGN_RAW_PAYLOAD_V2` with `HASH_FUNCTION_NOT_APPLICABLE`,
stamped by the session key, and the client checks every returned signature
against the expected public key before using it.

Signing is **online-only**: it needs a live Turnkey session and a clean sub-org
audit. With the session expired, Originals signing waits for the next login,
and action records are written unsigned until then (never blocked). It is per
account, not per device, so there is no per-device revocation. Action records
are signed without a prompt; the server checks each signature against the
served DID log before storing it, and never asks the device to sign bytes the
device did not build itself.

- `src/lib/authorDid.ts`: key lookup, the didwebvh-ts signer, genesis.
- `src/lib/authorIdentity.ts`: after sign-in, keeps an author DID or moves the
  account to a new one (re-genesis through `/api/user/remintDid`, rows moved by
  paged `beginRemint` / `remintPage` / `finishRemint`, so it fits Convex's
  per-mutation limits; no continuity link). The account and its served log
  move together at the end, and only for the re-mint that claimed the move.
  A re-mint that dies part-way is resumed by the next attempt, which also
  moves the rows it had already moved. Until then the account is split: rows
  already moved look gone to their owner. The next sign-in or reload with a
  live Turnkey session resumes it once the claim has been quiet for a minute.
  Deleting the account erases the pending re-mint's DIDs too, and stops it. Rows written under the old DID during
  a re-mint are swept at the end for indexed fields (list ownership among
  them); unindexed attribution fields such as `items.createdByDid` written in
  that window keep the old DID.
- Cost: each pre-#286 account's re-mint reads every row of 16 tables once
  (`items`, the largest, has no index on its DID fields, and nested proofs
  can't be indexed). `previewRemint` counts what would move for one account. `turnkeyListAuthorSource` is the
  `ListAuthor` source for Originals 5 (#298).
- `src/lib/originalsSigning.ts`: `keySigner` from `@originals/sdk/originals`
  with the key replaced by Turnkey: same checks and refusals, same signed bytes.
- `convex/lib/authorDidLog.ts`: the server accepts a DID log only as a valid
  continuation of the one it serves (same SCID, served entries unchanged, every
  entry carrying at least one Ed25519 signature by the update keys before it,
  checked by boop as well as by didwebvh-ts, which accepts `proof: []`). Logs
  with witnesses, pre-rotation, deactivation, or a domain other than
  `WEBVH_DOMAIN` are refused.
- An author DID is one where **every version**, genesis included, has exactly
  the two keys (`#key-0` the only update key and only `authentication`,
  `#orig-1` the only `assertionMethod`, nothing else) and both are the
  sub-org's own. `#orig-1` may also be referenced, as the same method, under
  `capabilityDelegation` and `capabilityInvocation`: nothing mints that yet,
  but builds accept it so a later DID change needs no forced update
  (plans/002 D13). Checking only the latest version would let a genesis under
  someone else's key hand over to the victim's public keys while keeping an
  assertion key of its own. Log parameters are an allowlist.
- The server adopts or re-genesises an account only onto an author DID whose
  two keys are that sub-org's own Turnkey accounts. It reads them with the
  parent's read-only access (`list_wallets`, `list_wallet_accounts`;
  `authInternal.listSubOrgEd25519Accounts`), so a JWT holder's own keys never
  make an author DID, and the real owner can always move away from one. If
  Turnkey can't be read, the write fails closed with 503.

### Reading build adoption before a DID change

No DID may gain the `capabilityDelegation`/`capabilityInvocation` references
until the builds that refuse them are out of use (plans/002 D13; there is no
426 gate). Builds that accept them say so: they send
`clientCapabilities: ["did-capability-relationships"]`
(`shared/clientCapabilities.ts`) with `/auth/verify`, and again each time they
restore a session (`clientCapabilities.report`), since a native session can
run for months without signing in. The server keeps the latest answer per
account and platform in `clientCapabilityReports` (sub-org id, platform,
capability names, time last seen) and does nothing else with it. A build that
sends nothing signs in as before and is recorded with no capabilities.

To read it (read-only; `--prod` for production):

```
node scripts/client-capability-adoption.mjs --prod
npx convex run --prod clientCapabilities:adoption '{"days":[7,30]}'
```

For each window it gives:

- **accounts with every platform ready**: accounts seen in the window whose
  every platform seen in it declares the capability. This is the number to
  hold the DID change to; an account with a current web build and an old phone
  build is not ready, because the phone would refuse its DID.
- **installs**: the same per account and platform, with a line per platform,
  to see whether web or a store release is the one lagging.
- **live phone sessions**: accounts holding one, and how many
  have no iOS/Android build that has reported the capability. Builds from
  before this report say nothing while they stay signed in, so they are
  missing from the windows; this count is the upper bound on them. It falls
  as those phones update.

The windows only count from the release that first carries the report, so
wait at least one full window after the web deploy and the store releases
before reading them. The threshold is the owner's call (plans/002, open
decision 4); record the numbers and the date in the P5 PR that changes DIDs.

## What Turnkey has to enforce

The root quorum bypasses policies. So the remaining power that matters is the
parent org's ability to **start** auth and recovery flows into a sub-org where
the parent picks the credential's target key:

| Path | Closed by |
| --- | --- |
| `EMAIL_AUTH` (bundle to a parent-chosen key, link template the parent controls) | sub-org feature removed (new sub-orgs: at creation; old: at the user's next OTP login, retried at each refresh check until it succeeds) and boop API user policy |
| Email recovery | same |
| Legacy `INIT_OTP_AUTH`/`OTP_AUTH`, `INIT_OTP`/`VERIFY_OTP` + `OTP_LOGIN` (plaintext code through the server) | boop API user policy; the client never sends a plaintext code |
| Parent signing with either author key, exporting them, creating users/keys/wallet accounts, root-quorum changes in a sub-org | Turnkey itself: the parent cannot stamp sub-org activities; the boop API user policy denies them as well |

## Operator runbook (not yet done)

Applying any of this to the live parent org needs Brian's OK first (risk
register R-018), because it changes who can act on users' keys. You need a
parent-org root credential: a short-lived root API key Brian creates for the
change and deletes afterwards. Never use a root key copied into an environment.

**What is live now** (Trousseau, read-only check of the Aviary Tech org,
18 Dec 2026; not re-checked here):
- Boop's Convex key ("NEW") belongs to API-only user "Boop", which is **not** in
  the root quorum (one root user, threshold 1). The same user has a second,
  unused key ("Boop 1").
- Older type-only versions of policies 1–3 are already live for that user.
  Applying this file **replaces** them; it adds the resource, action and kind
  terms and the catch-all (policy 4).
- Print's production server (aviarytech/originals-print) uses the **same
  key**. Print's server submits the same three activities (`auth/turnkey.ts`),
  so these policies don't affect it.
- There is no separate test parent org. Every environment uses the production
  parent. Because the new set only adds denies to what is live (the allow is
  unchanged), applying it can refuse more but never allow more; the risk is
  refusing one of the three allowed calls, which step 3's first check finds at
  once and which deleting the new policy undoes.

1. **Give boop and Print fresh keys on non-root API users.** Create an API-only
   user for boop and one for Print (or, at minimum, new keys on user "Boop"),
   put each key only in its production service (Convex `TURNKEY_API_PUBLIC_KEY`
   / `TURNKEY_API_PRIVATE_KEY`; Print's production service), and confirm neither user is in
   the root quorum. Keep them out of preview environments. Once both sign in
   with the new keys, delete keys "NEW" and "Boop 1". The current key was
   copied into previews (R-001), so this is not optional.
2. **Apply the policies** in `docs/turnkey/boop-api-user-policies.json` for
   each user (`CREATE_POLICY_V3`, or Dashboard → Policies), with
   `<BOOP_API_USER_ID>` replaced by that user's ID. Add the new deny policies
   first, then the allow, then delete the old live policies 1–3, so there is no
   moment with fewer denies than today.
3. **Check each one against the live API.** Record each activity ID and, for
   every refused one, its `get_policy_evaluations` result
   (`/public/v1/query/get_policy_evaluations`). A refusal on its own proves
   nothing: everything outside the allow list is refused by default. Only
   `OUTCOME_DENY_EXPLICIT` against the named policy's ID shows that policy
   works.
   - `INIT_OTP_V3`, `VERIFY_OTP_V2` and `CREATE_SUB_ORGANIZATION_V8` succeed as
     each API user (a full sign-up and sign-in on boop staging and Print), and
     no policy shows `OUTCOME_ERROR` or a deny for them.
   - `EMAIL_AUTH_V3` and `INIT_USER_EMAIL_RECOVERY_V2` targeting a test sub-org
     are refused with `OUTCOME_DENY_EXPLICIT` from policy 2. Use a test sub-org
     with a test email that **still has `EMAIL_AUTH` and `EMAIL_RECOVERY`
     enabled** (made without the `disable*` flags), so a missing feature can't
     explain the refusal. Delete it afterwards.
   - Calls matched **only** by the new terms, to show those terms work on their
     own: `INIT_OAUTH2_AUTHENTICATE` (AUTH resource; policy 2),
     `CREATE_USER_TAG` with a throwaway name (USER resource; policy 3) and
     `INIT_IMPORT_WALLET` for the API user itself (WALLET resource and IMPORT
     action; policy 3. No documented activity has the IMPORT, SIGN or EXPORT
     action on a resource policy 3 leaves out, so the action terms can't be
     isolated live; the test checks them on their own).
     Each must show `OUTCOME_DENY_EXPLICIT` from the named policy, not only from
     policy 4. These are harmless if they succeed (a tag, an import bundle for
     the API user); delete anything that is created. If Turnkey rejects a call's
     parameters before evaluating policies, record that and move on.
   - Policy 4 shows `OUTCOME_DENY_EXPLICIT` on every refused call above.
   - Policy 4 also takes away what Turnkey lets a user do to itself when no
     policy decides: its own API keys, authenticators, MFA policy,
     `RECOVER_USER` and `CREATE_READ_ONLY_SESSION`. Neither server uses these;
     rotate the API users' keys with the root key, as in step 1.
   - `CREATE_POLICY_V3` accepts every term. If one is rejected, stop: don't
     drop terms on the live org without re-running the test.
4. **Confirm the server no longer signs.** Nothing in Convex calls
   `SIGN_RAW_PAYLOAD` any more; after deploy, confirm the Turnkey activity log
   shows none from boop's API user.
5. **Existing sub-orgs** keep `EMAIL_AUTH` until their user next signs in. To
   see how many are left, list sub-org features (read-only) for boop's accounts.

`scripts/turnkey-custody.test.mjs` evaluates every condition the way Turnkey's
engine does (same-precedence `&&`/`||`, missing data, deny wins) against
Turnkey's documented activity table (`scripts/fixtures/turnkey-activities.json`,
copied 18 Dec 2026). It checks that the three calls are allowed and that every
other documented activity, and a later version of any of them, gets an
explicit deny. Refresh the fixture when Turnkey's table changes.

### Unvalidated
- That the parent API key can read a sub-org's wallets and accounts
  (`/public/v1/query/list_wallets`, `list_wallet_accounts` with the sub-org's
  `organizationId`). Turnkey documents read-only parent access, and boop's
  deleted server signer read sub-org wallets this way before failing at
  signing, but this exact call is untested against the live API.
- Every policy expression in `boop-api-user-policies.json`, against the live
  API. The test above models Turnkey's documented rules; it is not Turnkey.
  Turnkey doesn't document which org's policies it evaluates when the parent
  submits an activity aimed at a sub-org. The `get_policy_evaluations` result
  for the refused `EMAIL_AUTH_V3` in step 3 is what shows the parent's policy
  applies.
- That user "Boop" is not in the root quorum: from Trousseau's read-only check,
  not re-checked here. Re-check in step 1.
- Whether removing sub-org features through the user's own session succeeds for
  every pre-#286 sub-org (the client records a finding if it does not).
- Signing with either author key through the session (`SIGN_RAW_PAYLOAD_V2`,
  Ed25519, `HASH_FUNCTION_NOT_APPLICABLE`) and creating the assertion account
  (`CREATE_WALLET_ACCOUNTS`) have run only against a mock that signs with
  local keys, never against Turnkey. That `r || s` from Turnkey is the 64-byte
  Ed25519 signature is assumed; the client verifies it, so a wrong assumption
  fails closed (nothing is published), but it would fail.
- `VERIFY_OTP_V2` → `loginWithOtp` into a sub-org from a parent-org OTP has been
  tested only against mocks (`scripts/login-account.test.mjs`,
  `scripts/auth-provider.test.mjs`, the E2E fixture), never against Turnkey.

## Residual risk

- **Whoever serves the JS can subvert the client.** A malicious build could send
  the plaintext code, or sign whatever it likes with the session, including
  DID updates and Originals entries. This is inherent to a web client.
- **The parent org is shared with other apps** (`docs/login-account-recovery.md`).
  Their API users are not covered by boop's policies. The sub-org feature
  removals cover them for `EMAIL_AUTH` and recovery; any of them holding a
  parent root credential can change policies. These policies protect only as
  long as every parent root credential is held by the people meant to hold it.
- The client audit runs at login. Something added to the sub-org afterwards is
  found at the next login, not before.
- **A compromised backend can plant a root credential at sign-up, and the
  client does not reliably detect it.** The parent creates the sub-org and
  chooses its root user's credentials, and Turnkey policies can't constrain
  those parameters. A planted session-length API key passes the audit,
  can renew itself (STAMP_LOGIN), and can delete itself after minting a
  successor. The 60 s first-login tripwire is evaded by answering
  `/auth/verify` late or by rotating the key before the audit reads users.
  The robust check is to trace every API key in the sub-org to a STAMP_LOGIN
  chain that starts at one of the user's own OTP logins, from the sub-org's
  activity history. It isn't built: it depends on how Turnkey records
  attested logins and their stampers, which needs the live API to confirm.
  **Until it exists, the custody guarantee holds only if boop's backend is
  honest, not just at sign-up.** The backend also maps an email to its
  sub-org and returns that sub-org ID from `/auth/verify`, and the client logs
  into whatever sub-org it is given. So at any later login a compromised
  backend can create a fresh sub-org for the user's email with a planted key,
  create it early enough that the 60 s tripwire never fires, and point the
  login at it. An account that already has an author DID is partly protected:
  that DID's keys are pinned, so the swapped sub-org can't sign as it (updates
  and Originals entries fail rather than hand over control). An account with
  no author DID yet, which includes every pre-#286 account at its first login
  with this code, would get one minted from the backend's sub-org. Closing
  this needs the client to know its sub-org from something the backend
  doesn't control.
- **A compromised backend can phish the code through Turnkey's own email.**
  The allow policy permits `INIT_OTP_V3` with any parameters, and its
  `emailCustomization` (magic-link template, template ID and variables),
  sender and reply-to are the parent's to choose. A backend could send a real
  Turnkey OTP email, for any existing account, with a link or wording that
  hands the code to it; with the code it can encrypt it to its own key,
  relay `VERIFY_OTP_V2`, and log in itself. This needs the user to act on a
  misleading email, but is not limited to sign-up. A policy condition
  refusing INIT_OTP_V3 with those parameters set would close it if Turnkey's
  policy language can express it; that is unvalidated, so it isn't in the
  policy file.
- A second device signing in within 60 s of sign-up is flagged by the
  tripwire by mistake, and that device's finding would need clearing by hand.
- Another tab's login, silent refresh or sign-out (logout, boop session
  expiry, a restore finding the token expired) during this tab's
  `/auth/verify` round trip can delete this tab's pending session key: unused
  key pairs are cleared on every session write. Sign-in still succeeds,
  without a Turnkey session until the next login.
- Login, refresh and sign-out share a cross-tab lock held for at most 30 s.
  A login Turnkey answers after that still stores its session; its audit is
  then run by the next refresh check (each login marks the stored audit
  pending first), not at login.
