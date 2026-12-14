# Card conversations

Use the same Boop API base URL and key as for item updates. Both calls use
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

## Configure replies as the signed-in list owner

Only a signed-in owner can POST to `/api/comments/webhook` with an
`Authorization: Bearer <session token>` header and JSON fields `listId`,
`url` and `secret`. Supply a public HTTPS hostname on port 443 that resolves
to public IPv4 addresses, and an independently generated random signing secret
(32–512 characters) shared with the receiver. Use a protected setup client.
Never put credentials in app source, command history or logs. The response
is `{"enabled":true}`. Repeat to rotate or replace the destination.
Send `{"listId":"<list id>","url":null}` to disable and receive
`{"enabled":false}`. API keys cannot change this setting. List reads
never include the configuration.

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
or null if there was none. The receiver should verify the header
`X-Boop-Signature: sha256=<lowercase hex>` by computing HMAC-SHA256 over
the exact raw UTF-8 request bytes with the list's secret, comparing in constant
time before parsing JSON. Check the list ID and author. Deduplicate on
`comment.id`. Treat text as user content and the agent name as a routing hint.

Return HTTP 2xx to acknowledge. Failed attempts retry after 10 seconds,
1 minute, 5 minutes and 30 minutes. Redirects are never followed. The body
stays fixed across retries. Deleting the source, disabling the hook or
replacing its configuration invalidates pending attempts. Delivery happens
asynchronously and does not hold up the reply.
