import type { ExplorerVerification } from "../../lib/explorer";
import { Icon } from "../ui/Icon";

export function RowVerificationBadge({ verification }: { verification: ExplorerVerification }) {
  if (verification === "none") return null;

  const config = {
    verified: { icon: "checkCircle", label: "Verified", color: "text-[var(--boop-accent)]" },
    anchored: { icon: "link", label: "Anchored", color: "text-[var(--boop-accent-ink)]" },
    simulated: { icon: "clock", label: "Simulated", color: "text-[var(--boop-dim)]" },
    unverifiable: { icon: "clock", label: "Unverifiable", color: "text-[var(--boop-dim)]" },
    failed: { icon: "x", label: "Failed", color: "text-[var(--boop-dim)]" },
    pending: { icon: "clock", label: "Pending", color: "text-[var(--boop-dim)]" },
  } as const;

  const { icon, label, color } = config[verification];
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold ${color}`}>
      <Icon name={icon} className="w-3.5 h-3.5" />
      <span>{label}</span>
    </span>
  );
}
