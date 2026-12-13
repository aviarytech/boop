import type { ExplorerVerification } from "../../lib/explorer";
import { Icon } from "../ui/Icon";

export function RowVerificationBadge({ verification }: { verification: ExplorerVerification }) {
  if (verification === "none") return null;

  const config: Record<Exclude<ExplorerVerification, "none">, { icon: "checkCircle" | "link" | "clock" | "x"; label: string; color: string; title?: string }> = {
    verified: { icon: "checkCircle", label: "Verified", color: "text-[var(--boop-accent)]" },
    anchored: { icon: "link", label: "Anchored", color: "text-[var(--boop-accent-ink)]" },
    pending: { icon: "clock", label: "Pending", color: "text-[var(--boop-dim)]" },
    // The list's anchor failed the record check: no anchor or Bitcoin wording.
    unverified: {
      icon: "x",
      label: "Unverified",
      color: "text-[var(--boop-muted)]",
      title: "This list's anchor record didn't pass the check. Open the list's Provenance panel to see why.",
    },
  };

  const { icon, label, color, title } = config[verification];
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold ${color}`} title={title}>
      <Icon name={icon} className="w-3.5 h-3.5" />
      <span>{label}</span>
    </span>
  );
}
