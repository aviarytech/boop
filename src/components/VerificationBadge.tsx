/**
 * VerificationBadge - one chip for identifier presence and anchor status
 *
 * The label keeps both evidence boundaries (docs/action-records.md):
 * - an identifier is "unverified ID" (presence is not ownership/authorship
 *   proof) unless this device verified its signed history: then "signed"
 * - the Bitcoin anchor is stated separately: anchored, anchoring, or not anchored
 * The tooltip explains each part.
 * 
 * Used on both list headers and individual items.
 */

import { useState } from "react";

export type VerificationState = "verified" | "pending" | "none";

export interface VerificationStatus {
  /** Null omits the anchor claim when evidence is only available in provenance. */
  anchorStatus: VerificationState | null;
  /** Optional: An identifier associated with this data; presence is not verification */
  did?: string;
  /** Optional: Block height where anchor was confirmed */
  anchorBlockHeight?: number;
  /** Optional: Transaction ID for the anchor */
  anchorTxId?: string;
  /**
   * The list's Original as verified on this device (useListVerification).
   * Only "signed" makes a claim; without it an identifier stays unverified.
   */
  signature?: { status: "signed"; checkpoint: string } | { status: "checking" } | { status: "failed" };
}

interface VerificationBadgeProps {
  status: VerificationStatus;
  /** Compact mode shows just icons, full mode shows labels */
  compact?: boolean;
  /** Size variant */
  size?: "sm" | "md";
}

/**
 * Neutral information icon for identifier metadata
 */
function IdentifierIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M12 16v-4m0-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0"
      />
    </svg>
  );
}

/**
 * Icon component for the anchor symbol
 */
function AnchorIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M12 8V4m0 4a4 4 0 110 8 4 4 0 010-8zm0 8v4m-6-4h1m10 0h1M7 12a5 5 0 0110 0"
      />
    </svg>
  );
}

/**
 * Tooltip wrapper with explanation
 */
function BadgeTooltip({
  children,
  content,
}: {
  children: React.ReactNode;
  content: React.ReactNode;
}) {
  const [isVisible, setIsVisible] = useState(false);

  return (
    <div
      className="relative inline-flex"
      onMouseEnter={() => setIsVisible(true)}
      onMouseLeave={() => setIsVisible(false)}
      onTouchStart={() => setIsVisible(true)}
      onTouchEnd={() => setTimeout(() => setIsVisible(false), 2000)}
    >
      {children}
      {isVisible && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50 animate-fade-in">
          <div className="bg-gray-900 dark:bg-gray-700 text-white text-xs rounded-lg px-3 py-2 shadow-lg w-64 whitespace-normal">
            {content}
            <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-gray-900 dark:border-t-gray-700" />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Individual badge indicator
 */
function BadgeIndicator({
  icon,
  label,
  state,
  compact,
  size,
  tooltip,
}: {
  icon: React.ReactNode;
  label: string;
  state: VerificationState | "unverified";
  compact?: boolean;
  size?: "sm" | "md";
  tooltip: React.ReactNode;
}) {
  const sizeClasses = size === "sm" 
    ? "text-[12px] px-1.5 py-0.5" 
    : "text-[13px] px-2 py-0.5";
  
  const iconSize = size === "sm" ? "w-3 h-3" : "w-3.5 h-3.5";

  const stateStyles = {
    verified: "bg-transparent text-[var(--boop-muted)] border-[var(--boop-line)]",
    unverified: "bg-transparent text-[var(--boop-muted)] border-[var(--boop-line)]",
    pending: "bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800",
    none: "bg-transparent text-[var(--boop-muted)] border-dashed border-[var(--boop-line)]",
  };

  if (state === "none" && compact) {
    return null; // Hide "none" badges in compact mode
  }

  return (
    <BadgeTooltip content={tooltip}>
      <span
        aria-label={label}
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border font-medium ${sizeClasses} ${stateStyles[state]}`}
      >
        <span className={iconSize}>{icon}</span>
        {!compact && <span>{label}</span>}
      </span>
    </BadgeTooltip>
  );
}

/**
 * Main VerificationBadge component
 */
export function VerificationBadge({
  status,
  compact = false,
  size = "sm",
}: VerificationBadgeProps) {
  const hasDid = Boolean(status.did);
  const signed = hasDid && status.signature?.status === "signed" ? status.signature : null;
  const checking = hasDid && status.signature?.status === "checking";

  const identifierTooltip = signed ? (
    <div>
      <div className="font-semibold mb-1">Signed</div>
      <div className="text-gray-300">
        Its history is signed by its owner&apos;s key. This device checked every signature, the owner&apos;s key and the content, as of version {signed.checkpoint.split("-")[0]}.
      </div>
      {status.did && (
        <div className="mt-1 text-gray-400 text-[10px] font-mono truncate max-w-[200px]">
          {status.did}
        </div>
      )}
    </div>
  ) : checking ? (
    <div>
      <div className="font-semibold mb-1">Checking signatures</div>
      <div className="text-gray-300">
        This device is checking the signed history recorded for this data.
      </div>
    </div>
  ) : hasDid ? (
    <div>
      <div className="font-semibold mb-1">Unverified ID</div>
      <div className="text-gray-300">
        A decentralized identifier (DID) is recorded for this data. Its presence does not verify authenticity, ownership, or authorship.
      </div>
      {status.did && (
        <div className="mt-1 text-gray-400 text-[10px] font-mono truncate max-w-[200px]">
          {status.did}
        </div>
      )}
    </div>
  ) : (
    <div>
      <div className="font-semibold mb-1">No ID</div>
      <div className="text-gray-300">
        No decentralized identifier is recorded for this data.
      </div>
    </div>
  );

  const anchorTooltip = {
    verified: (
      <div>
        <div className="font-semibold mb-1">Anchored to Bitcoin</div>
        <div className="text-gray-300">
          This data is timestamped and anchored to the Bitcoin blockchain, providing immutable proof of existence.
        </div>
        {status.anchorBlockHeight && (
          <div className="mt-1 text-gray-400 text-[10px]">
            Block: {status.anchorBlockHeight.toLocaleString()}
          </div>
        )}
        {status.anchorTxId && (
          <div className="text-gray-400 text-[10px] font-mono truncate max-w-[200px]">
            Tx: {status.anchorTxId}
          </div>
        )}
      </div>
    ),
    pending: (
      <div>
        <div className="font-semibold mb-1">Anchoring to Bitcoin</div>
        <div className="text-gray-300">
          This data has been submitted for anchoring to Bitcoin and is awaiting confirmation.
        </div>
      </div>
    ),
    none: (
      <div>
        <div className="font-semibold mb-1">Not anchored</div>
        <div className="text-gray-300">
          This data has not been anchored to Bitcoin.
        </div>
      </div>
    ),
  };

  // In compact mode with nothing to show, return null
  if (compact && !hasDid && (!status.anchorStatus || status.anchorStatus === "none")) {
    return null;
  }

  const identifierLabel = signed ? "Signed" : checking ? "Checking" : hasDid ? "Unverified ID" : "No ID";
  const anchorStatus = status.anchorStatus;
  const anchorLabel = anchorStatus && { verified: "anchored", pending: "anchoring", none: "not anchored" }[anchorStatus];

  return (
    <BadgeIndicator
      icon={status.anchorStatus === "verified" ? <AnchorIcon className="w-full h-full" /> : <IdentifierIcon className="w-full h-full" />}
      label={anchorLabel ? `${identifierLabel} · ${anchorLabel}` : identifierLabel}
      state={anchorStatus && anchorStatus !== "none" ? anchorStatus : hasDid ? "unverified" : "none"}
      compact={compact}
      size={size}
      tooltip={<div className="space-y-2">{identifierTooltip}{anchorStatus && anchorTooltip[anchorStatus]}</div>}
    />
  );
}

/**
 * Compact inline badge for items - shows identifier metadata or anchor status
 */
export function ItemVerificationBadge({
  anchorStatus = "none",
  did,
}: {
  anchorStatus?: VerificationState;
  did?: string;
}) {
  // Only show if identifier metadata or anchor status is available
  if (!did && anchorStatus === "none") {
    return null;
  }

  return (
    <VerificationBadge
      status={{ anchorStatus, did }}
      compact
      size="sm"
    />
  );
}

/**
 * Full badge for list headers - always shows status
 */
export function ListVerificationBadge({
  anchorStatus = "none",
  did,
  anchorBlockHeight,
  anchorTxId,
  signature,
}: {
  anchorStatus?: VerificationState | null;
  did?: string;
  anchorBlockHeight?: number;
  anchorTxId?: string;
  signature?: VerificationStatus["signature"];
}) {
  return (
    <VerificationBadge
      status={{ anchorStatus, did, anchorBlockHeight, anchorTxId, signature }}
      compact={false}
      size="md"
    />
  );
}
