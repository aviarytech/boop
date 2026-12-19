import { actorQuery } from "./lib/authenticated";

import type { Doc } from "./_generated/dataModel";
import {
  deriveExplorerRows,
  type DeriveInput,
  type ExplorerRow,
} from "../src/lib/explorer";

export const { public: listOwnedOriginals, internal: listOwnedOriginalsInternal } = actorQuery({
  resources: () => ({}),
  scope: "lists:read",
  args: {},
  handler: async (ctx): Promise<ExplorerRow[]> => {
    const dids = [ctx.actor.did, ctx.actor.legacyDid].filter((did): did is string => !!did);
    const [lists, sites] = await Promise.all([
      Promise.all(dids.map(did => ctx.db.query("lists")
        .withIndex("by_owner", q => q.eq("ownerDid", did)).collect())).then(rows => rows.flat()),
      Promise.all(dids.map(did => ctx.db.query("sites")
        .withIndex("by_owner", q => q.eq("ownerDid", did)).collect())).then(rows => rows.flat()),
    ]);

    // Per-site joins: hostnames.
    const hostnamesBySite = new Map<string, Doc<"siteHostnames">[]>();
    await Promise.all(
      sites.map(async (site) => {
        const hostnames = await ctx.db
          .query("siteHostnames")
          .withIndex("by_site", (q) => q.eq("siteId", site._id))
          .collect();
        hostnamesBySite.set(site._id, hostnames);
      }),
    );

    // Per-list joins: publication, anchors, latest activity, assignee count.
    const publicationsByList = new Map<string, Doc<"publications">>();
    const anchorsByList = new Map<string, Doc<"bitcoinAnchors">[]>();
    const activitiesByList = new Map<string, { createdAt: number }>();
    const assigneesByList = new Map<string, number>();

    await Promise.all(
      lists.map(async (list) => {
        const [pub, anchors, latestActivity, assignments] = await Promise.all([
          ctx.db
            .query("publications")
            .withIndex("by_list", (q) => q.eq("listId", list._id))
            .first(),
          ctx.db
            .query("bitcoinAnchors")
            .withIndex("by_list", (q) => q.eq("listId", list._id))
            .collect(),
          ctx.db
            .query("activities")
            .withIndex("by_list_created", (q) => q.eq("listId", list._id))
            .order("desc")
            .first(),
          ctx.db
            .query("itemAssignees")
            .withIndex("by_list", (q) => q.eq("listId", list._id))
            .collect(),
        ]);

        if (pub) publicationsByList.set(list._id, pub);
        if (anchors.length > 0) anchorsByList.set(list._id, anchors);
        if (latestActivity) activitiesByList.set(list._id, { createdAt: latestActivity.createdAt });

        const uniqueAssignees = new Set<string>();
        // Count the authoritative compact rows without reading full item bodies.
        // Legacy scalar/orphan convergence is a mandatory frontend release gate;
        // before it completes this intentionally retains baseline row-only counts.
        for (const assignment of assignments) uniqueAssignees.add(assignment.assigneeDid);
        if (uniqueAssignees.size > 0) assigneesByList.set(list._id, uniqueAssignees.size);
      }),
    );

    const input: DeriveInput = {
      lists: lists.map((l) => ({
        _id: l._id,
        _creationTime: l._creationTime,
        name: l.name,
        ownerDid: l.ownerDid,
        assetDid: l.assetDid,
      })),
      sites: sites.map((s) => ({
        _id: s._id,
        _creationTime: s._creationTime,
        ownerDid: s.ownerDid,
        primaryHostnameId: s.primaryHostnameId,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        did: s.did,
      })),
      hostnamesBySite,
      publicationsByList,
      anchorsByList,
      activitiesByList,
      assigneesByList,
    };

    // Anchors get the provenance panel's record check. If the hash cannot be computed here, a row
    // that claims to be on chain shows as unverified, never as anchored.
    return await deriveExplorerRows(input);
  },
});
