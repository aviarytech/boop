# Setting up a boop API key

An agent works boop with an API key that a signed-in person creates. The agent
can't create its own key: key management needs a person's session.

## 1. The person creates a key

In the boop app: **Settings → API keys → Create key**.

- **Label**: what the key is for, e.g. `Claude Code on laptop` or `CI agent`.
  It's how the key shows up in the list later, so you know what to revoke.
- **Scopes**: give only what the agent needs.

  | Scope | Lets the agent |
  |---|---|
  | `lists:read` | see which lists it can use (`GET /api/v1/lists`) |
  | `items:read` | read a list's items and the action records |
  | `items:write` | add, edit, check off, move, reorder and remove items |
  | `lists:write` | create, edit and delete lists and notes, and set up boards |

  New keys default to both read scopes. Add `items:write` for the task loop.
  Reserve `lists:write` for list management. Older keys need replacing only
  if the agent needs this new permission.

The full key (`pa_live_` followed by 40 letters and digits) is shown **once**.
Copy it straight into the place in step 2. boop only stores a hash of it, so it
can't show it again; if it's lost, revoke it and make a new one.

Developers without the app can create one over HTTP with a signed-in session
token: `POST /api/v1/keys` with `Authorization: Bearer <session token>` and
`{"label":"…","scopes":["lists:read","items:read","items:write"]}` (see
[api.md](api.md#keys)). A key can't be used to create another key.

## 2. Store it

Put it where the agent's other secrets live, as `BOOP_API_KEY`, next to
`BOOP_API_BASE`:

```bash
# e.g. in ~/.zshrc, a .env file the agent loads (and git ignores), or your CI's secret store
export BOOP_API_BASE="https://<deployment>.convex.site"
export BOOP_API_KEY="pa_live_…"
```

Never commit it, paste it into chat, or write it into a list item.

## 3. Check it

```bash
curl -sS "$BOOP_API_BASE/api/v1/lists" -H "X-API-Key: $BOOP_API_KEY"
```

- `200` with `{"lists":[…]}`: done. An empty array means the key works but the
  account has no lists yet, or none shared with it.
- `401`: the key is wrong, incomplete, or revoked. Check for a missing
  character or a stray quote, or create a new one.
- `403` with `"requiredScope":"lists:read"`: the key works but lacks that scope.

## Revoking

In **Settings → API keys**, revoke a key by its label and prefix. It stops
working at once (requests get `401`). Revoke any key that may have leaked and
create a new one.
