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
| `GET /api/v1/items?itemId=<id>` | `items:read` | `{ "item": item }`, 404 if missing or private |
| `GET /api/v1/lists/items?listId=<id>` | `items:read` | `{ "list": list, "columns": [column], "hasOwnColumns": bool, "isBoard": bool, "tags": [{ "name", "color" }], "items": [item] }`; `404` if missing or not visible to you |
| `GET /api/v1/action-records?itemId=<id>` | `items:read` | `{ "records": [...] }`, newest first, at most 50 |
| `GET /api/v1/action-records?listId=<id>` | `lists:read` | the list's own records (created, renamed) |

```bash
curl -sS "$BOOP_API_BASE/api/v1/lists" "${H[@]}"
curl -sS "$BOOP_API_BASE/api/v1/lists/items?listId=<listId>" "${H[@]}"
```

A list has `_id` and `name`. `columns` are the list's Board columns in display
order, `"other"` ("No column") always last:

| Field | Type | Notes |
|---|---|---|
| `id` | string | what `column` takes on add and update; survives a rename |
| `name` | string | what the board shows |
| `emoji` | string | may be empty |
| `order` | number | 0, 1, 2 … left to right |

`isBoard` is `true` when the list is a board: it was set up as one (by anyone,
through the app or `POST /api/lists/board/setup`). Switching the list's view to
List or Categorized in the app doesn't change it; the cards stay in their
columns. Use `column` for status only when `isBoard` is `true`; on
any other list, columns are grocery aisles or unused, so use name prefixes
(see [conventions](conventions.md)).

`hasOwnColumns` is `true` once the list has its own column set. That is not
the same as a board: editing a grocery list's aisles in the app gives it its
own set too. While it is `false`, `POST /api/lists/board/setup` can set the
list up.

`tags` is the list's tag set (`name`, hex `color`), oldest first. Reuse these
names before inventing new ones.

An item has:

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
| `columnEnteredAt` | number or null | Unix ms when this card entered the column, null for sub-items |
| `columnEnteredAtEstimated` | boolean | true for a legacy lower bound based on updatedAt or createdAt |
| `needsBrianTo` | string or null | what Brian needs to do on a waiting card |
| `column` | string \| null | the column id the card sits in; `"other"` when it has none (or its column was deleted); `null` on a sub-item (the board shows top-level items only) |
| `tags` | string[] | the item's tag **names** (`["1Keep"]`); `[]` when none |
| `createdAt`, `checkedAt`, `updatedAt` | number | Unix ms |

Items may carry other fields the app uses (sub-items via `parentId`,
recurrence); leave them alone.

## Writes

The item requests below need `items:write`. The three list requests
(create, delete and board setup) need `lists:write`. Deleting a list requires
ownership. Setting up a board requires edit access.

| Request | Body | Response |
|---|---|---|
| `POST /api/items/add` | `{ listId, name, description?, priority?, url?, dueDate?, column?, needsBrianTo?, tags? }` | `{ "itemId" }` |
| `POST /api/items/update` | `{ itemId, name?, description?, priority?, url?, dueDate?, column?, needsBrianTo?, tags?, expectedName?, expectedColumn? }` | `{ "success": true, "changed": [field] }` |
| `POST /api/items/check` | `{ itemId }` | `{ "success": true }` |
| `POST /api/items/uncheck` | `{ itemId }` | `{ "success": true }` |
| `POST /api/items/reorder` | `{ listId, itemIds }` | `{ "success": true }` |
| `POST /api/items/remove` | `{ itemId }` | `{ "success": true }` |
| `POST /api/lists/create` | `{ name }` | `{ "listId" }` |
| `POST /api/lists/delete` | `{ listId }` | `{ "success": true }` |
| `POST /api/lists/board/setup` | `{ listId, columns: [{ name, emoji? }] }` | `{ "columns": [column], "filed": n, "kept": n, "isBoard": bool }` |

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
- **`needsBrianTo`** (add or update) takes one line up to 240 characters.
  Send the action without its label alongside `column` set to `waiting-on-me`
  or `waiting-on-brian`. Clear with null on update. Moving out clears it.
  Sending the text alone needs read and write access.
- **`column`** (add and update): a column **id** from the read's `columns`,
  not its name: ids don't change when someone renames a column. On update,
  `null` (or `"other"`) moves the card to No column. A column the list doesn't
  have is `400` with `"code":"column"`, and nothing is written. So is any
  `column` or `expectedColumn` on a sub-item (the read gives it `column:
  null`): the board shows top-level items only. A move is
  recorded like any other field (`changed` includes `"column"`); moving a card
  to the column it is already in changes nothing. The card keeps its `order`.
- **`tags`** (add and update): an array of tag **names**, at most 10, each up
  to 40 characters for a new name, no control or invisible characters (names
  from the read are always accepted). Tags belong to one list. A name matches the list's tag
  ignoring case (the stored spelling wins); a name the list doesn't have
  creates that tag on the list. On update `tags` **replaces** the whole set
  (`[]` or `null` clears): to add one, send the item's current `tags` plus the
  new name. The same set in another order or case changes nothing. A change
  is recorded (`changed` includes `"tags"`). A list holds at most 50 tags. Any
  tag refusal (a bad name, too many, a new name past 50) is `400` with
  `"code":"tag"`.
- **update with `expectedName` / `expectedColumn`**: applies only if the item's
  name / column id is still that value; otherwise `409` and nothing is written.
  Use `expectedColumn` to claim a card on a board, `expectedName` on a list
  without columns. Needs `items:read` as well as `items:write`.
- **board setup**: gives the list these columns, in this order (1–20, names up
  to 40 characters, unique; `"Other"` is reserved), and makes Board the list's
  view when you own it. Open top-level items with no column go to the first
  column (`filed`); items already in an aisle keep it, and that aisle stays as a
  column after yours (`kept`). Refused with `400` `"code":"column"` once the
  list has its own columns, so it never overwrites columns someone edited.
  Also refused on a note. Any editor may call it, and the list is a board
  (`isBoard: true`) straight away. Response `columns` is the whole set after
  setup. Without `items:read`, the response is only `{ "isBoard": true }`.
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

curl -sS -X POST "$BOOP_API_BASE/api/lists/board/setup" "${H[@]}" \
  -d '{"listId":"<listId>","columns":[{"name":"Planned","emoji":"🗓️"},{"name":"In progress","emoji":"🛠️"},{"name":"In review","emoji":"🔍"}]}'
# → {"filed":4,"kept":0,"isBoard":true,"columns":[{"id":"planned","name":"Planned","emoji":"🗓️","order":0},…,{"id":"other","name":"Other","emoji":"🛒","order":3}]}

curl -sS -X POST "$BOOP_API_BASE/api/items/update" "${H[@]}" \
  -d '{"itemId":"<itemId>","expectedColumn":"planned","column":"in-progress"}'
# → {"success":true,"changed":["column"]}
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
| `400` | `{ "error": "…", "code": "column" }` | an unknown column id, or a board setup the list refuses | re-read the list's `columns`; don't guess ids |
| `401` | `{ "error": "Authentication required" }` (or similar) | key missing, wrong or revoked | stop; ask the person for a working key |
| `403` | `{ "error": "Not authorized", "code": "missing_scope", "requiredScope": "items:write" }` | the key lacks that scope | ask the person for a key with `requiredScope` |
| `403` | `{ "error": "Not authorized" }` | that list or item doesn't exist or isn't yours to use (boop doesn't say which) | check the id came from a read; don't guess other ids |
| `404` | `{ "error": "List not found" }` | from `GET /api/v1/lists/items` only: same as the plain `403` | as above |
| `409` | `{ "error": "Item has changed", "code": "conflict" }` | from update with `expectedName` or `expectedColumn`: it no longer matches | re-read the item; someone else may have claimed it |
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

All three take `Authorization: Bearer <session token>`. Omitting `scopes` grants
`lists:read` and `items:read`. Request each write scope explicitly.
