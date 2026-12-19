# boop Agent API

REST API for programmatic access to boop lists and items. Designed for agents, scripts, and integrations to interact without using a browser.

Agents with a shell can use the [boop Agent Skill](skills/boop/SKILL.md), which
wraps the task loop and list conventions over the endpoints below.

## Base URL

```
https://<convex-deployment>.convex.site
```

## Authentication

Two auth modes are supported:

**JWT session** (for interactive/browser use) via the `Authorization` header:

```
Authorization: Bearer <your-jwt-token>
```

To obtain a JWT token, use the standard auth flow:
1. `POST /auth/initiate` with `{ "email": "your@email.com" }`
2. `POST /auth/verify` with `{ "sessionId": "...", "encryptedOtpBundle": "..." }`: the emailed
   code encrypted to Turnkey's enclave with your session key (`encryptOtpCodeToBundle` from
   `@turnkey/crypto`, using `otpEncryptionTargetBundle` from step 1). A plaintext `code` is
   refused with `426`; see [docs/turnkey-custody.md](docs/turnkey-custody.md)
3. Use the returned `token` in subsequent requests

**API key** (for unattended agents) via the `X-API-Key` header:

```
X-API-Key: pa_live_...
```

API keys are long-lived credentials scoped to specific actions. Mint one with a
JWT session (see [Agent API v1](#agent-api-v1)). When an `X-API-Key` header is
present it takes precedence over the `Authorization` header. Keys carry scopes
(`lists:read`, `items:read`, `items:write`, `lists:write`). A request missing the required
scope returns `403`. JWT sessions have full access.

The authenticated-boundary cutover distinguishes `401` (missing, invalid, expired,
or revoked credentials) from `403` (valid credentials without the required scope
or resource access). API-key consumers that previously treated every denial as
`401` must handle both. Missing and inaccessible resources behind the HTTP write boundary return the
same `403` response to avoid disclosing private resource existence.

## Endpoints

### GitHub board webhook

`POST /api/github/webhook` accepts JSON from GitHub repository webhooks.
Configure `GITHUB_WEBHOOK_LIST_ID` with the target board's list ID and
`GITHUB_WEBHOOK_SECRET` with a dedicated random secret in Convex. Use the same
secret in the GitHub webhook settings, keep SSL verification on, and select
`pull_request`, `pull_request_review`, `issue_comment`,
`pull_request_review_comment` and `issues`. The allowed repositories under
`aviarytech` are `1keep`, `originals.build`, `originals-print`, `boop`,
`didwebvh`, `cipps`, `hub`, `aviary.tech`, `i.am` and `originals-spec`.
All senders count. Only connect repositories whose titles, review text and
comments can be shared with everyone on the board.

The endpoint uses [GitHub's signature scheme](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).
It verifies `X-Hub-Signature-256` over the original body bytes using HMAC-SHA256
before parsing. A session or API key cannot replace the signature. It requires
`X-GitHub-Event` and `X-GitHub-Delivery`. The delivery ID and SHA-256 body digest
are stored with the board changes in one transaction. Either match suppresses
a repeat. No webhook payload is stored in the receipt.

Only top-level cards on the board are matched, including completed ones. A card
belongs to a PR or issue when its URL is that GitHub link; a link in a
description never counts, so a card can mention a follow-up or the PR it
replaces safely. When several cards carry the link, cards people or agents made
win over cards GitHub filed, then open cards win over done ones. If more than
one is still left, none of them changes and each gets the event's comment with a
note to keep the link on one card. A card with no GitHub link also matches by
`#N` in its name when it carries the repository's tag and it is the only such
card. That fallback is off for a tag two repositories share.

Each repository files under one board tag, matched without regard to case:

| Repository | Tag |
|---|---|
| `1keep` | `1Keep` |
| `originals.build`, `originals-spec` | `Originals` |
| `originals-print` | `Print` |
| `boop` | `Boop` |
| `cipps` | `CIPPS` |
| `hub` | `Hub` |
| `aviary.tech`, `didwebvh`, `i.am` | same as the name |

| GitHub event | Board effect |
|---|---|
| PR or issue opened | After 10 minutes, if no card links it yet, create one with URL and repo tag in `in-review` for a PR or `planning` for an issue. This leaves time for an agent to link its own card. Skip PR creation for bodies containing `Generated with [Claude Code]` or `Co-Authored-By: Claude`. |
| PR merged or closed without merging | Comment and check off a merge. Comment and move an unmerged closure to `held`. |
| PR reopened | Comment, uncheck and move to `in-review`. |
| Review approved | Comment. Move only from `in-review` to `other` (Ready to merge). |
| Changes requested | Comment with up to 600 characters of review text and move to `in-progress`. |
| New issue, PR conversation, inline or review summary comment | Add up to 600 characters and the GitHub permalink. |
| Issue closed or reopened | Comment and check or uncheck in place. |

Only a reopen can move a completed card. A late review or closure on a
merged PR adds a comment and leaves the card in place.

During the ten-minute wait, Boop queues mapped changes for that board and
GitHub URL in delivery order. If someone links a card, the next update or
the timer applies those changes to it. Otherwise the timer files the card
and applies the changes, including comments, reviews, merges and closures.
Boop removes each queued change as it applies it. Without a matching card
or a pending opening, events are ignored.

Every move, check, uncheck and creation writes an unsigned action record like a
person's edit, with author `boop:system:github`, credential
`{ "kind": "webhook", "id": "github" }`, and the board owner as the account.

Comments use the system author `GitHub`, name the sender and never fire the
owner reply webhook. New commits (`synchronize`) and other unmapped events are silent.

A signed ping, successful delivery, duplicate or ignored event returns `204`.
Missing or invalid signatures return `401`. Malformed JSON or missing event or
delivery headers return `400` after authentication. Check configuration or
storage on a `5xx` and redeliver from GitHub after correcting it. To verify setup,
check a ping and then a comment on a linked test card. Redelivering that comment
should leave exactly one copy.

### Lists

#### Get All Lists
```
GET /api/agent/lists
```

Returns all lists the authenticated user has access to.

**Response:**
```json
{
  "lists": [
    {
      "_id": "abc123...",
      "name": "Shopping List",
      "ownerDid": "did:webvh:...",
      "createdAt": 1704067200000,
      "role": "owner"
    }
  ]
}
```

#### Get List with Items
```
GET /api/agent/lists/:listId
GET /api/agent/lists/:listId/items
```

Returns a list and all its items.

**Response:**
```json
{
  "list": {
    "_id": "abc123...",
    "name": "Shopping List",
    "ownerDid": "did:webvh:...",
    "createdAt": 1704067200000,
    "assetDid": "did:peer:..."
  },
  "items": [
    {
      "_id": "item123...",
      "name": "Milk",
      "checked": false,
      "createdByDid": "did:webvh:...",
      "createdAt": 1704067200000,
      "order": 0,
      "description": "2% organic",
      "priority": "high"
    }
  ],
  "role": "owner"
}
```

#### Add Item to List
```
POST /api/agent/lists/:listId/items
Content-Type: application/json

{
  "name": "Buy groceries",
  "description": "From Whole Foods",
  "priority": "high",
  "dueDate": 1704153600000,
  "url": "https://example.com"
}
```

**Response (201 Created):**
```json
{
  "itemId": "item456...",
  "item": {
    "_id": "item456...",
    "name": "Buy groceries",
    "checked": false,
    "createdByDid": "did:webvh:...",
    "description": "From Whole Foods",
    "priority": "high",
    "dueDate": 1704153600000,
    "url": "https://example.com"
  }
}
```

### Items

#### Update Item
```
PATCH /api/agent/items/:itemId
Content-Type: application/json

{
  "checked": true,
  "name": "Updated name",
  "description": "Updated description",
  "priority": "medium",
  "dueDate": 1704240000000,
  "url": "https://new-url.com"
}
```

All fields are optional. To clear a field, set it to `null`:
```json
{
  "priority": null,
  "dueDate": null
}
```

**Response:**
```json
{
  "success": true,
  "item": {
    "_id": "item123...",
    "name": "Updated name",
    "checked": true,
    ...
  }
}
```

#### Delete Item
```
DELETE /api/agent/items/:itemId
```

**Response:**
```json
{
  "success": true
}
```

## Field Reference

### Item Fields

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Item title (required for creation) |
| `description` | string | Optional notes/details |
| `checked` | boolean | Whether the item is complete |
| `priority` | "high" \| "medium" \| "low" | Priority level |
| `dueDate` | number | Unix timestamp in milliseconds |
| `url` | string | Link to PR, URL, or reference |
| `order` | number | Position in list (lower = higher) |
| `createdByDid` | string | DID of user who created the item |
| `checkedByDid` | string | DID of user who checked the item |
| `createdAt` | number | Creation timestamp |
| `checkedAt` | number | When item was checked |

### Roles

| Role | Permissions |
|------|-------------|
| `owner` | Full access (read, write, delete, share) |
| `editor` | Read and write access |
| `viewer` | Read-only access |

## Agent API v1

Endpoints for unattended agents: mint API keys (JWT-only), then read and write
boop lists using either a JWT session or an `X-API-Key`.

> Note: the Convex router has no `:param` path segments, so identifiers are
> passed as query parameters (`?keyId=`, `?listId=`) rather than path segments.

### API Keys (JWT only)

Key management always requires a JWT session — you cannot mint or revoke a key
with a key.

Signed-in people can do the same in the app: **Settings → API keys**
(`/d?settings=api-keys`) creates a key (label and scopes, shown once with a copy
button), lists keys by label, prefix and creation date, and revokes them. It
calls these endpoints with the session's JWT.

- `POST /api/v1/keys` — create a key.
  - body: `{ "label": "CI Agent", "scopes": ["lists:read","items:read","items:write"] }`
  - Omitting `scopes` now creates a read-only key with `["lists:read","items:read"]`.
    Specify each write scope explicitly. An empty array, a non-array or an array
    with no recognized scope returns 400. Unknown scopes and `*` are discarded.
  - response: `{ "id": "...", "key": "pa_live_...", "prefix": "pa_live_..." }`
  - The raw `key` is returned **once** and never stored — save it immediately.
- `GET /api/v1/keys` — list your active keys.
  - response: `{ "keys": [{ "id", "prefix", "label", "scopes", "createdAt" }] }` (never the hash or raw key)
- `DELETE /api/v1/keys?keyId=<id>` — revoke a key you own.
  - response: `{ "success": true }`

### Reads (JWT or `X-API-Key`)

- `GET /api/v1/lists` — list the caller's lists (`lists:read`).
  - response: `{ "lists": [...] }`
- `GET /api/v1/items?itemId=<id>` requires `items:read` and returns `{ "item": ... }`.
  The card has the same fields as a list entry. Missing and inaccessible cards both return 404.
- `GET /api/v1/lists/items?listId=<id>` — get a list and its items (`items:read`).
  - response: `{ "list": {...}, "columns": [{ "id", "name", "emoji", "order" }], "hasOwnColumns": bool, "isBoard": bool, "tags": [{ "name", "color" }], "items": [...] }`
  - `columns` is the list's Board column set in display order, `"other"` (No
    column) last; until the list has its own set it is boop's built-in grocery
    set and `hasOwnColumns` is `false`. Each top-level item carries `column`:
    its column id, or `"other"` when it has none or its column was deleted; a
    sub-item's is `null`, since the Board shows top-level items only.
  - `isBoard` is `true` when the list is a board: it was set up as one (by
    any editor, in the app or with `POST /api/lists/board/setup`; stored as
    `boardSetUpAt` on the list) and has its own columns. Switching the view to
    List or Categorized doesn't change it. A board set up before
    `boardSetUpAt` existed counts while its owner's saved view is Board. This is the signal for "columns mean
    status here". `hasOwnColumns` alone is not: editing a grocery list's aisles
    in the app gives it its own set too.
  - `tags` is the list's whole tag set, by name (as the Board's chips), each with its hex
    `color`. Each item's `tags` is its tag **names** (`["1Keep"]`), in the
    order they were added; `[]` when it has none. The read used to return tag
    ids there; names are what add and update accept.
- `GET /api/v1/action-records?itemId=<id>` — action records for an item (`items:read`).
- `GET /api/v1/action-records?listId=<id>` — a list's own records, e.g. created/renamed (`lists:read`).
  - response: `{ "records": [...] }`, newest first, at most 50. Each record carries the exact
    signed `payload`, its `digest`, boop's unsigned `attested` context, `status`
    (`signed` | `failed` | `unsigned` | `pending`) and, when signed, `signature`,
    `publicKeyMultibase`, `verificationMethod` (`<author did:webvh>#orig-1`) and `signedAt`. See
    [action records](docs/action-records.md) for the payload and how to verify it independently
    against the author's did:webvh.

### Writes (JWT or `X-API-Key`)

Choose the write permission for the resource the agent manages. The two
permissions are independent. Neither grants a read scope or changes the
account's access to a list.

- `lists:write` covers `POST /api/lists/create`, `POST /api/lists/delete` (owner only)
  and `POST /api/lists/board/setup` (owner or editor).
- `items:write` covers `POST /api/items/add`, `POST /api/items/update`, `POST /api/items/check`,
  `POST /api/items/uncheck`, `POST /api/items/remove`, `POST /api/items/reorder`

**Upgrading existing agents.** Existing keys keep their stored scopes.
Keys with `items:write` can still work on cards, including moving them between
existing columns. They now get 403 with `requiredScope: "lists:write"` on list
writes. For an agent that manages lists, create a replacement key with
`lists:write` and the other scopes it needs, switch the agent over and revoke
the old key. Scripts that omit `scopes` when creating keys must now request
any writes they need.

Agents can [post a comment or report progress](docs/agent-comments.md#report-progress)
with `POST /api/comments/add` or `POST /api/items/progress`. Progress
requires an agent key with `items:write` and creates its own comment.

`POST /api/items/add` takes `{ listId, name }` and, optionally, `description`
(up to 2000 characters), `priority` (`"high"`, `"medium"` or `"low"`), `url`
(an `http` or `https` link, up to 2000 characters) and `dueDate` (a whole Unix
time in milliseconds between the years 2000 and 9999), `column` (a Board
column id from the read's `columns`), and `tags` (an array of tag names, see
[Tags](#tags-by-name)). Names are trimmed (at most 500
characters), and an empty `description` or `url` is left out. It returns
`{ itemId }`. A malformed field, or a column the list doesn't have, is refused
with `400` and nothing is written. Sub-items take no `column` (`400`) on add
or update, and no `expectedColumn`: the read gives them `column: null`.

Both reads include `columnEnteredAt` (server time in Unix milliseconds),
`columnEnteredAtEstimated` and `needsBrianTo`. For a legacy card, the timestamp
is the last known update or creation time and the flag is true. It gives a
lower bound on time in this column. Reordering and edits preserve that time.
Sub-items have null for the time and request. Missing requests are null.

On add or update, send `needsBrianTo` with the destination column ID
(`waiting-on-me` or `waiting-on-brian`). Use one non-empty line up to 240
characters, without the label. For example, post this to `/api/items/update`.

```json
{ "itemId": "...", "column": "waiting-on-me", "needsBrianTo": "Pick a launch date." }
```

Updating just the text requires read access as well as write access. Set it
to null on update to clear it. Moving out or completing the card clears it.

`POST /api/items/update` edits an item's details:

```json
{ "itemId": "...", "name": "New name", "description": "...", "priority": "low", "url": "https://...", "dueDate": 1704240000000, "column": "in-review", "tags": ["1Keep"], "expectedName": "Old name", "expectedColumn": "in-progress" }
```

Pass only the fields to change, with the same rules as add (descriptions may be
up to 50000 characters here, as in the app's editor); `null` clears
`description`, `priority`, `url` or `dueDate` (an empty string clears
`description` or `url` too). The response is
`{ "success": true, "changed": ["name", "priority"] }`, naming the fields whose
value actually changed; a key without `items:read` gets `{ "success": true }`
only, so it can't test guesses against stored values.

`column` moves the card to that Board column; `null` (or `"other"`) moves it
to No column. It takes a column **id**, not a name: ids are unique and survive
a rename, and the read returns both. A column the list doesn't have is
`400 { "error": "Unknown column …", "code": "column" }` and nothing is written.
A move is compared as the Board shows it (no column, a deleted column and
`"other"` are the same place) and recorded like any other field.

#### Tags by name

`tags` on add and update labels a card, typically with its project
(`"Originals Print"`, `"1Keep"`, `"Boop"`), and the Board filters by tag.

- Tags belong to **one list**. A name is matched against that list's tags
  ignoring case and surrounding spaces, and the stored spelling wins
  (`"1keep"` files the card under an existing `"1Keep"`).
- A name the list doesn't have yet **creates** the tag on that list, with the
  next colour in boop's palette. Nothing is shared across lists: the same name
  on two lists is two tags. Creating needs what tagging needs: `items:write`
  and edit access to the list.
- At most 10 tags per item; duplicates (ignoring case) collapse. A **new** name
  is at most 40 characters (an emoji counts as one) with no control or
  invisible formatting characters (emoji keep their joiners and flag tags). A
  name the list already has is accepted as stored, so sending the read's tags
  back always works. A list holds at most 50 tags: a new name past that is
  refused, while names the list already has keep working. The app's own tag
  editor keeps the same name rule and caps, and refuses to create or rename a
  tag to a name another tag on the list already has, so a list never holds
  both `"Print"` and `"print"`. Names match ignoring case, surrounding spaces,
  repeated or non-breaking spaces, and Unicode compatibility forms (NFKC: an
  accent typed separately, full-width letters); `"Straße"` and `"STRASSE"`
  stay two names. (Lists made before this rule may
  still hold such a pair; the API files a name under the older of the two.)
- Every tag refusal is `400 { "error": "...", "code": "tag" }` and writes
  nothing. A key that can write but not read can still tell whether a name
  already exists on the list, at any tag count and in any case: the tag
  editor's create refuses a name the list has (without echoing its stored
  spelling), and near the cap the API accepts it rather than refusing. A wrong
  guess creates the tag.
- On update, `tags` **replaces** the item's whole tag set; `[]` or `null`
  clears it (the tags stay on the list). To add one tag, send the item's
  current `tags` from the read plus the new name. The same set in another
  order or case is no change. A change is recorded in the item's action
  record as `tags`, by name.

`expectedName` and `expectedColumn` make the edit conditional: it applies only
if the item's name / column id is still that value, otherwise
`409 { "error": "Item has changed", "code": "conflict" }` and nothing is
written. Agents claim an item this way (see the
[skill](skills/boop/references/conventions.md)). Both need `items:read` too.

`POST /api/lists/board/setup` turns a list into a Board, with the same rules as
the app's "Set up board" card:

```json
{ "listId": "...", "columns": [{ "name": "Planned", "emoji": "🗓️" }, { "name": "In progress", "emoji": "🛠️" }] }
```

1 to 20 columns; names are trimmed, unique (ignoring case), at most 40
characters, and `"Other"` is reserved; `emoji` is optional. Open top-level items
with no column are filed into the first column; an item already in an aisle
keeps it and that aisle stays as a column after the new ones. The list's view
becomes Board when the caller owns it. Any editor may call it. It is refused
with `400 { "code": "column" }` on a note and on a list that already has its
own columns, so it never overwrites columns someone has edited. Response:
`{ "columns": [{ "id", "name", "emoji", "order" }], "filed": n, "kept": n, "isBoard": bool }`,
the whole set after setup. Keys without `items:read` receive only
`{ "isBoard": true }` to keep item counts and existing aisles private. The list is a board
whoever set it up, even though only the owner's view switches to Board.

An `itemId` that is malformed or belongs to another table gets the same `403`
as a missing item. Each call that changes something writes one
`item.updated` [action record](docs/action-records.md) with the new values in
`after` and the previous ones in `attested.before`; a call that changes nothing
writes nothing. The old values stay in that record, so clearing a field through
the API does not erase what it held until the item is removed. Checking and
unchecking stay on `/api/items/check` and `/api/items/uncheck`.

Writes made via an API key are authorized by the key's owner account. Creating,
completing, reopening and editing items and creating or renaming lists each write an
[action record](docs/action-records.md) naming that account, with the API key
row attested. Records written through an API key are unsigned: only the author's
own device, through its Turnkey session, holds the signing key. A
caller-supplied DID or a key's `agentDid` never establishes who acted.

### Scopes

- `lists:read` — read lists and notes
- `items:read` — read items
- `items:write` — add, edit, move and delete items, tag them and post comments
- `lists:write` — create, edit and delete lists and notes, configure boards and
  categories, manage list templates and submit signed list Originals. Deleting
  a list also removes its items. Setting up a board can file existing items.
  Saving items to a template also requires `items:read`. Creating a list with
  items from a template requires both write scopes. Editing a note body or
  making an existing template public also requires `lists:read`.

## Error Responses

All errors return JSON with an `error` field:

```json
{
  "error": "Error message here"
}
```

| Status | Description |
|--------|-------------|
| 400 | Bad request (missing/invalid parameters) |
| 401 | Unauthorized (missing, invalid, expired or revoked token or key) |
| 403 | Forbidden (valid credentials without the required scope or resource access) |
| 404 | Not found |
| 405 | Method not allowed |
| 409 | Conflict (`POST /api/items/update` with an `expectedName` or `expectedColumn` that no longer matches) |
| 500 | Server error |

A `403` caused by an API key missing a scope names it, so an agent can say
which key to mint:

```json
{ "error": "Not authorized", "code": "missing_scope", "requiredScope": "items:write" }
```

Scopes are checked before any resource is read, so this reveals nothing about
whether a list or item exists. Every other `403` is `{ "error": "Not authorized" }`,
the same for a missing resource and one the caller may not use.

## Examples

### cURL

```bash
# Get all lists
curl -H "Authorization: Bearer $TOKEN" \
  https://your-deployment.convex.site/api/agent/lists

# Get a specific list with items
curl -H "Authorization: Bearer $TOKEN" \
  https://your-deployment.convex.site/api/agent/lists/abc123xyz

# Add an item
curl -X POST \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "New task", "priority": "high"}' \
  https://your-deployment.convex.site/api/agent/lists/abc123xyz/items

# Check off an item
curl -X PATCH \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"checked": true}' \
  https://your-deployment.convex.site/api/agent/items/item123xyz

# Delete an item
curl -X DELETE \
  -H "Authorization: Bearer $TOKEN" \
  https://your-deployment.convex.site/api/agent/items/item123xyz
```

### JavaScript/TypeScript

```typescript
const BASE_URL = "https://your-deployment.convex.site";
const TOKEN = "your-jwt-token";

// Get all lists
const lists = await fetch(`${BASE_URL}/api/agent/lists`, {
  headers: { Authorization: `Bearer ${TOKEN}` }
}).then(r => r.json());

// Add an item
const newItem = await fetch(`${BASE_URL}/api/agent/lists/${listId}/items`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${TOKEN}`,
    "Content-Type": "application/json"
  },
  body: JSON.stringify({ name: "New task", priority: "high" })
}).then(r => r.json());

// Check off an item
await fetch(`${BASE_URL}/api/agent/items/${itemId}`, {
  method: "PATCH",
  headers: {
    Authorization: `Bearer ${TOKEN}`,
    "Content-Type": "application/json"
  },
  body: JSON.stringify({ checked: true })
});
```

### Direct Convex clients

Authenticated direct operations require `authToken` (the JWT from login) or an appropriately scoped `apiKey`. Browser/native clients first call `actorSession.establish({ authToken })` so logout and expiry invalidate reactive subscriptions. HTTP clients continue sending Bearer/cookie JWT or `X-API-Key`; the HTTP adapter establishes existing valid sessions automatically.

Do not supply acting DIDs. Ownership, attribution and legacy-account access are resolved from authenticated server records. Old optional identity fields are compatibility checks only and never grant access. Anonymous access is limited to explicitly public resources with active publications; shared writes require authentication and ownership or an accepted editor grant, intersected with API-key scopes. Public links and bookmarks grant reading only. See [sharing compatibility](docs/sharing-publication.md) for the owner invitation path and publication/revocation behavior.

See [authentication rollout](docs/authentication-rollout.md) for the required deployed-version confirmation and coordinated client/backend cutover.

### Bitcoin list anchors

Only the owner can request a Signet anchor with `bitcoinAnchors.anchorListState({ listId })`.
An API key needs `lists:write` for the anchor record and `items:read` to compute the
snapshot. The action currently records a pending request or simulates an inscription
in development. It sends no Bitcoin transaction.

`bitcoinAnchors.verifyAnchorState({ anchorId })` (scope `items:read`) returns:

- `recordValid`: the anchor is a genuine record written by this server: inscribed or confirmed, a real 64-hex txid, the current snapshot format, and a stored snapshot whose SHA-256 is `anchoredHash`. It does not check the transaction on chain.
- `stateChanged`: the list no longer matches what was anchored, or the anchor has no trustworthy snapshot to compare with.
- `valid`: the anchor proves the list as it is now, i.e. `recordValid && !stateChanged`. `valid: true` never comes with `stateChanged: true`.
- `simulated`, `legacy`, `snapshotMatches`, `currentHash`, `anchoredHash`: the details behind those.

**Changed in #321:** `valid` used to stay `true` after the list changed. Callers that want "this anchor record is genuine", whatever the list looks like now, should read `recordValid`.

### Assignments

Board owners can add bots by name under **Assignee → Manage bots** on a card.
The roster is visible to list readers, including readers of published lists.
Bots are labels with no account or access. The owner can remove an unused bot
after unassigning it from all cards.

Read `list.boardBots` (default `[]`) from `GET /api/v1/lists/items?listId=…`.
Each entry has `name` and `assigneeDid`. Pass the returned `assigneeDid` unchanged
to assign or unassign alongside people. The `boop:bot:` prefix is reserved.
Adding an unknown or different board’s bot returns 403.

Multiple assignees are supported. Existing endpoints retain their shapes:

- `POST /api/assignees/assign` — `{ itemId, assigneeDid }` adds one membership.
- `POST /api/assignees/unassign` — `{ itemId, assigneeDid }` removes that membership.
- `POST /api/assignees/list` — `{ itemId }` returns `{ assignees: [...] }`.

Writes require `items:write`; reads require `items:read` and the existing resource
access checks. Assigning a DID does not grant list access. Arbitrary external
assignee DIDs remain valid; repeated assign/unassign calls are idempotent.

Item reads (including `/api/v1/lists/items`) now include `assigneeDids`, the full
sorted unique membership set. `assigneeDid` remains the legacy primary field.
Direct authenticated `items.addItem`/`items.updateItem` also accept
`assigneeDids: string[]`; `[]` clears all and omission leaves membership unchanged.
Legacy scalar edits replace/clear only the primary and preserve other assignees.

See [assignment reconciliation](docs/assignment-reconciliation.md) for the
lossless union/conflict policy, inferred pre-migration row shape, bounded internal
migration, history semantics and release validation requirements.


Explorer collaborator counts use distinct DIDs from authoritative assignment rows.
Before legacy reconciliation/cleanup they retain baseline behavior: scalar-only
memberships are omitted and old orphan rows may count. Item/API reads continue
exposing the full live union. The [mandatory release gate](docs/assignment-reconciliation.md#mandatory-backend-first-release-and-reconciliation-gate)
requires deploying the compatible Convex backend first, reconciling the entire
target dataset and cleaning all legacy orphans, verifying completeness with no
unresolved exclusions, then releasing the matching frontend/native clients.
Railway and Convex deployment ordering must be controlled by the release owner.
This PR does not run or certify deployment, migration or convergence.
