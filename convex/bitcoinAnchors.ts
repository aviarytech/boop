import { authorizeResources } from "./lib/permissions";
import { actorMutation, actorQuery, actorAction } from "./lib/authenticated";
import { v } from "convex/values";
import { buildAnchorSnapshot, inspectAnchorSnapshot, snapshotHash, snapshotVersion } from "./lib/anchorSnapshot";
import { anchorEvidenceStatus, bitcoinTxid, type AnchorEvidenceStatus } from "../shared/anchorEvidence";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

/**
 * Network configuration for Bitcoin anchoring
 */
const BITCOIN_NETWORK = "regtest" as const;

/**
 * Internal mutation to create an anchor record.
 * Called by the action after computing the hash. Not public: a direct caller could
 * record an arbitrary hash/snapshot instead of the server-computed state.
 */
export const { internal: createAnchorRecordInternal } = actorMutation({
  authority: "owner",
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: {
    listId: v.id("lists"),
    stateHash: v.string(),
    stateSnapshot: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("bitcoinAnchors", {
      listId: args.listId,
      contentHash: args.stateHash,
      network: BITCOIN_NETWORK,
      status: "pending",
      requestedByDid: ctx.actor.did,
      createdAt: Date.now(),
      stateSnapshot: args.stateSnapshot,
    });
  },
});

/**
 * Update anchor status after Bitcoin inscription.
 * Internal only: inscription status, txid and confirmations come from the inscription
 * path, never from a list owner or agent key asserting them.
 */
export const { internal: updateAnchorStatusInternal } = actorMutation({
  authority: "owner",
  resources: args => ({ anchors: [args.anchorId] }),
  scope: "items:write",
  args: {
    anchorId: v.id("bitcoinAnchors"),
    status: v.union(
      v.literal("pending"),
      v.literal("inscribed"),
      v.literal("confirmed"),
      v.literal("failed")
    ),
    txid: v.optional(v.string()),
    inscriptionId: v.optional(v.string()),
    blockHeight: v.optional(v.number()),
    confirmations: v.optional(v.number()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { anchorId, status, ...updates } = args;
    const now = Date.now();
    await ctx.db.patch(anchorId, {
      status,
      ...updates,
      updatedAt: now,
      ...(status === "inscribed" ? { inscribedAt: now } : {}),
      ...(status === "confirmed" ? { confirmedAt: now } : {}),
    });
  },
});

async function readChecklist(ctx: QueryCtx, listId: Id<"lists">) {
  const list = await ctx.db.get(listId);
  if (!list) return null;
  const items = await ctx.db.query("items").withIndex("by_list", (q) => q.eq("listId", listId)).collect();
  return { list, items };
}

/** The existing list data endpoint returns the checklist without action-record metadata. */
export const { public: getListDataForAnchor, internal: getListDataForAnchorInternal } = actorQuery({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:read",
  args: { listId: v.id("lists") },
  handler: (ctx, { listId }) => readChecklist(ctx, listId),
});

export const { internal: getSnapshotDataInternal } = actorQuery({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:read",
  args: { listId: v.id("lists") },
  handler: async (ctx, { listId }) => {
    const checklist = await readChecklist(ctx, listId);
    if (!checklist) return null;
    const [actionRecords, assignments, tags] = await Promise.all([
      ctx.db.query("actionRecords").withIndex("by_list", (q) => q.eq("listId", listId)).collect(),
      ctx.db.query("itemAssignees").withIndex("by_list", (q) => q.eq("listId", listId)).collect(),
      ctx.db.query("tags").withIndex("by_list", (q) => q.eq("listId", listId)).collect(),
    ]);
    return {
      ...checklist,
      actionRecords: actionRecords.map(({ _id, itemId, digest, signature, verificationMethod }) =>
        ({ _id, itemId, digest, signature, verificationMethod })),
      assignments: assignments.map(({ itemId, assigneeDid }) => ({ itemId, assigneeDid })),
      tags: tags.map(({ _id, name, color }) => ({ _id, name, color })),
    };
  },
});

/**
 * Save a canonical checklist snapshot for a later Bitcoin inscription.
 */
export const { public: anchorListState, internal: anchorListStateInternal } = actorAction({
  authority: "owner",
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: {
    listId: v.id("lists"),
  },
  handler: async (ctx, args): Promise<{ anchorId: Id<"bitcoinAnchors">; stateHash: string; status: string }> => {
    // 1. Fetch list data
    const data = await ctx.runQuery(internal.bitcoinAnchors.getSnapshotDataInternal, {
      ...ctx.credentials,
      listId: args.listId,
    });

    if (!data) {
      throw new Error("List not found");
    }

    const { list } = data;

    // 2. Verify user has access (owner)
    if (![ctx.actor.did, ctx.actor.legacyDid].includes(list.ownerDid)) {
      throw new Error("Only the owner can anchor list state");
    }

    // 3. Build canonical state and compute hash
    if (list.kind === "note") throw new Error("Only checklists support snapshots");
    const canonicalState = buildAnchorSnapshot(data);
    const stateHash = await snapshotHash(canonicalState);

    // 4. Create anchor record
    const anchorId = await ctx.runMutation(internal.bitcoinAnchors.createAnchorRecordInternal, {
      ...ctx.credentials,
      listId: args.listId,
      stateHash,
      stateSnapshot: canonicalState,
    });

    // Real submission remains a separate workflow. The explicit demo flag
    // writes a recognizable legacy simulation marker for the provenance UI.
    if (process.env.SIMULATE_BITCOIN_ANCHOR === "true") {
      const simulatedTxid = `signet:${stateHash.substring(0, 16)}:${Date.now()}`;
      const simulatedInscriptionId = `${simulatedTxid}i0`;

      await ctx.runMutation(internal.bitcoinAnchors.updateAnchorStatusInternal, {
        ...ctx.credentials,
        anchorId,
        status: "inscribed",
        txid: simulatedTxid,
        inscriptionId: simulatedInscriptionId,
      });

      return { anchorId, stateHash, status: "simulated" };
    }

    return { anchorId, stateHash, status: "pending" };
  },
});

/**
 * Get all anchors for a list.
 */
export const { public: getListAnchors, internal: getListAnchorsInternal } = actorQuery({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:read",
  args: { listId: v.id("lists") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("bitcoinAnchors")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .order("desc")
      .collect();
  },
});

/**
 * Get all Bitcoin anchors for a specific item
 */
export const { public: getItemAnchors, internal: getItemAnchorsInternal } = actorQuery({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:read",
  args: { itemId: v.id("items") },
  handler: async (ctx, { itemId }) => {
    const anchors = await ctx.db
      .query("bitcoinAnchors")
      .withIndex("by_item", (q) => q.eq("itemId", itemId))
      .collect();
    
    const accessible = [];
    for (const anchor of anchors) {
      try { await authorizeResources(ctx, ctx.actor, { anchors: [anchor._id] }); accessible.push(anchor); }
      catch { /* Private anchors are omitted from collections. */ }
    }
    return accessible;
  },
});

/**
 * Get anchor by transaction ID
 */
export const { public: getAnchorByTxid, internal: getAnchorByTxidInternal } = actorQuery({
  resources: () => ({}),
  scope: "items:read",
  args: { txid: v.string() },
  handler: async (ctx, { txid }) => {
    const anchor = await ctx.db
      .query("bitcoinAnchors")
      .withIndex("by_txid", (q) => q.eq("txid", txid))
      .first();
    
    if (anchor) {
      try { await authorizeResources(ctx, ctx.actor, { anchors: [anchor._id] }); }
      catch { return null; }
    }
    return anchor;
  },
});

/**
 * Get the latest anchor for a list.
 */
export const { public: getLatestAnchor, internal: getLatestAnchorInternal } = actorQuery({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:read",
  args: { listId: v.id("lists") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("bitcoinAnchors")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .order("desc")
      .first();
  },
});

/**
 * Get all pending anchors (for background processing)
 */
export const { public: getPendingAnchors, internal: getPendingAnchorsInternal } = actorQuery({
  resources: () => ({}),
  scope: "items:read",
  args: {},
  handler: async (ctx) => {
    const anchors = await ctx.db
      .query("bitcoinAnchors")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    
    const accessible = [];
    for (const anchor of anchors) {
      try { await authorizeResources(ctx, ctx.actor, { anchors: [anchor._id] }); accessible.push(anchor); }
      catch { /* Private anchors are omitted from collections. */ }
    }
    return accessible;
  },
});

/**
 * Get anchor by ID.
 */
export const { public: getAnchor, internal: getAnchorInternal } = actorQuery({
  resources: args => ({ anchors: [args.anchorId] }),
  scope: "items:read",
  args: { anchorId: v.id("bitcoinAnchors") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.anchorId);
  },
});

/**
 * Verify anchor against current list state.
 */
export const { public: verifyAnchorState, internal: verifyAnchorStateInternal } = actorAction({
  authority: "read",
  resources: args => ({ anchors: [args.anchorId] }),
  scope: "items:read",
  args: {
    anchorId: v.id("bitcoinAnchors"),
  },
  handler: async (ctx, args): Promise<{ valid: boolean; simulated: boolean; evidence: AnchorEvidenceStatus; currentHash: string | null; anchoredHash: string; stateChanged: boolean | null }> => {
    // Get the anchor
    const anchor = await ctx.runQuery(internal.bitcoinAnchors.getAnchorInternal, {
      ...ctx.credentials,
      anchorId: args.anchorId,
    });

    if (!anchor) {
      throw new Error("Anchor not found");
    }

    if (!anchor.listId) {
      throw new Error("Anchor has no associated list");
    }

    // Get current list state
    const data = await ctx.runQuery(internal.bitcoinAnchors.getSnapshotDataInternal, {
      ...ctx.credentials,
      listId: anchor.listId,
    });

    if (!data) {
      throw new Error("List not found");
    }

    const version = snapshotVersion(anchor.stateSnapshot);
    const { integrity, ...comparison } = await inspectAnchorSnapshot(anchor, data);

    let evidence = anchorEvidenceStatus(anchor);
    if (evidence !== "simulated" && evidence !== "failed") {
      if (!integrity) evidence = "unverifiable";
      else if (anchor.network === "regtest" && bitcoinTxid(anchor.txid) && anchor.inscriptionId && version) {
        evidence = await ctx.runAction(internal.anchorBitcoinEvidence.verify, {
          txid: anchor.txid, inscriptionId: anchor.inscriptionId, hash: anchor.contentHash, version,
        });
      }
    }

    return { ...comparison, valid: evidence === "verified", simulated: evidence === "simulated", evidence };
  },
});
