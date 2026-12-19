/**
 * boop Database Schema
 *
 * Core tables for the collaborative list-sharing app with DID-based identity.
 * Uses Convex for real-time sync and offline support.
 */

import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { githubEvent } from "./lib/githubEvent";

// The authenticated session or specific API key that acted (#236). Absent on system
// rows and on rows written before credential attribution existed.
const actingCredential = v.optional(v.object({
  kind: v.union(v.literal("session"), v.literal("apiKey")),
  id: v.string(),
}));

export default defineSchema({
  // A receipt and its board edits commit together. Never retain webhook bodies.
  githubDeliveries: defineTable({
    delivery: v.string(),
    digest: v.string(),
  }).index("by_delivery", ["delivery"]).index("by_digest", ["digest"]),

  // Only the projected board changes waiting for a card. The implicit
  // _creationTime suffix on this index preserves delivery order per URL.
  githubPendingEvents: defineTable({
    listId: v.id("lists"),
    change: githubEvent,
  }).index("by_list_url", ["listId", "change.url"]),

  listInvitations: defineTable({
    listId: v.id("lists"), ownerId: v.id("users"), email: v.string(),
    role: v.union(v.literal("viewer"), v.literal("editor")),
    version: v.number(), createdAt: v.number(), issuedAt: v.number(), expiresAt: v.number(),
    status: v.union(v.literal("pending"), v.literal("accepted"), v.literal("revoked"), v.literal("expired")),
    recipientId: v.optional(v.id("users")), grantId: v.optional(v.id("listGrants")),
    delivery: v.union(v.literal("queued"), v.literal("sent"), v.literal("failed")),
  }).index("by_list_email", ["listId", "email"])
    .index("by_email_status", ["email", "status"])
    .index("by_recipient", ["recipientId"]),
  // Revocation tombstones prevent older, still-pending invitations restoring access.
  listGrantRevocations: defineTable({
    listId: v.id("lists"), recipientId: v.id("users"), revokedAt: v.number(),
  }).index("by_list_recipient", ["listId", "recipientId"])
    .index("by_recipient", ["recipientId"]),
  invitationRequests: defineTable({
    ownerId: v.id("users"), requestId: v.string(), fingerprint: v.string(),
    invitationId: v.id("listInvitations"), version: v.number(),
  }).index("by_owner_request", ["ownerId", "requestId"]),
  // Accepted account grants only. Pending invitations must live separately.
  listGrants: defineTable({
    listId: v.id("lists"),
    recipientId: v.id("users"),
    role: v.union(v.literal("viewer"), v.literal("editor")),
    acceptedAt: v.number(),
  })
    .index("by_list_recipient", ["listId", "recipientId"])
    .index("by_recipient", ["recipientId"]),
  replaySequences: defineTable({
    accountId: v.id("users"), sequence: v.number(),
  }).index("by_account", ["accountId"]),
  offlineReceipts: defineTable({
    accountId: v.id("users"), operationId: v.string(), fingerprint: v.string(),
    sequence: v.optional(v.number()),
    result: v.any(), revisions: v.record(v.string(), v.string()),
  }).index("by_account_operation", ["accountId", "operationId"]),
  accessSessions: defineTable({
    tokenHash: v.string(),
    subject: v.string(),
    expiresAt: v.optional(v.number()), // The token's own expiry. Absent only on rows from before phone sessions had one
    // Phone sessions only: signed out if unused until then. Each app open moves it.
    idleExpiresAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    // Set when the session came from Sign in with 1Keep: unlinking that 1Keep revokes it.
    oneKeepLinkId: v.optional(v.id("oneKeepLinks")),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_expires_at", ["expiresAt"])
    // Live rows first: signed-out rows keep their old deadline until the token expires.
    .index("by_live_idle_expires_at", ["revokedAt", "idleExpiresAt"])
    .index("by_onekeep_link", ["oneKeepLinkId"]),
  // What each account's builds last said they support (plans/002 D13, #286 P2b).
  // Report-only: read by clientCapabilities.adoption, never by an access check.
  clientCapabilityReports: defineTable({
    subject: v.string(), // Turnkey sub-org id, as in accessSessions
    platform: v.string(), // "web" | "ios" | "android" | "unknown"
    capabilities: v.array(v.string()), // Empty for a build that declared none
    lastSeenAt: v.number(),
  })
    .index("by_subject_platform", ["subject", "platform"])
    .index("by_last_seen", ["lastSeenAt"]),
  // DID logs table - stores did:webvh logs for resolution
  didLogs: defineTable({
    userDid: v.string(), // The user's did:webvh
    path: v.string(), // URL path slug (e.g. "user-abc123")
    log: v.string(), // JSONL content (one JSON object per line)
    updatedAt: v.number(),
    // Set when the log was checked on write (#286): its SCID, latest version,
    // and whether that version is an author DID (shared/authorDid.ts). Absent
    // on logs stored before the check existed.
    scid: v.optional(v.string()),
    versionId: v.optional(v.string()),
    author: v.optional(v.boolean()),
  })
    .index("by_path", ["path"])
    .index("by_user_did", ["userDid"]),

  // Rate limits table - for tracking auth endpoint rate limits (Phase 9.2)
  rateLimits: defineTable({
    key: v.string(), // Unique identifier (IP address or session ID)
    endpoint: v.string(), // Budget being limited (a key of RATE_LIMITS)
    attempts: v.number(), // Number of attempts in current window
    windowStart: v.number(), // Timestamp when current window started
    expiresAt: v.number(), // When this record can be cleaned up (windowStart + window duration)
  })
    .index("by_key_endpoint", ["key", "endpoint"])
    .index("by_expires_at", ["expiresAt"]),

  // Sign in with 1Keep (convex/oneKeep.ts, off unless ONEKEEP_SIGNIN=true).
  // One row per sign-in or link attempt, single use at every step.
  oneKeepFlows: defineTable({
    flowId: v.string(), // Opaque id in the /auth/1keep/go URL
    state: v.string(), // OAuth state sent to 1Keep
    nonce: v.string(),
    codeVerifier: v.string(), // PKCE verifier for 1Keep's token endpoint; never leaves the server
    handoffChallenge: v.string(), // S256 of the app's own verifier; only that app can redeem the result
    intent: v.union(v.literal("signin"), v.literal("link")),
    platform: v.union(v.literal("web"), v.literal("ios"), v.literal("android")),
    returnTo: v.string(), // An allowed web origin's /auth/1keep/done, or the native scheme
    linkSubject: v.optional(v.string()), // Link only: the session that started it
    linkAccessSessionId: v.optional(v.id("accessSessions")),
    bindingHash: v.optional(v.string()), // Web only: hash of the browser cookie set at /go
    status: v.union(v.literal("created"), v.literal("started"), v.literal("exchanging"), v.literal("returned"), v.literal("done")),
    iss: v.optional(v.string()),
    sub: v.optional(v.string()),
    handoffHash: v.optional(v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_flow_id", ["flowId"])
    .index("by_state", ["state"])
    .index("by_handoff", ["handoffHash"])
    .index("by_expires_at", ["expiresAt"]),
  // A Boop account's 1Keep, keyed on (iss, sub). Never matched on email (1Keep R7.15).
  oneKeepLinks: defineTable({
    iss: v.string(),
    sub: v.string(),
    userId: v.id("users"),
    linkedAt: v.number(),
    // The signed-in session that made the link. Unlinking from any other
    // session signs it out, so a borrowed or stolen session that linked a
    // 1Keep doesn't outlive the unlink.
    linkedBySessionId: v.optional(v.id("accessSessions")),
  })
    .index("by_iss_sub", ["iss", "sub"])
    .index("by_user", ["userId"]),

  // Auth sessions table - for server-side OTP session storage (Phase 8)
  authSessions: defineTable({
    sessionId: v.string(), // Unique session identifier
    email: v.string(), // User's email address
    subOrgId: v.optional(v.string()), // Turnkey sub-organization ID
    otpId: v.optional(v.string()), // Turnkey OTP ID
    timestamp: v.number(), // Session creation timestamp
    verified: v.boolean(), // Whether OTP has been verified
    expiresAt: v.number(), // Session expiration timestamp
  })
    .index("by_session_id", ["sessionId"])
    .index("by_email", ["email"])
    .index("by_expires_at", ["expiresAt"]),

  // Users table - for display name lookup by DID
  users: defineTable({
    replaySequence: v.optional(v.number()), // Legacy read-only migration floor; new counters live in replaySequences
    deletionRequestedAt: v.optional(v.number()),
    deletionDids: v.optional(v.array(v.string())),
    did: v.optional(v.string()), // did:webvh:... created client-side (null until first login completes)
    displayName: v.string(),
    displayNameChosenAt: v.optional(v.number()), // Explicit public-name choice; never inferred from old profiles
    createdAt: v.number(),
    // Turnkey auth fields (added in Phase 1.3)
    turnkeySubOrgId: v.optional(v.string()), // Turnkey sub-organization ID
    email: v.optional(v.string()), // User's email address
    lastLoginAt: v.optional(v.number()), // Last login timestamp
    isCanonicalLogin: v.optional(v.boolean()), // Operator-selected account when an email has duplicates
    legacyIdentity: v.optional(v.boolean()), // true if still using localStorage
    // Migration support (Phase 1.6)
    legacyDid: v.optional(v.string()), // Original localStorage DID before Turnkey migration
    // Referral bonus: extra lists earned by inviting friends (legacy)
    bonusLists: v.optional(v.number()),
    // Referral Pro: timestamp (ms) when referral-based Pro expires
    referralProUntil: v.optional(v.number()),
    // A re-mint in progress (convex/migrations/remintUserDidDb.ts beginRemint).
    pendingRemint: v.optional(v.object({ oldDid: v.string(), newDid: v.string(), startedAt: v.number(), from: v.optional(v.array(v.string())) })),
  })
    .index("by_did", ["did"])
    .index("by_turnkey_id", ["turnkeySubOrgId"])
    .index("by_email", ["email"])
    .index("by_legacy_did", ["legacyDid"]),

  // API keys - long-lived credentials for agents to authenticate over HTTP.
  // Only the SHA-256 hash of a key is stored; the raw key is shown once on creation.
  // Named `agentApiKeys`, not `apiKeys`: deployments still hold orphaned rows
  // from the removed Mission Control `apiKeys` table (different shape), which
  // would fail schema validation on deploy.
  agentApiKeys: defineTable({
    ownerDid: v.string(), // Owner's DID — the authorization identity
    keyHash: v.string(), // Lowercase hex SHA-256 of the raw key
    prefix: v.string(), // First 12 chars of the raw key, for display/identification
    label: v.string(), // Human-readable label
    scopes: v.array(v.string()), // Granted scopes, e.g. ["lists:read", "items:write"]
    agentDid: v.optional(v.string()), // Optional acting agent DID (attribution)
    createdAt: v.number(),
    revokedAt: v.optional(v.number()), // Set when revoked; unset means active
    // The signed-in session that created the key, and its 1Keep link if it
    // came from Sign in with 1Keep. Unlinking that 1Keep revokes these keys.
    accessSessionId: v.optional(v.id("accessSessions")),
    oneKeepLinkId: v.optional(v.id("oneKeepLinks")),
  })
    .index("by_hash", ["keyHash"])
    .index("by_owner", ["ownerDid"])
    .index("by_access_session", ["accessSessionId"])
    .index("by_onekeep_link", ["oneKeepLinkId"]),

  // One-time agent enrollment codes (agentEnrollment.ts, plans/002 D14). The
  // owner mints one in Settings and gives it to an agent; P5 will require it in
  // the agent's access request. Only the hash of a code is stored.
  agentEnrollmentCodes: defineTable({
    ownerId: v.id("users"), // Account that minted the code; its DID is read at redemption
    codeHash: v.string(), // Lowercase hex SHA-256 of the canonical code
    label: v.optional(v.string()), // Owner's note, e.g. which agent it is for
    createdAt: v.number(),
    expiresAt: v.number(), // createdAt + ENROLLMENT_CODE_TTL_MS
    redeemedAt: v.optional(v.number()), // Set once, when an agent redeems it
  })
    .index("by_hash", ["codeHash"])
    .index("by_owner_expires", ["ownerId", "expiresAt"])
    .index("by_expires", ["expiresAt"]),

  // Categories table - user-specific list organization (Phase 2)
  categories: defineTable({
    ownerDid: v.string(), // User who owns this category
    name: v.string(),
    order: v.number(), // Sort order (lower = first)
    createdAt: v.number(),
  })
    .index("by_owner", ["ownerDid"])
    .index("by_owner_name", ["ownerDid", "name"]),

  // Bookmarks table - tracks which published lists a user has bookmarked
  bookmarks: defineTable({
    userDid: v.string(),
    listId: v.id("lists"),
    bookmarkedAt: v.number(),
  })
    .index("by_user", ["userDid"])
    .index("by_user_list", ["userDid", "listId"])
    .index("by_list", ["listId"]),

  // Lists table - each list is an Originals asset
  lists: defineTable({
    templateSource: v.optional(v.string()), // Catalog/source identity for safe creation retries
    // The list's Original (did:vh), set when the owner's device mints it. Absent
    // until then. A did:cel value is a legacy asset that must be re-minted:
    // Originals 5 reads nothing written under CEL.
    assetDid: v.optional(v.string()),
    // Client-chosen key that makes a template creation safe to retry.
    creationKey: v.optional(v.string()),
    name: v.string(),
    ownerDid: v.string(), // Creator's DID
    categoryId: v.optional(v.id("categories")), // User's category for this list (Phase 2)
    createdAt: v.number(),
    // VC proof for list ownership (Phase 6 - Provenance Chain)
    vcProof: v.optional(v.object({
      type: v.string(), // e.g., "VerifiableCredential"
      issuer: v.string(), // DID of issuer
      issuanceDate: v.number(), // When VC was issued
      credentialSubject: v.object({
        id: v.string(), // Subject DID (list assetDid)
        ownerDid: v.string(), // Owner DID
      }),
      proof: v.optional(v.string()), // JWT or linked data proof
    })),
    // Custom grocery aisles created by users for this list.
    // Superseded by itemCategories; read only when materialising a list's set.
    customAisles: v.optional(v.array(v.object({
      id: v.string(),
      name: v.string(),
      emoji: v.string(),
      order: v.number(),
    }))),
    // This list's own item categories. Absent means it still uses the built-in
    // grocery set; the first category edit materialises the full set here, after
    // which it is the complete truth for the list. Named itemCategories, not
    // categories, because `categoryId` above is the user's folder for the LIST —
    // a different concept on the same row.
    itemCategories: v.optional(v.array(v.object({
      id: v.string(),
      name: v.string(),
      emoji: v.string(),
      order: v.number(),
    }))),
    // When the list was set up as a Board (itemCategories.setUpBoard), by anyone
    // who may edit it. Unlike itemViewMode, the owner's view preference, it stays
    // set when someone switches views: the list is still a board. Lists set up
    // before this field existed have only itemViewMode "board" (see lists.ts).
    boardSetUpAt: v.optional(v.number()),
    // Visible to list readers. These are labels only, with no access rights.
    boardBots: v.optional(v.array(v.object({ name: v.string(), assigneeDid: v.string() }))),
    // Item view mode preference: "alphabetical" (flat A-Z) or "categorized" (grouped by category)
    itemViewMode: v.optional(v.union(v.literal("alphabetical"), v.literal("categorized"), v.literal("board"))),
    // Absent = list. Set once at creation; a note is never converted to or from a list.
    kind: v.optional(v.literal("note")),
    noteSummary: v.optional(v.object({
      excerpt: v.string(), wordCount: v.number(), updatedAt: v.number(),
    })),
  })
    .index("by_owner", ["ownerDid"])
    .index("by_asset_did", ["assetDid"])
    .index("by_creation_key", ["creationKey"])
    .index("by_category", ["categoryId"]),

  // A note's live markdown body. Off the lists row so the index subscriptions
  // never carry note text; the index reads summaries via notes.getNoteCards.
  noteBodies: defineTable({
    listId: v.id("lists"),
    body: v.string(),
    updatedAt: v.number(),
  }).index("by_list", ["listId"]),

  // Legacy CEL envelopes. Nothing reads them since Originals 5; kept until the
  // data is dropped so a re-mint never destroys the only copy of old history.
  listEnvelopes: defineTable({
    listId: v.id("lists"),
    assetDid: v.string(),
    envelope: v.string(),
    updatedAt: v.number(),
    genesisSealedAt: v.optional(v.number()),
  })
    .index("by_list", ["listId"])
    .index("by_asset_did", ["assetDid"]),

  // A list's Original: its accepted did:vh asset log. Convex is the shared host
  // (originalsHost.ts) — it appends only an entry that extends `head` and
  // verifies, so the log here is the one every device syncs from.
  originalLogs: defineTable({
    listId: v.id("lists"),
    did: v.string(), // did:vh:<SCID>
    log: v.string(), // did.jsonl: one compact JSON entry per line, each ending in LF
    head: v.string(), // versionId of the last entry
    updatedAt: v.number(),
  })
    .index("by_list", ["listId"])
    .index("by_did", ["did"]),

  // Resource bytes an accepted entry lists, content addressed by digest.
  originalResources: defineTable({
    did: v.string(),
    digest: v.string(),
    bytes: v.bytes(),
  })
    .index("by_did_digest", ["did", "digest"]),

  // Items table - items within a list
  items: defineTable({
    listId: v.id("lists"),
    name: v.string(),
    checked: v.boolean(),
    createdByDid: v.string(), // DID of user who added item
    checkedByDid: v.optional(v.string()), // DID of user who checked item
    createdAt: v.number(),
    checkedAt: v.optional(v.number()),
    order: v.optional(v.number()), // Position in list (lower = higher in list)
    updatedAt: v.optional(v.number()), // Timestamp of last update (Phase 5.8 conflict resolution)
    // New fields for enhanced items
    description: v.optional(v.string()), // Notes/details for the item
    dueDate: v.optional(v.number()), // Due date timestamp
    url: v.optional(v.string()), // Link to PR, URL, or reference
    recurrence: v.optional(v.object({
      frequency: v.union(v.literal("daily"), v.literal("weekly"), v.literal("monthly")),
      interval: v.optional(v.number()), // Every N days/weeks/months (default 1)
      nextDue: v.optional(v.number()), // Next occurrence timestamp
      endDate: v.optional(v.number()), // Optional end date - stop recurring after this
    })),
    // Priority levels (high/medium/low)
    priority: v.optional(v.union(v.literal("high"), v.literal("medium"), v.literal("low"))),
    // Tags - array of tag IDs
    tags: v.optional(v.array(v.id("tags"))),
    // Grocery aisle override — user-assigned aisle that takes priority over keyword auto-classification
    groceryAisle: v.optional(v.string()),
    workStartedAt: v.optional(v.number()),
    step: v.optional(v.number()),
    totalSteps: v.optional(v.number()),
    etaAt: v.optional(v.number()),
    note: v.optional(v.string()),
    progressUpdatedAt: v.optional(v.number()),
    columnEnteredAt: v.optional(v.number()),
    columnEnteredAtEstimated: v.optional(v.boolean()),
    needsBrianTo: v.optional(v.string()),
    // Parent item ID for sub-items
    parentId: v.optional(v.id("items")),
    // Optional assignee DID for Mission Control workflows
    assigneeDid: v.optional(v.string()), // Compatibility primary projection; itemAssignees is authoritative.
    assignmentsVersion: v.optional(v.number()),
    // Attachments — Railway Bucket objects. Legacy `v.id("_storage")` entries
    // exist only until the bucketBackfill migration runs once on this deploy.
    attachments: v.optional(v.array(v.union(
      v.id("_storage"),
      v.object({
        key: v.string(),
        contentType: v.string(),
        size: v.number(),
        sha256: v.string(),
      }),
    ))),
    // VC proofs for item actions (Phase 6 - Provenance Chain)
    vcProofs: v.optional(v.array(v.object({
      type: v.string(), // e.g., "ItemCreation", "ItemCompletion"
      issuer: v.string(), // DID of issuer
      issuanceDate: v.number(), // When action VC was issued
      action: v.string(), // "created", "completed", "modified"
      actorDid: v.string(), // Who performed the action
      proof: v.optional(v.string()), // JWT or linked data proof
    }))),
  })
    .index("by_list", ["listId"])
    .index("by_parent", ["parentId"])
    .index("by_due_date", ["listId", "dueDate"]),

  // Action records (#237), replacing the unsigned vcProof(s) placeholders.
  // `payload` is the exact canonical JSON that gets signed; never rewrite it, and
  // keep this table out of DID-rewrite migrations. See docs/action-records.md.
  actionRecords: defineTable({
    payload: v.string(), // Canonical JSON (shared/actionRecord.ts), the bytes a signature covers; immutable once written
    digest: v.string(), // Lowercase hex SHA-256 of payload
    // Server-attested context the author did not sign (canonical JSON of
    // ActionRecordAttested): server time, prior state, credential row, server ids.
    attested: v.optional(v.string()),
    // Index columns; verification requires them to agree with the payload where it names them.
    listId: v.id("lists"),
    itemId: v.optional(v.id("items")),
    ownerUserId: v.id("users"), // Account that authorized the action
    status: v.union(
      v.literal("pending"), // Reserved: awaiting a signature (not written today)
      v.literal("signed"), // Verified at receipt against the author's DID log
      v.literal("failed"), // A signature was offered and did not verify; see error
      v.literal("unsigned"), // No signature exists; nothing is fabricated
    ),
    signature: v.optional(v.string()), // Multibase base58btc Ed25519 signature
    verificationMethod: v.optional(v.string()), // The author's did:webvh#orig-1 (version 2); did:key in older fixtures
    publicKeyMultibase: v.optional(v.string()),
    signedAt: v.optional(v.number()), // The author's clock, copied from the payload
    error: v.optional(v.string()), // Non-secret reason code, set when failed
  })
    .index("by_list", ["listId", "itemId"])
    .index("by_item", ["itemId"]),

  // Item assignees table - tracks who is assigned to each item (Phase 1 foundation)
  itemAssignees: defineTable({
    itemId: v.id("items"),
    listId: v.id("lists"),
    assigneeDid: v.string(),
    assignedByDid: v.string(),
    assignedAt: v.number(),
    inferredFromLegacyScalar: v.optional(v.boolean()),
  })
    .index("by_item", ["itemId"])
    .index("by_list", ["listId"])
    .index("by_assignee", ["assigneeDid"])
    .index("by_item_assignee", ["itemId", "assigneeDid"]),

  // Activity stream table - immutable audit/events for collaborative timelines
  activities: defineTable({
    listId: v.id("lists"),
    itemId: v.optional(v.id("items")),
    actorDid: v.string(),
    type: v.union(
      v.literal("item_assigned"),
      v.literal("item_unassigned"),
      v.literal("presence_heartbeat"),
      v.literal("presence_offline"),
      v.literal("item_updated"),
      v.literal("list_updated"),
      v.literal("comment_deleted")
    ),
    metadata: v.optional(v.object({
      assigneeDid: v.optional(v.string()),
      status: v.optional(v.union(v.literal("active"), v.literal("idle"), v.literal("offline"))),
      note: v.optional(v.string()),
    })),
    credential: actingCredential,
    createdAt: v.number(),
  })
    .index("by_list", ["listId"])
    .index("by_item", ["itemId"])
    .index("by_actor", ["actorDid"])
    .index("by_list_created", ["listId", "createdAt"]),

  // Presence table - ephemeral collaborator presence state per list
  presence: defineTable({
    listId: v.id("lists"),
    userDid: v.string(),
    status: v.union(v.literal("active"), v.literal("idle"), v.literal("offline")),
    lastSeenAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_list", ["listId"])
    .index("by_list_user", ["listId", "userDid"])
    .index("by_last_seen", ["lastSeenAt"]),

  // Tags table - for categorizing items
  tags: defineTable({
    listId: v.id("lists"),
    name: v.string(),
    color: v.string(), // Hex color code
    createdByDid: v.string(),
    createdAt: v.number(),
  })
    .index("by_list", ["listId"])
    .index("by_list_name", ["listId", "name"]),

  // List templates table - save lists as reusable templates
  listTemplates: defineTable({
    name: v.string(),
    description: v.optional(v.string()),
    ownerDid: v.string(),
    items: v.array(v.object({
      name: v.string(),
      description: v.optional(v.string()),
      priority: v.optional(v.union(v.literal("high"), v.literal("medium"), v.literal("low"))),
      order: v.number(),
    })),
    createdAt: v.number(),
    updatedAt: v.optional(v.number()),
    isPublic: v.optional(v.boolean()), // Allow others to use this template
  })
    .index("by_owner", ["ownerDid"])
    .index("by_public", ["isPublic"]),

  // Push notification subscriptions (web push)
  pushSubscriptions: defineTable({
    userDid: v.string(),
    endpoint: v.string(),
    keys: v.object({
      p256dh: v.string(),
      auth: v.string(),
    }),
    createdAt: v.number(),
  })
    .index("by_user", ["userDid"])
    .index("by_endpoint", ["endpoint"]),

  // Push tokens (native iOS APNs + Android/Web)
  pushTokens: defineTable({
    userDid: v.string(),
    token: v.string(), // APNs device token or web push endpoint
    platform: v.union(v.literal("ios"), v.literal("android"), v.literal("web")),
    // For web push, store subscription details
    webPushKeys: v.optional(v.object({
      p256dh: v.string(),
      auth: v.string(),
    })),
    createdAt: v.number(),
  })
    .index("by_user", ["userDid"])
    .index("by_token", ["token"]),

  // Publications table - did:webvh publication tracking (Phase 4)
  publications: defineTable({
    listId: v.id("lists"),
    webvhDid: v.string(), // did:webvh:...
    publishedAt: v.number(),
    publishedByDid: v.string(), // Owner who published
    status: v.union(v.literal("active"), v.literal("unpublished")),
    didDocument: v.optional(v.string()), // Cached DID document JSON
    didLog: v.optional(v.string()), // DID log for verification
    // Bitcoin anchor tracking
    anchorStatus: v.optional(v.union(v.literal("pending"), v.literal("verified"), v.literal("none"))),
    anchorTxId: v.optional(v.string()), // Bitcoin transaction ID
    anchorBlockHeight: v.optional(v.number()), // Block height where anchor was confirmed
    anchorTimestamp: v.optional(v.number()), // When anchor was confirmed
  })
    .index("by_list", ["listId"])
    .index("by_webvh_did", ["webvhDid"])
    .index("by_status", ["status"]),

  // Single-file hosted sites. These are public, shareable HTML drops with
  // portable did:webvh identity. Kept separate from todo/list publication.
  // `storageId` is the legacy Convex-storage pointer, kept optional only until
  // the bucketBackfill migration runs once on this deploy.
  siteFiles: defineTable({
    storageId: v.optional(v.id("_storage")),
    bucketKey: v.optional(v.string()),
    contentType: v.string(),
    sha256: v.string(),
    byteLength: v.number(),
    createdAt: v.number(),
  })
    .index("by_sha256", ["sha256"]),

  sites: defineTable({
    ownerDid: v.string(),
    scid: v.string(),
    did: v.string(),
    primaryHostnameId: v.optional(v.id("siteHostnames")),
    fileId: v.id("siteFiles"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerDid"])
    .index("by_scid", ["scid"])
    .index("by_file", ["fileId"]),

  siteHostnames: defineTable({
    siteId: v.id("sites"),
    hostname: v.string(),
    kind: v.union(v.literal("boop_sub"), v.literal("custom")),
    status: v.union(
      v.literal("pending"),
      v.literal("active"),
      v.literal("redirected")
    ),
    isPrimary: v.boolean(),
    redirectTo: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    // Cloudflare-tracked fields (custom hostnames only)
    cfHostnameId: v.optional(v.string()),
    cfStatus: v.optional(v.union(
      v.literal("pending"),
      v.literal("active"),
      v.literal("blocked"),
      v.literal("moved"),
      v.literal("deleted"),
    )),
    cfSslStatus: v.optional(v.union(
      v.literal("initializing"),
      v.literal("pending_validation"),
      v.literal("pending_issuance"),
      v.literal("pending_deployment"),
      v.literal("active"),
      v.literal("expired"),
      v.literal("deleted"),
    )),
    verificationErrors: v.optional(v.array(v.string())),
    lastCheckedAt: v.optional(v.number()),
  })
    .index("by_site", ["siteId"])
    .index("by_hostname", ["hostname"])
    .index("by_site_primary", ["siteId", "isPrimary"]),

  siteDidLogEntries: defineTable({
    siteId: v.id("sites"),
    versionId: v.string(),
    entryJsonl: v.string(),
    signedAt: v.number(),
  })
    .index("by_site", ["siteId"])
    .index("by_site_version", ["siteId", "versionId"]),

  siteKeys: defineTable({
    siteId: v.id("sites"),
    keyType: v.union(v.literal("ed25519")),
    publicKeyMultibase: v.string(),
    encryptedPrivateKey: v.string(),
    createdAt: v.number(),
  })
    .index("by_site", ["siteId"]),

  // Files associated with a site (images, sub-pages, CSS, JS, fonts, …).
  // Served at https://<sitehost>/_assets/<fileName>; stored in Railway Bucket
  // under "site-assets/<siteId>/<fileName>". Filename unique per site.
  siteAssets: defineTable({
    siteId: v.id("sites"),
    fileName: v.string(),
    bucketKey: v.string(),
    contentType: v.string(),
    byteLength: v.number(),
    sha256: v.string(),
    createdAt: v.number(),
    updatedAt: v.optional(v.number()),
  })
    .index("by_site", ["siteId"])
    .index("by_site_filename", ["siteId", "fileName"]),

  // Separate from lists so no list projection exposes delivery credentials.
  commentWebhooks: defineTable({
    listId: v.id("lists"),
    url: v.string(),
    secret: v.string(),
  }).index("by_list", ["listId"]),

  // Comments table - threaded discussions on items
  comments: defineTable({
    itemId: v.id("items"),
    userDid: v.string(), // Author of the comment
    text: v.string(),
    credential: actingCredential,
    agentName: v.optional(v.string()),
    needsBrian: v.optional(v.boolean()),
    createdAt: v.number(),
  })
    .index("by_item_agent", ["itemId", "credential.kind"])
    .index("by_item", ["itemId"])
    .index("by_user", ["userDid"]),

  // Subscriptions table - Stripe billing for freemium model
  subscriptions: defineTable({
    userId: v.id("users"), // Reference to users table
    stripeCustomerId: v.string(), // Stripe customer ID
    stripeSubscriptionId: v.optional(v.string()), // Stripe subscription ID (null for free tier)
    plan: v.union(v.literal("free"), v.literal("pro"), v.literal("team")),
    status: v.union(
      v.literal("active"),
      v.literal("canceled"),
      v.literal("past_due"),
      v.literal("trialing"),
      v.literal("incomplete")
    ),
    currentPeriodEnd: v.optional(v.number()), // Timestamp when current billing period ends
    cancelAtPeriodEnd: v.optional(v.boolean()), // Whether subscription will cancel at end of period
    teamSize: v.optional(v.number()), // For team plans: number of seats
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_stripe_customer", ["stripeCustomerId"])
    .index("by_stripe_subscription", ["stripeSubscriptionId"]),

  // Referral codes table - unique invite code per user
  referralCodes: defineTable({
    userId: v.id("users"),
    code: v.string(), // Unique alphanumeric invite code
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_code", ["code"]),

  // Feedback table - in-app user feedback collection
  feedback: defineTable({
    userId: v.id("users"),
    source: v.union(v.literal("in_app"), v.literal("email_reply"), v.literal("ph"), v.literal("hn"), v.literal("twitter"), v.literal("other")),
    category: v.union(v.literal("bug"), v.literal("feature"), v.literal("praise"), v.literal("confusion"), v.literal("churn_risk")),
    body: v.string(),
    status: v.union(v.literal("new"), v.literal("acknowledged"), v.literal("acted_on"), v.literal("wont_fix")),
    respondedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_status", ["status"])
    .index("by_source", ["source"]),

  // Referrals table - tracks successful invite→signup conversions
  referrals: defineTable({
    referralCodeId: v.id("referralCodes"),
    referrerId: v.id("users"), // User who sent the invite
    refereeId: v.id("users"),  // User who signed up via the link
    createdAt: v.number(),
    // Timestamp when 30-day Pro was awarded to both parties (null = not yet awarded)
    proGrantedAt: v.optional(v.number()),
  })
    .index("by_referrer", ["referrerId"])
    .index("by_code", ["referralCodeId"])
    .index("by_referee", ["refereeId"]),

  // Bitcoin anchors table - list/item state anchored to Bitcoin signet (Phase 5 + 6)
  bitcoinAnchors: defineTable({
    // Reference to what is being anchored (list or item)
    listId: v.optional(v.id("lists")),
    itemId: v.optional(v.id("items")),
    // State hash and snapshot
    contentHash: v.string(), // SHA-256 hash of list/item state at anchor time
    stateSnapshot: v.optional(v.string()), // JSON of state at anchor time (for verification)
    // Snapshot format, written only by createAnchorRecordInternal. Absent on every row from before
    // version 3, including any written while the anchor mutations were public; verification trusts
    // this column, never the version inside stateSnapshot.
    snapshotVersion: v.optional(v.number()),
    // Network and status
    network: v.optional(v.union(v.literal("signet"), v.literal("mainnet"), v.literal("regtest"))),
    status: v.union(
      v.literal("pending"), // Anchor requested, awaiting inscription
      v.literal("inscribed"), // Successfully inscribed on Bitcoin
      v.literal("confirmed"), // Inscription confirmed (1+ blocks)
      v.literal("failed") // Inscription failed
    ),
    // Bitcoin transaction data (populated after inscription)
    txid: v.optional(v.string()), // Bitcoin transaction ID
    inscriptionId: v.optional(v.string()), // Ordinals inscription ID
    blockHeight: v.optional(v.number()), // Block height when confirmed
    confirmations: v.optional(v.number()), // Number of confirmations
    // Metadata
    requestedByDid: v.string(), // User who triggered the anchor
    createdAt: v.number(),
    updatedAt: v.optional(v.number()),
    inscribedAt: v.optional(v.number()), // When inscribed to mempool
    confirmedAt: v.optional(v.number()), // When confirmed on-chain
    // Error info for failed anchors
    error: v.optional(v.string()),
  })
    .index("by_list", ["listId"])
    .index("by_item", ["itemId"])
    .index("by_status", ["status"])
    .index("by_txid", ["txid"])
    .index("by_list_created", ["listId", "createdAt"]),

  waitlist: defineTable({
    email: v.string(),
    source: v.optional(v.string()), // e.g. "landing_page"
    createdAt: v.number(),
  }).index("by_email", ["email"]),
});
