# Conventions for working a boop list

These keep a list readable for the people and the other agents on it.

## Done means checked

An item is done when it's checked (`POST /api/items/check`), and only then.
Don't mark progress by renaming an item "Done · …", and don't check an item off
because you stopped working on it. If the work turned out to be unnecessary,
say so in the description, then check it off.

To reopen an item: `POST /api/items/uncheck`.

## Priority

`priority` is `"high"`, `"medium"` or `"low"`, or absent. Work high before
medium before low before none, top of the list first (lower `order`). Change
an item's priority only when the person asked or the work showed it was wrong,
and say why in the description.

## url: the link to the result

Set `url` to the PR when there is one. Otherwise the main result: the issue,
doc, deploy, or report. One link; put others in the description.

## description: context for the next agent

Write the description for whoever picks the item up next, person or agent,
who has none of your context:

- where it stands (what's done, what's left);
- decisions made and why;
- what's blocking, and on whom;
- anything you checked and anything you didn't.

Keep it current: replace it rather than appending a log. The action records
(`GET /api/v1/action-records?itemId=`) keep the history of every edit made
through the API (edits made in the app aren't recorded there). Descriptions
hold up to 50000 characters (2000 when adding an item).

## Columns on team boards

On a list that is a board (`isBoard` is `true` in the read), an
unchecked item's `column` says where it stands, for example:

| Column | Means |
|---|---|
| Planned | nobody has picked it up yet |
| In progress | someone is working on it now; say who in the description |
| In review | the work is done and waiting for review; `url` points at it |
| Waiting on Brian | blocked on a decision or action from the board's owner (teams use their own owner's name) |
| Held | paused on purpose; the description says why and until when |

- Use the column ids from the read's `columns`; a team may name its columns
  differently. Leave the item's name as it is: no status prefix on a board.
- Claim an item by moving it to the in-progress column with `expectedColumn`
  set to the column you read, so two agents can't both take it.
- Leave items in In progress or Held alone unless you're the one working them
  or the person asks.
- Checking an item off is what marks it done; you don't need to move it first.
- Don't set up or change a list's columns unless the person asked.

## Project tags on team boards

A team board holds work from several projects; tags say which, and the Board
filters by them.

- Tag every card you add or pick up with its project:
  `"tags": ["Originals Print"]`. One project tag per card is the norm.
- Reuse a name from the read's `tags` (matching ignores case). Only create a
  new name for a project the board doesn't have yet, spelled the way the team
  names it ("1Keep", "Boop", "CIPPS", "portcullis").
- On update, `tags` replaces the whole set: send the card's current `tags` plus
  yours, so you don't drop a tag someone else added.
- Don't rename, recolour or delete tags; people manage those in the app.

## Status prefixes on lists that aren't boards

On a team list that isn't a board, an unchecked item's name starts with where
it stands:

| Prefix | Means |
|---|---|
| `Waiting on Brian · ` | blocked on a decision or action from the board's owner (teams use their own owner's name) |
| `In progress · ` | someone is working on it now; say who in the description |
| `In review · ` | the work is done and waiting for review; `url` points at it |
| `Held · ` | paused on purpose; the description says why and until when |

- No prefix means nobody has picked it up. Claim it by renaming it with
  `expectedName` set to its current name, so two agents can't both take it.
- One prefix at most. Change it by updating `name`, keeping the rest of the
  name as it was.
- Leave items with `In progress · ` or `Held · ` alone unless you're the one
  working them or the person asks.
- Drop the prefix when you check the item off.

The prefix separator is a middle dot with a space on each side: ` · `.

## Adding items

Add a follow-up as its own item rather than growing a done item's description.
Give it a name that says what to do ("Add rate limit to /api/items/update"),
a description with the context, and a priority if you know it.
