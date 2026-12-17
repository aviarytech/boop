import { anchorExplorerUrl } from "../../convex/lib/anchorSnapshot";
import {
  anchorCheckKey,
  anchorDisplayState,
  anchorStateLabel,
  anchoredEventLabel,
  checkAnchorRows,
  isShownOnBitcoin,
  type AnchorDisplayState,
  type AnchorRowCheck,
} from "../lib/anchorDisplay";
import { legacyActionEvidence } from "../../shared/legacyActionEvidence";
import { Icon, type IconName } from "./ui/Icon";
import {
  describeActionRecord,
  verifyActionRecord,
  type ActionAuthor,
  type ActionRecordEvidence,
  type ActionType,
} from "../../shared/actionRecord";
import { inspectAuthorDid } from "../lib/authorDid";
import { authorDidLogUrl } from "../lib/webvh";
/**
 * ProvenanceInfo - Shows Originals DID/provenance chain information
 * 
 * Displays the backing Originals identity for lists and items:
 * - List DID (assetDid), owner DID, creation timestamp
 * - Item creator, creation/modification timestamps
 * - VC proofs for ownership and actions
 * - Bitcoin anchor status and timeline
 * 
 * Makes the decentralized identity and provenance chain visible to users.
 */

import { useEffect, useRef, useState } from "react";
import { useQuery } from "../lib/authenticatedConvex";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useSettings } from "../hooks/useSettings";
import { useListVerification, type ListVerificationState } from "../hooks/useListVerification";

interface ListProvenanceProps {
  list: Doc<"lists">;
}

interface ItemProvenanceProps {
  item: Doc<"items">;
}

/**
 * Truncate a DID for display, keeping prefix and tail
 */
function truncateDid(did: string, prefixLen = 16, tailLen = 6): string {
  if (did.length <= prefixLen + tailLen + 3) return did;
  return `${did.slice(0, prefixLen)}...${did.slice(-tailLen)}`;
}

/**
 * Format timestamp for display
 */
function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Format relative time for timeline
 */
function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return formatDate(timestamp);
}

type HapticPattern = 'light' | 'medium' | 'heavy' | 'success' | 'error' | 'warning';
type HapticFn = (pattern?: HapticPattern) => void;

/**
 * Copy text to clipboard with haptic feedback
 */
async function copyToClipboard(text: string, haptic: HapticFn): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    haptic("success");
    return true;
  } catch {
    haptic("error");
    return false;
  }
}

/**
 * Individual DID row with copy functionality
 */
function DidRow({ 
  label, 
  did, 
  displayName,
  haptic 
}: { 
  label: string; 
  did: string;
  displayName?: string | null;
  haptic: HapticFn;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const success = await copyToClipboard(did, haptic);
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="flex items-start justify-between gap-2 py-2">
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-[var(--boop-muted)] mb-0.5">
          {label}
        </div>
        <div className="flex items-center gap-2">
          {displayName && (
            <span className="text-sm text-[var(--boop-ink)] font-medium">
              {displayName}
            </span>
          )}
          <code className="text-xs text-[var(--boop-muted)] bg-[var(--boop-panel)] px-1.5 py-0.5 rounded font-mono break-all">
            {truncateDid(did)}
          </code>
        </div>
      </div>
      <button
        onClick={handleCopy}
        className={`flex-shrink-0 p-1.5 rounded transition-colors ${
          copied
            ? "bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)]"
            : "hover:bg-[var(--boop-panel)] text-gray-400 hover:text-[var(--boop-muted)]"
        }`}
        title={copied ? "Copied!" : "Copy full DID"}
        aria-label={copied ? "Copied!" : `Copy ${label}`}
      >
        {copied ? (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        ) : (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        )}
      </button>
    </div>
  );
}

/**
 * Timestamp row
 */
function TimestampRow({ label, timestamp }: { label: string; timestamp: number }) {
  return (
    <div className="py-2">
      <div className="text-xs font-medium text-[var(--boop-muted)] mb-0.5">
        {label}
      </div>
      <div className="text-sm text-[var(--boop-ink)]">
        {formatDate(timestamp)}
      </div>
    </div>
  );
}

function OriginalVerificationRow({ state }: { state: ListVerificationState }) {
  // Every state says something, so a list with no Original is never mistaken
  // for one whose history simply wasn't shown.
  const [icon, text, tone] =
    state.status === "absent"
      ? [null, state.legacy
          ? "Made before Originals 6. Its owner re-mints it when they open it."
          : "Not an Original yet. It's minted when its owner next opens it.",
        "text-[var(--boop-muted)]"]
      : state.status === "checking"
        ? ["clock", "Verifying signed history…", "text-[var(--boop-muted)]"]
        : state.status === "verified"
          ? ["checkCircle", `Signed history verified, as of version ${state.checkpoint.split("-")[0]}`, "text-[var(--boop-accent)]"]
          : ["alert", `Signed history failed verification: ${state.detail}`, "text-red-600 dark:text-red-400"];

  return (
    <div className="py-2">
      <div className="text-xs font-medium text-[var(--boop-muted)] mb-1">
        Signed History
      </div>
      <div className={`text-sm flex items-start gap-1.5 ${tone}`}>
        {icon && <Icon name={icon as IconName} className="w-4 h-4 mt-0.5" />}
        <span>{text}</span>
      </div>
    </div>
  );
}

/**
 * Collapsible wrapper for provenance info
 */
function ProvenanceSection({
  title,
  children,
  defaultOpen = false
}: { 
  title: string; 
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <div className="border border-[var(--boop-line)] rounded-xl overflow-hidden">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between px-4 py-3 bg-[var(--boop-panel)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] transition-colors"
        aria-expanded={isOpen}
      >
        <div className="flex items-center gap-2">
          <svg 
            className="w-5 h-5 text-amber-500" 
            fill="none" 
            stroke="currentColor" 
            viewBox="0 0 24 24"
          >
            <path 
              strokeLinecap="round" 
              strokeLinejoin="round" 
              strokeWidth={2} 
              d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" 
            />
          </svg>
          <span className="text-sm font-medium text-[var(--boop-ink)]">
            {title}
          </span>
        </div>
        <svg
          className={`w-5 h-5 text-gray-400 transition-transform ${isOpen ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {isOpen && (
        <div className="px-4 py-2 divide-y divide-[var(--boop-line)]">
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * The display state of each anchor row. A row that claims inscribed or confirmed is "checking" until
 * its record check finishes, and "unverified" if the check rejects it: never "on Bitcoin" on its say-so.
 */
function useAnchorDisplayStates(anchors: readonly Doc<"bitcoinAnchors">[] | undefined): (anchor: Doc<"bitcoinAnchors">) => AnchorDisplayState {
  const [checks, setChecks] = useState<Record<string, AnchorRowCheck>>({});
  useEffect(() => {
    if (!anchors?.length) return;
    let cancelled = false;
    void checkAnchorRows(anchors).then((result) => {
      if (!cancelled) setChecks(result);
    });
    return () => {
      cancelled = true;
    };
  }, [anchors]);
  return (anchor) => anchorDisplayState(anchor, checks[anchorCheckKey(anchor)]);
}

/**
 * Bitcoin anchor status badge
 */
function AnchorStatusBadge({ state }: { state: AnchorDisplayState }) {
  const neutral = { bg: "bg-[var(--boop-panel)]", text: "text-[var(--boop-muted)]" };
  const stateConfig: Record<AnchorDisplayState, { bg: string; text: string; icon: IconName; label: string }> = {
    // A simulated anchor never reached Bitcoin, whatever its stored status says.
    simulated: { ...neutral, icon: "x", label: "Simulated, not on Bitcoin" },
    checking: { ...neutral, icon: "clock", label: "Checking" },
    "unverified-legacy": { ...neutral, icon: "x", label: "Unverified (older format)" },
    unverified: { ...neutral, icon: "x", label: "Unverified" },
    // Plain HTTP: the hash can't be checked here, so the row is neither confirmed nor rejected.
    unchecked: { ...neutral, icon: "clock", label: anchorStateLabel("unchecked") },
    pending: {
      bg: "bg-yellow-100 dark:bg-yellow-900/30",
      text: "text-yellow-700 dark:text-yellow-400",
      icon: "clock",
      label: "Pending",
    },
    inscribed: {
      bg: "bg-amber-100 dark:bg-amber-900/30",
      text: "text-amber-800 dark:text-amber-400",
      icon: "pencil",
      label: "Inscribed",
    },
    failed: {
      bg: "bg-red-100 dark:bg-red-900/30",
      text: "text-red-700 dark:text-red-400",
      icon: "x",
      label: "Failed",
    },
    confirmed: {
      bg: "bg-[var(--boop-accent-soft)]",
      text: "text-[var(--boop-accent-ink)]",
      icon: "check",
      label: "Confirmed",
    },
  };

  const config = stateConfig[state];

  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${config.bg} ${config.text}`}>
      <Icon name={config.icon} className="w-3 h-3" />
      <span>{config.label}</span>
    </span>
  );
}

/**
 * Bitcoin anchor row with link to block explorer
 */
function BitcoinAnchorRow({ anchor, state }: { anchor: Doc<"bitcoinAnchors">; state: AnchorDisplayState }) {
  // Only an anchor that passed the record check links to an explorer. A simulated txid
  // (SIMULATE_BITCOIN_ANCHOR) is not a Bitcoin transaction, and an unverified row is not shown as one.
  // Links go to the anchor's own network (signet anchors go to mempool.space/signet).
  const onBitcoin = isShownOnBitcoin(state);
  const explorerUrl = onBitcoin ? anchorExplorerUrl(anchor) : null;
  const txidNote =
    state === "simulated" ? " (simulated, not on Bitcoin)"
    : state === "unverified" || state === "unverified-legacy" ? " (not verified)"
    : state === "unchecked" ? " (not checked)"
    : "";

  return (
    <div className="py-3">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs font-medium text-[var(--boop-muted)]">
          ₿ Bitcoin Anchor
        </div>
        <AnchorStatusBadge state={state} />
      </div>
      
      {anchor.txid && (
        <div className="mb-2">
          <div className="text-xs text-[var(--boop-muted)] mb-0.5">
            Transaction ID{txidNote}
          </div>
          <div className="flex items-center gap-2">
            <code className="text-xs text-[var(--boop-muted)] bg-[var(--boop-panel)] px-1.5 py-0.5 rounded font-mono">
              {truncateDid(anchor.txid, 12, 8)}
            </code>
            {explorerUrl && (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-amber-600 dark:text-amber-400 hover:underline flex items-center gap-1"
              >
                View on Mempool
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                </svg>
              </a>
            )}
          </div>
        </div>
      )}

      {/* Block height, confirmations and the confirmed date are the row's own claims: shown only once it passes the check. */}
      {onBitcoin && anchor.blockHeight && (
        <div className="mb-2">
          <div className="text-xs text-[var(--boop-muted)] mb-0.5">
            Block Height
          </div>
          <div className="text-sm text-[var(--boop-ink)]">
            #{anchor.blockHeight.toLocaleString()}
            {anchor.confirmations !== undefined && (
              <span className="text-xs text-[var(--boop-muted)] ml-2">
                ({anchor.confirmations} confirmations)
              </span>
            )}
          </div>
        </div>
      )}

      <div className="text-xs text-[var(--boop-muted)]">
        Requested {formatRelativeTime(anchor.createdAt)}
        {onBitcoin && anchor.confirmedAt && (
          <span> • Confirmed {formatRelativeTime(anchor.confirmedAt)}</span>
        )}
      </div>
    </div>
  );
}

/**
 * VC Proof display
 */
function VcProofRow({ 
  label, 
  issuer, 
  issuanceDate,
  displayName,
  haptic 
}: { 
  label: string; 
  issuer: string;
  issuanceDate: number;
  displayName?: string | null;
  haptic: HapticFn;
}) {
  return (
    <div className="py-3">
      <div className="flex items-center gap-2 mb-2">
        <svg className="w-4 h-4 text-[var(--boop-accent)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6M6 3h9l3 3v15H6z" />
        </svg>
        <span className="text-xs font-medium text-[var(--boop-ink)]">
          {label}
        </span>
      </div>
      <DidRow 
        label="Issued by" 
        did={issuer} 
        displayName={displayName}
        haptic={haptic} 
      />
      <div className="text-xs text-[var(--boop-muted)] mt-1">
        Issued {formatDate(issuanceDate)}
      </div>
    </div>
  );
}

type StoredActionRecord = FunctionReturnType<typeof api.actionRecords.getItemActionRecords>[number];

const ACTION_RECORD_LABELS: Record<ActionType, string> = {
  "item.created": "Creation record",
  "item.completed": "Completion record",
  "item.reopened": "Reopen record",
  "item.updated": "Edit record",
  "list.created": "List creation record",
  "list.renamed": "Rename record",
};

/**
 * verified: the signature checks out under the `#orig-1` assertion key of the
 *   author's did:webvh at the version the record names, with the DID log
 *   fetched from the domain the DID names and validated in this browser.
 * unresolved: that DID log could not be fetched or did not validate here, so
 *   only boop's check at receipt stands.
 * invalid: the stored signature does not verify.
 */
type SignatureCheck = "verified" | "unresolved" | "invalid";

type AuthorLogCache = Map<string, Promise<string | null>>;

/** The author's did.jsonl from the domain the DID names, validated as an author DID log. One fetch per DID per panel. */
function resolveAuthorLog(did: string, cache: AuthorLogCache): Promise<string | null> {
  let pending = cache.get(did);
  if (!pending) {
    pending = (async () => {
      try {
        const response = await fetch(authorDidLogUrl(did));
        if (!response.ok) return null;
        const jsonl = await response.text();
        const inspected = await inspectAuthorDid(jsonl);
        return inspected.problems.length === 0 && inspected.did === did ? jsonl : null;
      } catch {
        return null;
      }
    })();
    cache.set(did, pending);
  }
  return pending;
}

async function checkSignedRecord(record: ActionRecordEvidence, author: ActionAuthor, cache: AuthorLogCache): Promise<SignatureCheck> {
  const log = await resolveAuthorLog(author.did, cache);
  if (log === null) return "unresolved";
  const result = await verifyActionRecord(record, { resolveDidLog: () => log, expected: { ownerDid: author.did } });
  return result.verified ? "verified" : "invalid";
}

/** Signature checks fetch and verify, so they run in an effect, keyed by record. */
function useSignatureChecks(records: StoredActionRecord[] | undefined): Record<string, SignatureCheck> {
  const [checks, setChecks] = useState<Record<string, SignatureCheck>>({});
  const cache = useRef<AuthorLogCache>(new Map());

  useEffect(() => {
    let cancelled = false;
    const signed = (records ?? []).filter((record) => record.status === "signed");
    if (signed.length === 0) return;
    void Promise.all(signed.map(async (record) => {
      const author = describeActionRecord(record)?.author;
      return [record._id, author ? await checkSignedRecord(record, author, cache.current) : "invalid"] as const;
    })).then((entries) => {
      if (!cancelled) setChecks(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [records]);

  return checks;
}

function actionRecordPresentation(
  record: StoredActionRecord,
  check: SignatureCheck | undefined
): { status: string; detail: string; tone: string } {
  const neutral = "text-[var(--boop-muted)]";
  const bad = "text-red-600 dark:text-red-400";
  if (record.status === "pending") {
    return { status: "Pending signature", detail: "Waiting for this record to be signed.", tone: neutral };
  }
  if (record.status === "failed") {
    return {
      status: "Signing failed",
      detail: `A signature was offered and did not verify${record.error ? ` (${record.error})` : ""}, so this record carries no signature.`,
      tone: bad,
    };
  }
  if (record.status === "unsigned") {
    return { status: "Unsigned", detail: "No signature exists for this record. It is boop's own account of what happened.", tone: neutral };
  }
  if (check === "invalid") {
    return { status: "Signature check failed", detail: "The stored signature does not match this record. Treat it as unverified.", tone: bad };
  }
  return {
    status: "Signed",
    detail: check === "verified"
      ? "Signature verified in this browser against the author's DID key, resolved from the DID's own domain."
      : check === "unresolved"
        ? "boop verified this signature when it was recorded. The author's DID could not be resolved from its domain just now, so it is not independently verified here."
        : "Checking signature…",
    tone: "text-[var(--boop-accent-ink)]",
  };
}

/**
 * One action record with its truthful signing status: the signed statement,
 * then what boop attests about it (unsigned).
 */
function ActionRecordRow({
  record,
  check,
  displayNames,
  haptic,
}: {
  record: StoredActionRecord;
  check: SignatureCheck | undefined;
  displayNames: Record<string, { displayName: string | null }> | undefined;
  haptic: HapticFn;
}) {
  const described = describeActionRecord(record);
  if (!described) {
    return <div className="py-3 text-xs text-[var(--boop-muted)]">Unreadable action record</div>;
  }
  const { status, detail, tone } = actionRecordPresentation(record, check);
  const credential = described.credential
    ? described.credential.kind === "webhook"
      ? `${described.credential.id === "github" ? "GitHub" : described.credential.id} webhook`
      : `${described.credential.kind === "apiKey" ? "API key" : "signed-in session"} …${described.credential.id.slice(-6)}`
    : null;
  const attested = [
    credential ? `Via ${credential}` : null,
    described.occurredAt !== undefined ? `Recorded ${formatDate(described.occurredAt)}` : null,
  ].filter((part): part is string => part !== null);

  return (
    <div className="py-3">
      <div className="flex items-center gap-2 mb-1">
        <svg className="w-4 h-4 text-[var(--boop-accent)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6M6 3h9l3 3v15H6z" />
        </svg>
        <span className="text-xs font-medium text-[var(--boop-ink)]">
          {ACTION_RECORD_LABELS[described.action]}
        </span>
      </div>
      <div className={`text-sm ${tone}`}>{status}</div>
      <div className="text-xs text-[var(--boop-muted)] mt-0.5">{detail}</div>
      <DidRow
        label="Authorized by"
        did={described.ownerDid}
        displayName={displayNames?.[described.ownerDid]?.displayName ?? null}
        haptic={haptic}
      />
      {described.author && record.status === "signed" && (
        <div className="text-xs text-[var(--boop-muted)]">
          Signed by key #{described.author.verificationMethod.split("#")[1]} of this DID (version {described.author.versionId})
          {described.signedAt !== undefined && <span> • {formatDate(described.signedAt)}</span>}
        </div>
      )}
      {attested.length > 0 && (
        <div className="text-xs text-[var(--boop-muted)]">
          {attested.join(" • ")} <span className="italic">(boop's record, unsigned)</span>
        </div>
      )}
    </div>
  );
}

function ActionRecordList({
  records,
  displayNames,
  haptic,
}: {
  records: StoredActionRecord[] | undefined;
  displayNames: Record<string, { displayName: string | null }> | undefined;
  haptic: HapticFn;
}) {
  const checks = useSignatureChecks(records);
  if (!records || records.length === 0) return null;

  return (
    <div className="py-2">
      <div className="text-xs font-medium text-[var(--boop-muted)] mb-2">
        Action records ({records.length})
      </div>
      <div className="space-y-2">
        {records.map((record) => (
          <ActionRecordRow
            key={record._id}
            record={record}
            check={checks[record._id]}
            displayNames={displayNames}
            haptic={haptic}
          />
        ))}
      </div>
      <p className="text-xs text-[var(--boop-muted)] leading-relaxed mt-2">
        A verified signature shows that the author's own key signed exactly this
        record: the action, its subject and result, and the author's clock. Which
        session or API key was used, and when boop received it, is boop's record and
        is not signed. None of it shows personal intent or who was using that credential.
      </p>
    </div>
  );
}

/** Author DIDs named by action records, for display-name lookup. */
function actionRecordOwnerDids(records: StoredActionRecord[] | undefined): string[] {
  return (records ?? []).flatMap((record) => describeActionRecord(record)?.ownerDid ?? []);
}

/**
 * Provenance Timeline - shows the chain of events
 */
function ProvenanceTimeline({ 
  events 
}: { 
  events: Array<{
    type: "created" | "vc_issued" | "anchored" | "confirmed" | "completed";
    label: string;
    timestamp: number;
    actor?: string;
    actorName?: string | null;
  }>;
}) {
  // Sort events by timestamp
  const sortedEvents = [...events].sort((a, b) => a.timestamp - b.timestamp);

  const typeIcons = {
    created: "plus",
    vc_issued: "file",
    anchored: "link",
    confirmed: "checkCircle",
    completed: "check",
  } satisfies Record<string, IconName>;

  return (
    <div className="py-3">
      <div className="text-xs font-medium text-[var(--boop-muted)] mb-3">
        Provenance Timeline
      </div>
      <div className="space-y-3">
        {sortedEvents.map((event, idx) => (
          <div key={idx} className="flex items-start gap-3">
            <div className="flex-shrink-0 w-6 h-6 flex items-center justify-center bg-[var(--boop-panel)] text-[var(--boop-muted)] rounded-full">
              <Icon name={typeIcons[event.type]} className="w-3.5 h-3.5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm text-[var(--boop-ink)]">
                {event.label}
                {event.actor && (
                  <span className="text-[var(--boop-muted)]">
                    {" by "}
                    <span className="font-medium text-[var(--boop-muted)]">
                      {event.actorName || truncateDid(event.actor)}
                    </span>
                  </span>
                )}
              </div>
              <div className="text-xs text-[var(--boop-muted)]">
                {formatDate(event.timestamp)}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Provenance info for a list - shows asset DID, owner, creation time, VCs, and Bitcoin anchors
 */
export function ListProvenanceInfo({ list }: ListProvenanceProps) {
  const { haptic } = useSettings();
  
  const actionRecords = useQuery(api.actionRecords.getListActionRecords, { listId: list._id });

  // Look up the owner's display name, and whoever authorized recorded actions
  const userInfo = useQuery(api.users.getUsersByDids, {
    dids: [...new Set([list.ownerDid, ...actionRecordOwnerDids(actionRecords)])]
  });
  
  // Fetch Bitcoin anchors for this list
  const anchors = useQuery(api.bitcoinAnchors.getListAnchors, { 
    listId: list._id 
  });
  const anchorState = useAnchorDisplayStates(anchors);
  
  const ownerName = userInfo?.[list.ownerDid]?.displayName ?? null;

  const originalState = useListVerification(list);

  // Build timeline events
  const timelineEvents: Array<{
    type: "created" | "vc_issued" | "anchored" | "confirmed" | "completed";
    label: string;
    timestamp: number;
    actor?: string;
    actorName?: string | null;
  }> = [
    {
      type: "created",
      label: "List created",
      timestamp: list.createdAt,
      actor: list.ownerDid,
      actorName: ownerName,
    },
  ];

  // Add VC issuance event if present
  if (list.vcProof) {
    timelineEvents.push({
      type: "vc_issued",
      label: "Historical ownership record",
      timestamp: list.vcProof.issuanceDate,
      actor: list.vcProof.issuer,
    });
  }

  // Add anchor events
  anchors?.forEach((anchor) => {
    const state = anchorState(anchor);
    if (anchor.inscribedAt) {
      timelineEvents.push({
        type: "anchored",
        label: anchoredEventLabel(state),
        timestamp: anchor.inscribedAt,
        actor: anchor.requestedByDid,
      });
    }
    if (anchor.confirmedAt && state === "confirmed") {
      timelineEvents.push({
        type: "confirmed",
        label: "Bitcoin anchor confirmed",
        timestamp: anchor.confirmedAt,
      });
    }
  });

  return (
    <ProvenanceSection title="Originals Provenance">
      {list.assetDid && (
        <DidRow
          label="List DID (Original)"
          did={list.assetDid}
          haptic={haptic}
        />
      )}
      <DidRow 
        label="Created By" 
        did={list.ownerDid} 
        displayName={ownerName}
        haptic={haptic} 
      />
      <TimestampRow
        label="Created"
        timestamp={list.createdAt}
      />

      <OriginalVerificationRow state={originalState} />

      <ActionRecordList records={actionRecords} displayNames={userInfo} haptic={haptic} />

      {/* Ownership VC */}
      {list.vcProof && (
        <VcProofRow
          label={`Historical ownership record (${legacyActionEvidence(list.vcProof.proof)})`}
          issuer={list.vcProof.issuer}
          issuanceDate={list.vcProof.issuanceDate}
          haptic={haptic}
        />
      )}

      {/* Bitcoin Anchors */}
      {anchors && anchors.length > 0 && (
        <div className="py-2">
          <div className="text-xs font-medium text-[var(--boop-muted)] mb-2">
            ₿ Bitcoin Anchors ({anchors.length})
          </div>
          <div className="space-y-2">
            {anchors.map((anchor) => (
              <BitcoinAnchorRow key={anchor._id} anchor={anchor} state={anchorState(anchor)} />
            ))}
          </div>
        </div>
      )}

      {/* Provenance Timeline */}
      {timelineEvents.length > 1 && (
        <ProvenanceTimeline events={timelineEvents} />
      )}
      
      {/* Info footer */}
      <div className="py-3">
        <p className="text-xs text-[var(--boop-muted)] leading-relaxed">
          This list is backed by a decentralized identifier (DID) through{" "}
          <a 
            href="https://originalsprotocol.com" 
            target="_blank" 
            rel="noopener noreferrer"
            className="text-amber-600 dark:text-amber-400 hover:underline"
          >
            Originals Protocol
          </a>
          , for portable provenance. Verification results apply only to the evidence checked; historical attribution records may be unsigned.
          {anchors?.some((a) => isShownOnBitcoin(anchorState(a))) && (
            <span>
              {" "}This list has been anchored to Bitcoin for immutable timestamping.
            </span>
          )}
        </p>
      </div>
    </ProvenanceSection>
  );
}

/**
 * Provenance info for an item - shows creator, timestamps, VCs, and Bitcoin anchors
 */
export function ItemProvenanceInfo({ item }: ItemProvenanceProps) {
  const { haptic } = useSettings();
  
  // Collect all DIDs we need to look up
  const didsToLookup = [item.createdByDid];
  if (item.checkedByDid && item.checkedByDid !== item.createdByDid) {
    didsToLookup.push(item.checkedByDid);
  }
  
  // Add VC issuers to lookup
  item.vcProofs?.forEach((vc) => {
    if (!didsToLookup.includes(vc.issuer)) {
      didsToLookup.push(vc.issuer);
    }
    if (!didsToLookup.includes(vc.actorDid)) {
      didsToLookup.push(vc.actorDid);
    }
  });
  
  const actionRecords = useQuery(api.actionRecords.getItemActionRecords, { itemId: item._id });
  for (const did of actionRecordOwnerDids(actionRecords)) {
    if (!didsToLookup.includes(did)) didsToLookup.push(did);
  }

  const userInfo = useQuery(api.users.getUsersByDids, { 
    dids: didsToLookup 
  });

  // Fetch Bitcoin anchors for this item
  const anchors = useQuery(api.bitcoinAnchors.getItemAnchors, { 
    itemId: item._id 
  });
  const anchorState = useAnchorDisplayStates(anchors);
  
  const creatorName = userInfo?.[item.createdByDid]?.displayName ?? null;
  const checkerName = item.checkedByDid 
    ? userInfo?.[item.checkedByDid]?.displayName ?? null 
    : null;

  // Build timeline events
  const timelineEvents: Array<{
    type: "created" | "vc_issued" | "anchored" | "confirmed" | "completed";
    label: string;
    timestamp: number;
    actor?: string;
    actorName?: string | null;
  }> = [
    {
      type: "created",
      label: "Item created",
      timestamp: item.createdAt,
      actor: item.createdByDid,
      actorName: creatorName,
    },
  ];

  // Add VC events
  item.vcProofs?.forEach((vc) => {
    const actorName = userInfo?.[vc.actorDid]?.displayName ?? null;
    let label = "Historical action record";
    if (vc.action === "created") label = "Historical creation record";
    else if (vc.action === "completed") label = "Historical completion record";
    else if (vc.action === "modified") label = "Historical modification record";
    
    timelineEvents.push({
      type: "vc_issued",
      label,
      timestamp: vc.issuanceDate,
      actor: vc.actorDid,
      actorName,
    });
  });

  // Add completion event
  if (item.checked && item.checkedAt && item.checkedByDid) {
    timelineEvents.push({
      type: "completed",
      label: "Item completed",
      timestamp: item.checkedAt,
      actor: item.checkedByDid,
      actorName: checkerName,
    });
  }

  // Add anchor events
  anchors?.forEach((anchor) => {
    const state = anchorState(anchor);
    if (anchor.inscribedAt) {
      timelineEvents.push({
        type: "anchored",
        label: anchoredEventLabel(state),
        timestamp: anchor.inscribedAt,
        actor: anchor.requestedByDid,
      });
    }
    if (anchor.confirmedAt && state === "confirmed") {
      timelineEvents.push({
        type: "confirmed",
        label: "Bitcoin anchor confirmed",
        timestamp: anchor.confirmedAt,
      });
    }
  });

  return (
    <ProvenanceSection title="Originals Provenance">
      <DidRow 
        label="Created By" 
        did={item.createdByDid}
        displayName={creatorName}
        haptic={haptic} 
      />
      <TimestampRow 
        label="Created" 
        timestamp={item.createdAt} 
      />
      
      {item.updatedAt && item.updatedAt !== item.createdAt && (
        <TimestampRow 
          label="Last Modified" 
          timestamp={item.updatedAt} 
        />
      )}
      
      {item.checked && item.checkedByDid && item.checkedAt && (
        <>
          <DidRow 
            label="Completed By" 
            did={item.checkedByDid}
            displayName={checkerName}
            haptic={haptic} 
          />
          <TimestampRow 
            label="Completed" 
            timestamp={item.checkedAt} 
          />
        </>
      )}

      <ActionRecordList records={actionRecords} displayNames={userInfo} haptic={haptic} />

      {/* Item VCs */}
      {item.vcProofs && item.vcProofs.length > 0 && (
        <div className="py-2">
          <div className="text-xs font-medium text-[var(--boop-muted)] mb-2">
            Historical action records ({item.vcProofs.length})
          </div>
          <div className="space-y-2">
            {item.vcProofs.map((vc, idx) => {
              const issuerName = userInfo?.[vc.issuer]?.displayName ?? null;
              let actionLabel = "Action record";
              if (vc.action === "created") actionLabel = "Creation record";
              else if (vc.action === "completed") actionLabel = "Completion record";
              else if (vc.action === "modified") actionLabel = "Modification record";
              
              return (
                <VcProofRow
                  key={idx}
                  label={`${actionLabel} (${legacyActionEvidence(vc.proof)})`}
                  issuer={vc.issuer}
                  issuanceDate={vc.issuanceDate}
                  displayName={issuerName}
                  haptic={haptic}
                />
              );
            })}
          </div>
        </div>
      )}

      {/* Bitcoin Anchors */}
      {anchors && anchors.length > 0 && (
        <div className="py-2">
          <div className="text-xs font-medium text-[var(--boop-muted)] mb-2">
            ₿ Bitcoin Anchors ({anchors.length})
          </div>
          <div className="space-y-2">
            {anchors.map((anchor) => (
              <BitcoinAnchorRow key={anchor._id} anchor={anchor} state={anchorState(anchor)} />
            ))}
          </div>
        </div>
      )}

      {/* Provenance Timeline */}
      {timelineEvents.length > 1 && (
        <ProvenanceTimeline events={timelineEvents} />
      )}
      
      {/* Info footer */}
      <div className="py-3">
        <p className="text-xs text-[var(--boop-muted)] leading-relaxed">
          Item actions are attributed to decentralized identifiers (DIDs) for transparency and accountability.
          {item.vcProofs && item.vcProofs.length > 0 && (
            <span>
              {" "}Historical action records may be unsigned. Attribution alone does not prove personal authorship.
            </span>
          )}
          {anchors?.some((a) => isShownOnBitcoin(anchorState(a))) && (
            <span>
              {" "}This item has been anchored to Bitcoin for immutable timestamping.
            </span>
          )}
        </p>
      </div>
    </ProvenanceSection>
  );
}
