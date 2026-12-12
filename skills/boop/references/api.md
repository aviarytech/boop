# boop API reference for agents

Base URL: `$BOOP_API_BASE` (`https://<deployment>.convex.site`). Every request
below sends `X-API-Key: $BOOP_API_KEY`; writes also send
`Content-Type: application/json`. Ids are passed in the query string or the
body, never as path segments. The full API, including endpoints agents don't
need, is in the repo's `API.md`.

```bash
H=(-H "X-API-Key: $BOOP_API_KEY" -H 'Content-Type: application/json')
```

## Reads

| Request | Scope | Response |
|---|---|---|
| `GET /api/v1/lists` | `lists:read` | `{ "lists": [list] }`, lists you own or that are shared with you |
| `GET /api/v1/lists/items?listId=<id>` | `items:read` | `{ "list": list, "items": [item] }`; `404` if missing or not visible to you |
| `GET /api/v1/action-records?itemId=<id>` | `items:read` | `{ "records": [...] }`, newest first, at most 50 |
| `GET /api/v1/action-records?listId=<id>` | `lists:read` | the list's own records (created, renamed) |

```bash
curl -sS "$BOOP_API_BASE/api/v1/lists" "${H[@]}"
curl -sS "$BOOP_API_BASE/api/v1/lists/items?listId=<listId>" "${H[@]}"
```

A list has `_id` and `name`. An item has:

| Field | Type | Notes |
|---|---|---|
| `_id` | string | the `itemId` for writes |
| `name` | string | up to 500 characters |
| `checked` | boolean | `true` = done |
| `order` | number | lower is higher on the list; may be absent on old items |
| `priority` | `"high"` \| `"medium"` \| `"low"` | optional |
| `description` | string | optional, up to 2000 characters |
| `url` | string | optional, up to 2000 characters |
| `dueDate` | number | optional, Unix time in milliseconds |
| `createdAt`, `checkedAt`, `updatedAt` | number | Unix ms |

Items may carry other fields the app uses (tags, sub-items via `parentId`,
recurrence); leave them alone.

## Writes

All writes need `items:write`.

| Request | Body | Response |
|---|---|---|
| `POST /api/items/add` | `{ listId, name, description?, priority?, url?, dueDate? }` | `{ "itemId" }` |
| `POST /api/items/update` | `{ itemId, name?, description?, priority?, url?, dueDate?, expectedName? }` | `{ "success": true, "changed": [field] }` |
| `POST /api/items/check` | `{ itemId }` | `{ "success": true }` |
| `POST /api/items/uncheck` | `{ itemId }` | `{ "success": true }` |
| `POST /api/items/reorder` | `{ listId, itemIds }` | `{ "success": true }` |
| `POST /api/items/remove` | `{ itemId }` | `{ "success": true }` |
| `POST /api/lists/create` | `{ name }` | `{ "listId" }` |
| `POST /api/lists/delete` | `{ listId }` | `{ "success": true }` |

- **Field rules** (add and update): `name` is trimmed and at most 500
  characters; `url` must be an `http` or `https` link of at most 2000
  characters; `dueDate` is a whole number of milliseconds between the years
  2000 and 9999 (seconds or nanoseconds are refused); `description` is at most
  2000 characters on add and 50000 on update.
- **add**: the new item goes to the top of the list. An empty `description` or
  `url` is the same as leaving it out.
- **update**: send only the fields to change, at least one. `null` (or `""` for
  `description` and `url`) clears `description`, `priority`, `url` or `dueDate`;
  `name` can't be cleared. `changed` lists the fields whose value actually
  changed; if it's empty, nothing was written. A key without `items:read` gets
  `{ "success": true }` with no `changed`. Check and uncheck have their own
  endpoints.
- **update with `expectedName`**: applies only if the item's name is still
  `expectedName`; otherwise `409` and nothing is written. Use it to claim an
  item. Needs `items:read` as well as `items:write`.
- **reorder**: `itemIds` sets the order top to bottom (`order` 0, 1, 2 …). Send
  every item in the list in the order you want: items you leave out keep their
  old `order` and can end up interleaved.
- **remove** and **lists/delete** are permanent. Only use them when the person
  asked for exactly that.

```bash
curl -sS -X POST "$BOOP_API_BASE/api/items/add" "${H[@]}" \
  -d '{"listId":"<listId>","name":"Add rate limit to item edits","priority":"medium","description":"Found while fixing #123: …"}'
# → {"itemId":"…"}

curl -sS -X POST "$BOOP_API_BASE/api/items/update" "${H[@]}" \
  -d '{"itemId":"<itemId>","name":"In review · Add rate limit to item edits","url":"https://github.com/org/repo/pull/124"}'
# → {"success":true,"changed":["name","url"]}

curl -sS -X POST "$BOOP_API_BASE/api/items/check" "${H[@]}" -d '{"itemId":"<itemId>"}'
# → {"success":true}
```

## Who did what

Adding, editing, checking and unchecking an item, and creating or renaming a
list, each write an action record naming the account that owns the key. An
edit's record has the new values in `after` and the old ones in
`attested.before`. Records written with an API key are unsigned: only the
person's own device holds their signing key. Read them with
`GET /api/v1/action-records?itemId=<id>`.

Edits made in the app itself are not recorded this way, so the records are not
a complete history. They do keep every old value an API edit replaced:
clearing a field doesn't remove what was in it.

## Errors

Every error is JSON with an `error` field.

| Status | Body | Means | Do |
|---|---|---|---|
| `400` | `{ "error": "…" }` | the request is malformed | fix the body per `error`; don't resend it unchanged |
| `401` | `{ "error": "Authentication required" }` (or similar) | key missing, wrong or revoked | stop; ask the person for a working key |
| `403` | `{ "error": "Not authorized", "code": "missing_scope", "requiredScope": "items:write" }` | the key lacks that scope | ask the person for a key with `requiredScope` |
| `403` | `{ "error": "Not authorized" }` | that list or item doesn't exist or isn't yours to use (boop doesn't say which) | check the id came from a read; don't guess other ids |
| `404` | `{ "error": "List not found" }` | from `GET /api/v1/lists/items` only: same as the plain `403` | as above |
| `409` | `{ "error": "Item has changed", "code": "conflict" }` | from update with `expectedName`: the name no longer matches | re-read the item; someone else may have claimed it |
| `5xx` | `{ "error": "…" }` | server problem, or on some endpoints an id that isn't a boop id | use only ids from a read; retry once after a pause, then report it |

Scopes are checked before anything is looked up, so a `missing_scope` answer
says nothing about whether the list or item exists.

## Keys

Key management takes a signed-in person's session token, never an API key.
People normally use **Settings → API keys** in the app instead.

| Request | Body | Response |
|---|---|---|
| `POST /api/v1/keys` | `{ label, scopes? }` | `{ "id", "key", "prefix" }`; `key` is shown only here |
| `GET /api/v1/keys` | | `{ "keys": [{ id, prefix, label, scopes, createdAt }] }` |
| `DELETE /api/v1/keys?keyId=<id>` | | `{ "success": true }` |

All three take `Authorization: Bearer <session token>`. `scopes` defaults to
all three.
