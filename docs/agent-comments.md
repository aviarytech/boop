# Card conversations

Use the same Boop API base URL and key as for item updates. The calls below use
POST with JSON and the `X-API-Key` header. Read the key from your secret
store. Keep it out of logs.

## Read the thread

```http
POST /api/comments/list
Content-Type: application/json
X-API-Key: <agent key>

{"itemId":"<card id>"}
```

Requires `items:read` and access to the list. The response is
`{"comments":[...]}` in creation order. Each row includes `_id`, `itemId`,
`text`, `createdAt` (Unix ms) and `userDid`. Bot comments include
`agentName` and `needsBrian`. Older comments may lack those fields.
The name is a display label supplied by the key holder. The server keeps
the credential ID private. Do not use a name as proof of identity.

## Write to Brian

```http
POST /api/comments/add
Content-Type: application/json
X-API-Key: <agent key>

{"itemId":"<card id>","agentName":"Cadenas","text":"Monday and Thursday are both open.","needsBrian":true,"needsBrianTo":"Pick Monday or Thursday."}
```

Requires `items:write` and edit access. The response is
`{"commentId":"<comment id>"}`. Supply `text` (1–8,000 characters) and
`agentName` (1–64 characters, beginning with a letter or number).
For an ordinary update omit both `needsBrian` and `needsBrianTo`.

When `needsBrian` is true, send one action in `needsBrianTo`, up to 240
characters without the label. If omitted, the first line of `text` is used.
The request must fit on one line. The open card moves to `waiting-on-me`
or `waiting-on-brian` and the list owner gets a push. A card already waiting
keeps its `columnEnteredAt`. A closed card, sub-item, missing waiting column
or invalid line returns HTTP 400 before the comment is saved. HTTP 401 and
403 indicate authentication or permission failures. Each successful POST
creates a comment. Check the thread before retrying an ambiguous write.

The notification opens `/list/<listId>?itemId=<itemId>`. The sender uses
registered iOS tokens (APNs), Android tokens (FCM) and Web Push subscriptions.
For native Android, the app build needs its Firebase configuration and the
backend needs `FCM_SERVICE_ACCOUNT_JSON` with permission to send messages.
APNs and Web Push use the existing APNs and VAPID configuration.

## Report progress

```http
POST /api/items/progress
Content-Type: application/json
X-API-Key: <agent key>

{"itemId":"<card id>","agentName":"Loupe","step":2,"totalSteps":4,"minutesLeft":20,"note":"Checked the layout"}
```

Use an agent key with `items:write` and edit access to an open, top-level
card. Each call returns `{"commentId":"<comment id>"}` and writes one
agent comment, such as “Step 2/4 done · ~20 min left · Checked the layout”.
Check the thread before retrying. The optional `agentName` follows the
same rules as a comment and defaults to “Agent”.

The first update starts the work clock. Omitted fields keep their values.
Send at least one of the following fields along with `itemId`.

- `start: true` sets `workStartedAt` to the current server time, even on a restart.
- `step` counts completed steps, starting at zero. `totalSteps` is positive.
  Use whole numbers. The step cannot exceed the total, including on partial updates.
- `minutesLeft` sets `etaAt` relative to the current server time. Use a whole
  number from 0 to 525,600 (one year).
- `note` is one line of 1–240 characters shown in the card panel and comment.
- `clear: true` removes progress. Send it without other progress fields.

Item reads include `workStartedAt`, `progressUpdatedAt`, and any reported
`step`, `totalSteps`, `etaAt` and `note`. Times are Unix milliseconds.
The badge turns amber after the estimate passes and red after two hours
without a report. Moving to another column or completing the card clears
the badge and fields. Prior comments and activity entries remain.

## Configure replies and assignments as the signed-in list owner

Only a signed-in owner can POST to `/api/comments/webhook` with an
`Authorization: Bearer <session token>` header and JSON fields `listId`,
`url` and `secret`. Supply a public HTTPS hostname on port 443 that resolves
to public IPv4 addresses, and an independently generated random signing secret
(32–512 characters) shared with the receiver. Use a protected setup client.
Never put credentials in app source, command history or logs. The response
is `{"enabled":true}`. Repeat to rotate or replace the destination.
Send `{"listId":"<list id>","url":null}` to disable and receive
`{"enabled":false}`. Requests with an `X-API-Key` header are rejected even
when they also carry a valid owner session. List reads and configuration
responses never include the secret.

Boop checks the destination at setup and before each send. Localhost, IP
literals, private or link-local addresses and metadata destinations are
refused. All IPv4 answers must be public. Boop pins a checked address for the
connection, verifies TLS for the original hostname and never follows redirects.

## Receive a human reply

A signed-in person's comment on a top-level card queues an HTTPS POST.
An API-key comment never queues one, including a key owned by the list owner.
The following example uses sample data.

```json
{
  "event": "comment.created",
  "list": { "id": "L", "name": "Example board" },
  "item": { "id": "I", "name": "Schedule launch", "column": "waiting-on-me", "tags": ["boop"] },
  "comment": { "id": "C", "text": "Thursday, please.", "createdAt": 1797228050000 },
  "author": { "did": "did:example:owner", "isListOwner": true },
  "agentName": "Cadenas"
}
```

`agentName` is the most recent bot on that card when the reply was written,
or null if there was none. Boop determines `author.did` and
`author.isListOwner` from the verified session and stored list owner.
Treat text as user content and the agent name as a routing hint.

## Receive a bot assignment

The same destination receives one event for each newly assigned board bot.
This includes assignments from an editor’s session or an authorized API key.
The name comes from the board owner’s roster. The example uses sample data.

```json
{
  "event": "item.assigned",
  "list": { "id": "L" },
  "item": { "id": "I" },
  "agentName": "Loupe",
  "assignment": { "id": "A", "createdAt": 1797228050000 },
  "author": { "did": "did:example:editor", "kind": "session" }
}
```

`author.kind` is `session` or `apiKey`. For a key, the DID belongs to its owner.
Check the list, allowed senders and bot name before routing. An assignment
does not grant authority to act as the owner. Fetch the item using your own
credentials and confirm it is still assigned before starting work.

Assigning someone already on the card, assigning a person, removing a bot,
reconciling old records and inheriting assignments through recurrence do
not trigger events. Unassigning cancels pending retries. A later reassignment
has a new delivery ID.

## Verify a delivery

Each POST carries these headers.

```http
X-Boop-Timestamp: <Unix seconds in decimal>
X-Boop-Delivery: <comment.id or assignment.id>
X-Boop-Signature: sha256=<64 lowercase hex digits>
```

The signed string is `<timestamp>.<raw body>`. Compute HMAC-SHA256 with
the list secret as UTF-8 bytes. Feed it the exact timestamp header value,
one ASCII period and the original UTF-8 request body bytes, in that order.
Do not add whitespace, a newline or a separate delivery ID. Do not parse
and reserialize the JSON before verifying the signature.

1. Require all three headers. Reject a malformed timestamp or a timestamp
   more than 300 seconds (five minutes) from the current time, past or future.
   The header uses seconds. Both `createdAt` fields use milliseconds.
2. Compare the expected signature in constant time. After verification, parse
   the JSON and check the event, list ID and author.
3. Require `X-Boop-Delivery` to match the signed `comment.id` for `comment.created`
   or `assignment.id` for `item.assigned`. Atomically deduplicate by list and
   delivery ID before acting. Acknowledge duplicates with HTTP 2xx without processing
   them again. Keep the IDs through the retry window, for example for 24 hours.

Return HTTP 2xx to acknowledge. Failed attempts retry after 10 seconds,
1 minute, 5 minutes and 30 minutes. Each attempt signs its current timestamp.
The delivery ID and body stay fixed across retries. Deleting the source,
disabling the hook or replacing its configuration invalidates pending
attempts. Delivery happens asynchronously and does not hold up the write.
