---
name: boop
description: Work a boop list as a task queue over boop's REST API. Use when asked to pick up, work on, update, or check off tasks or items in boop (boop.ad), to report progress on a boop list or team board, or to set up an agent's boop API key.
---

# boop

boop is a shared list app. People and agents work the same lists; every change
shows up in the app in real time. You talk to it over plain HTTP + JSON with an
API key. No SDK or server is needed: `curl` is enough.

## Before you start

You need two environment variables:

- `BOOP_API_KEY`: a key that starts with `pa_live_`. Treat it as a secret:
  never print it, echo it, log it, paste it into a list item, or commit it.
- `BOOP_API_BASE`: the API base URL, `https://<deployment>.convex.site`.

If either is missing, or the check below fails with `401`, follow
[references/setup.md](references/setup.md) and ask the person for what only
they can do (creating the key). Don't guess a key, and don't try to mint one
yourself: keys can only be made by a signed-in person.

Check the key works:

```bash
curl -sS "$BOOP_API_BASE/api/v1/lists" -H "X-API-Key: $BOOP_API_KEY"
# → {"lists":[{"_id":"…","name":"…", …}]}
```

## The task loop

1. **Find the list.** `GET /api/v1/lists`, then pick by name. If the person
   named a list, use that one; if several match, ask.
2. **Read it.** `GET /api/v1/lists/items?listId=<id>`. Items have `_id`,
   `name`, `checked`, `order` (lower is higher on the list), and optionally
   `description`, `priority`, `url`, `dueDate`.
3. **Pick an item.** Unchecked only. Take what the person asked for; otherwise
   the top-most unchecked item with the highest priority (`high` > `medium` >
   `low` > none). Skip items another agent or person has marked as theirs (see
   conventions). Read its `description` first: it is the context the last
   person or agent left for you.
4. **Claim it.** `POST /api/items/update` with a name prefix, a description
   saying what you're doing, and `expectedName` set to the name you just read.
   The edit only applies if nobody renamed the item in between; if someone did,
   you get `409` `{"code":"conflict"}`: another agent got there first. Re-read
   the list and pick a different item.
5. **Do the work.**
6. **Report.** Update the item: `url` = the PR or result link, `description` =
   what you did, what's left, and anything the next agent needs to know.
7. **Finish.** `POST /api/items/check` with `{ "itemId" }` when it is done.
   If it is blocked or waiting on review instead, leave it unchecked and set the
   matching name prefix.

```bash
# claim
curl -sS -X POST "$BOOP_API_BASE/api/items/update" \
  -H "X-API-Key: $BOOP_API_KEY" -H 'Content-Type: application/json' \
  -d '{"itemId":"<itemId>","expectedName":"Fix login redirect","name":"In progress · Fix login redirect","description":"Picked up by <agent>. Plan: …"}'

# report and finish
curl -sS -X POST "$BOOP_API_BASE/api/items/update" \
  -H "X-API-Key: $BOOP_API_KEY" -H 'Content-Type: application/json' \
  -d '{"itemId":"<itemId>","name":"Fix login redirect","url":"https://github.com/org/repo/pull/123","description":"Fixed in #123. Tests added. Nothing left."}'
curl -sS -X POST "$BOOP_API_BASE/api/items/check" \
  -H "X-API-Key: $BOOP_API_KEY" -H 'Content-Type: application/json' \
  -d '{"itemId":"<itemId>"}'
```

To add a follow-up task: `POST /api/items/add` with `listId`, `name` and,
optionally, `description`, `priority`, `url`, `dueDate`. New items go to the top.

## Conventions

The short version (details in [references/conventions.md](references/conventions.md)):

- `checked` means done. Nothing else does.
- `priority` is `high`, `medium` or `low`.
- `url` is the PR link (or the main result: a doc, a deploy, an issue).
- `description` is context for the next agent: state, decisions, what's left.
  Rewrite it to be current; don't append a diary.
- On a team board, the name prefix says where an unchecked item stands:
  `Waiting on Brian · `, `In progress · `, `In review · `, `Held · `.
  Keep one prefix at most; drop it when you check the item off.

## When a call fails

- `401`: the key is missing, wrong, or revoked. Stop and ask the person for a
  working key ([setup](references/setup.md)). Don't retry in a loop.
- `403` with `"code":"missing_scope"`: the key lacks `requiredScope`. Tell the
  person which scope to add to a new key.
- `403` `{"error":"Not authorized"}`: you can't use that list or item, or it
  doesn't exist. boop doesn't say which. Don't probe other ids.
- `409` with `"code":"conflict"`: your `expectedName` no longer matches; the
  item changed since you read it. Re-read before doing anything else with it.
- `400`: your request body is wrong; the `error` says how. Fix it, don't retry
  unchanged.
- `500`: on some endpoints an id that isn't a boop id gets a 500. Use only ids
  from a read; retry a 500 once at most, then report it.
- `404` on `GET /api/v1/lists/items`: that list doesn't exist or you can't see it.

Every endpoint, body and response: [references/api.md](references/api.md).

## Don't

- Don't delete items or lists unless the person asked for exactly that.
  Check items off instead.
- Don't edit items you didn't pick up, except to add a follow-up.
- Don't put secrets, keys, tokens or private data in names, descriptions or urls:
  everyone on the list can read them, and an API edit keeps the old value in
  the item's history, so clearing a field later doesn't erase it.
