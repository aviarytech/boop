/**
 * Pure logic for the Originals Explorer.
 *
 * NOTE: This module must remain Node-safe — no DOM globals (window, localStorage).
 * DOM-coupled helpers live in src/lib/explorerColumns.ts.
 */
import { anchorCheckKey, anchorDisplayState, checkAnchorRows, type AnchorDisplayState } from "./anchorDisplay";

export type ExplorerSource = "list" | "site";
export type ExplorerLayer = "did:vh" | "did:webvh" | "did:btco";
/** "unverified": the list's anchor claims to be on Bitcoin but fails the record check. */
export type ExplorerVerification = "verified" | "anchored" | "pending" | "unverified" | "none";

export interface ExplorerRow {
  id: string;
  source: ExplorerSource;
  sourceId: string;
  title: string;
  identifier: string | null;
  layer: ExplorerLayer;
  verification: ExplorerVerification;
  collaborators?: number;
  anchorTxId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ExplorerFilters {
  kind: ExplorerSource[];
  layer: ExplorerLayer[];
  verify: ExplorerVerification[];
  q: string;
}

export type ExplorerSortKey = "updated" | "created" | "title";
export type ExplorerSortDir = "asc" | "desc";

export interface ExplorerSort {
  key: ExplorerSortKey;
  dir: ExplorerSortDir;
}

// Raw input shapes (mirroring Convex docs at runtime; keep loose for testability).
interface RawList {
  _id: string;
  _creationTime: number;
  name: string;
  ownerDid: string;
  assetDid?: string;
}

interface RawSite {
  _id: string;
  _creationTime: number;
  ownerDid: string;
  primaryHostnameId?: string;
  createdAt: number;
  updatedAt: number;
  did: string;
}

interface RawHostname {
  _id: string;
  siteId: string;
  hostname: string;
  kind: "boop_sub" | "custom";
  cfStatus?: string;
  isPrimary: boolean;
}

interface RawPublication {
  status: "active" | "unpublished";
  webvhDid: string;
  anchorTxId?: string;
  anchorStatus?: string;
}

interface RawAnchor {
  _id: string;
  status: "pending" | "inscribed" | "confirmed" | "failed";
  contentHash: string;
  stateSnapshot?: string;
  snapshotVersion?: number;
  confirmedAt?: number;
  inscribedAt?: number;
  _creationTime?: number;
  txid?: string;
}

interface RawActivity {
  createdAt: number;
}

export interface DeriveInput {
  lists: RawList[];
  sites: RawSite[];
  hostnamesBySite: Map<string, RawHostname[]>;
  publicationsByList: Map<string, RawPublication>;
  anchorsByList: Map<string, RawAnchor[]>;
  activitiesByList: Map<string, RawActivity>;
  assigneesByList: Map<string, number>;
}

/**
 * Explorer rows for a set of lists and sites. A list's anchors go through the same record check as
 * the provenance panel (`checkAnchorRows` / `anchorDisplayState`), so a row is "anchored" only for a
 * confirmed anchor that passes it, and "unverified" when one that claims to be on chain fails it.
 */
export async function deriveExplorerRows(input: DeriveInput): Promise<ExplorerRow[]> {
  const rows: ExplorerRow[] = [];

  for (const list of input.lists) {
    const anchors = input.anchorsByList.get(list._id) ?? [];
    const checks = await checkAnchorRows(anchors);
    rows.push(deriveListRow(list, input, anchors.map((a) => ({ a, state: anchorDisplayState(a, checks[anchorCheckKeyFor(a)]) }))));
  }
  for (const site of input.sites) {
    rows.push(deriveSiteRow(site, input));
  }

  rows.sort(compareExplorerRows({ key: "updated", dir: "desc" }));
  return rows;
}

type CheckedAnchor = { a: RawAnchor; state: AnchorDisplayState };

function deriveListRow(list: RawList, input: DeriveInput, anchors: CheckedAnchor[]): ExplorerRow {
  const pub = input.publicationsByList.get(list._id);
  const isPublished = pub?.status === "active";

  const confirmed = anchors
    .filter(({ state }) => state === "confirmed")
    .map(({ a }) => a)
    .sort((a, b) => anchorSortKey(b) - anchorSortKey(a))[0];
  // Otherwise the newest real anchor decides. Simulated anchors never claimed Bitcoin and failed ones
  // never will, so neither counts. A row that claims to be on chain (inscribed or confirmed) but fails
  // the record check (legacy, a txid that is not a transaction, a snapshot that does not hash to
  // contentHash) makes the list "unverified"; a pending or genuine inscribed one makes it "pending".
  const newest = anchors
    .filter(({ state }) => state !== "simulated" && state !== "failed")
    .sort((x, y) => anchorAge(y.a) - anchorAge(x.a))[0];

  let verification: ExplorerVerification = "none";
  if (confirmed) {
    verification = "anchored";
  } else if (newest?.state === "pending" || newest?.state === "inscribed") {
    verification = "pending";
  } else if (newest && (newest.a.status === "inscribed" || newest.a.status === "confirmed")) {
    verification = "unverified";
  }

  const activity = input.activitiesByList.get(list._id);
  const updatedAt = Math.max(list._creationTime, activity?.createdAt ?? 0);

  return {
    id: `list:${list._id}`,
    source: "list",
    sourceId: list._id,
    title: list.name,
    identifier: isPublished ? pub.webvhDid : null,
    layer: isPublished ? "did:webvh" : "did:vh",
    verification,
    collaborators: input.assigneesByList.get(list._id),
    anchorTxId: confirmed?.txid,
    createdAt: list._creationTime,
    updatedAt,
  };
}

function anchorCheckKeyFor(a: RawAnchor): string {
  return anchorCheckKey({ ...a, txid: a.txid ?? null });
}

/** When the anchor row was written. `_creationTime` is set by Convex, so it is preferred over the timestamps the row carries. */
function anchorAge(a: RawAnchor): number {
  return a._creationTime ?? anchorSortKey(a);
}

function anchorSortKey(a: RawAnchor): number {
  return a.confirmedAt ?? a.inscribedAt ?? a._creationTime ?? 0;
}

function deriveSiteRow(site: RawSite, input: DeriveInput): ExplorerRow {
  const allHostnames = input.hostnamesBySite.get(site._id) ?? [];
  const primary =
    site.primaryHostnameId != null
      ? allHostnames.find((h) => h._id === site.primaryHostnameId)
      : undefined;

  const title = primary?.hostname ?? "Untitled page";
  const identifier = primary?.hostname ?? null;

  const primaryIsActiveCustom =
    primary != null && primary.kind === "custom" && primary.cfStatus === "active";
  const anyCustomPending = allHostnames.some(
    (h) => h.kind === "custom" && h.cfStatus !== "active",
  );

  let verification: ExplorerVerification = "none";
  if (primaryIsActiveCustom) {
    verification = "verified";
  } else if (anyCustomPending) {
    verification = "pending";
  }

  return {
    id: `site:${site._id}`,
    source: "site",
    sourceId: site._id,
    title,
    identifier,
    layer: "did:webvh",
    verification,
    createdAt: site._creationTime,
    updatedAt: site.updatedAt,
  };
}

export function applyExplorerFilters(rows: ExplorerRow[], f: ExplorerFilters): ExplorerRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((row) => {
    if (f.kind.length > 0 && !f.kind.includes(row.source)) return false;
    if (f.layer.length > 0 && !f.layer.includes(row.layer)) return false;
    if (f.verify.length > 0 && !f.verify.includes(row.verification)) return false;
    if (q.length > 0) {
      const haystack = `${row.title} ${row.identifier ?? ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export function compareExplorerRows(sort: ExplorerSort) {
  return (a: ExplorerRow, b: ExplorerRow): number => {
    let primary = 0;
    if (sort.key === "updated") primary = a.updatedAt - b.updatedAt;
    else if (sort.key === "created") primary = a.createdAt - b.createdAt;
    else primary = a.title.localeCompare(b.title);

    if (sort.dir === "desc") primary = -primary;
    if (primary !== 0) return primary;

    // Tiebreaker: id ascending (always)
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}

// URL params ---------------------------------------------------------------

export function encodeFiltersToParams(f: ExplorerFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (f.kind.length > 0) params.set("kind", f.kind.join(","));
  if (f.layer.length > 0) params.set("layer", f.layer.join(","));
  if (f.verify.length > 0) params.set("verify", f.verify.join(","));
  if (f.q.length > 0) params.set("q", f.q);
  return params;
}

const VALID_KINDS = new Set<ExplorerSource>(["list", "site"]);
const VALID_LAYERS = new Set<ExplorerLayer>(["did:vh", "did:webvh", "did:btco"]);
const VALID_VERIFY = new Set<ExplorerVerification>(["verified", "anchored", "pending", "unverified", "none"]);

export function decodeFiltersFromParams(p: URLSearchParams): ExplorerFilters {
  const split = (raw: string | null) => (raw ? raw.split(",") : []);
  return {
    kind: split(p.get("kind")).filter((v): v is ExplorerSource => VALID_KINDS.has(v as ExplorerSource)),
    layer: split(p.get("layer")).filter((v): v is ExplorerLayer => VALID_LAYERS.has(v as ExplorerLayer)),
    verify: split(p.get("verify")).filter((v): v is ExplorerVerification => VALID_VERIFY.has(v as ExplorerVerification)),
    q: p.get("q") ?? "",
  };
}
