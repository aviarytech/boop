/**
 * Settings → "API keys": create, list and revoke the pa_live_ keys agents use
 * with the v1 API (API.md "Agent API v1").
 *
 * Talks to the JWT-only /api/v1/keys endpoints with the signed-in session's
 * token. The raw key exists only in this component's state, from the create
 * response until the person presses Done or leaves Settings (which asks first).
 * The server keeps only its hash, so it can't be shown again.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../hooks/useAuth";
import { getConvexHttpUrl } from "../lib/convexUrls";
import { AGENT_SCOPES, DEFAULT_AGENT_SCOPES } from "../lib/apiKeys";
import {
  API_KEY_LABEL_MAX,
  ApiKeysError,
  SCOPE_LABELS,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  type AgentScope,
  type ApiKeySummary,
  type CreatedApiKey,
} from "../lib/apiKeysClient";
import { Icon } from "./ui/Icon";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiKeysError ? error.message : fallback;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers and non-HTTPS pages.
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } finally {
      document.body.removeChild(el);
    }
    return ok;
  }
}

function formatCreated(createdAt: number): string {
  return new Date(createdAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

interface ApiKeysSectionProps {
  /** Told true while a newly created key is on screen, so the parent can ask before closing. */
  onUnsavedKeyChange?: (unsaved: boolean) => void;
}

export function ApiKeysSection({ onUnsavedKeyChange }: ApiKeysSectionProps = {}) {
  const { token } = useAuth();

  const [keys, setKeys] = useState<ApiKeySummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<AgentScope[]>([...DEFAULT_AGENT_SCOPES]);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<(CreatedApiKey & { label: string }) | null>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");

  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [revokingIds, setRevokingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  // A second submit in the same tick would see stale `creating` state.
  const createInFlight = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const keyFieldRef = useRef<HTMLInputElement>(null);
  const focusRevokeButton = (id: string) => {
    requestAnimationFrame(() => {
      const buttons = rootRef.current?.querySelectorAll<HTMLButtonElement>("button[data-revoke-id]") ?? [];
      for (const b of buttons) if (b.dataset.revokeId === id) { b.focus(); return; }
    });
  };

  // Only the newest list request may update the screen, so a slow response
  // from before a create or revoke can't bring back a stale list.
  const latestLoad = useRef(0);
  const load = useCallback(async () => {
    if (!token) return;
    const request = ++latestLoad.current;
    setLoadError(null);
    try {
      const next = await listApiKeys({ baseUrl: getConvexHttpUrl(), token });
      if (request === latestLoad.current) setKeys(next);
    } catch (e) {
      if (request === latestLoad.current) setLoadError(messageFor(e, "Couldn't load your API keys."));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasUnsavedKey = created !== null;
  useEffect(() => {
    onUnsavedKeyChange?.(hasUnsavedKey);
    if (!hasUnsavedKey) return;
    keyFieldRef.current?.focus();
    // A reload or closed tab would lose the key too.
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      onUnsavedKeyChange?.(false);
    };
  }, [hasUnsavedKey, onUnsavedKeyChange]);

  if (!token) return null;

  const trimmed = label.trim();
  const canCreate = trimmed.length > 0 && scopes.length > 0 && !creating;

  const toggleScope = (scope: AgentScope) => {
    setScopes(current => current.includes(scope) ? current.filter(s => s !== scope) : [...current, scope]);
  };

  const handleCreate = async () => {
    if (!canCreate || createInFlight.current) return;
    createInFlight.current = true;
    setCreating(true);
    setError(null);
    setCopied("idle");
    try {
      const result = await createApiKey({ baseUrl: getConvexHttpUrl(), token }, { label: trimmed, scopes });
      setCreated({ ...result, label: trimmed });
      setLabel("");
      setScopes([...DEFAULT_AGENT_SCOPES]);
      void load();
    } catch (e) {
      setError(messageFor(e, "Couldn't create the key. Try again."));
    } finally {
      createInFlight.current = false;
      setCreating(false);
    }
  };

  const handleDone = () => {
    setCreated(null);
    setCopied("idle");
    requestAnimationFrame(() => labelRef.current?.focus());
  };

  const handleCopy = async () => {
    if (!created) return;
    setCopied((await copyText(created.key)) ? "copied" : "failed");
  };

  const handleRevoke = async (id: string) => {
    if (revokingIds.has(id)) return;
    setRevokingIds(current => new Set(current).add(id));
    setError(null);
    const closeConfirm = () => setConfirmingId(current => (current === id ? null : current));
    try {
      await revokeApiKey({ baseUrl: getConvexHttpUrl(), token }, id);
      setKeys(current => current?.filter(k => k.id !== id) ?? current);
      setCreated(current => (current?.id === id ? null : current));
      closeConfirm();
      // The row (and the focused button in it) is gone: land on the key on screen, or the label.
      requestAnimationFrame(() => (keyFieldRef.current ?? labelRef.current)?.focus());
      // Refetch rather than drop in-flight responses: a list started before
      // the revoke may be the only one that includes a key created meanwhile.
      void load();
    } catch (e) {
      setError(messageFor(e, "Couldn't revoke the key. Try again."));
      // A key someone already revoked elsewhere: refresh so the row goes away.
      if (e instanceof ApiKeysError && e.status === 404) {
        closeConfirm();
        void load();
      }
    } finally {
      setRevokingIds(current => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  return (
    <div ref={rootRef} className="space-y-4">
      <div className="flex items-center gap-2">
        <span className="flex items-center justify-center w-9 h-9 rounded-xl bg-[var(--boop-card)] text-[var(--boop-muted)] shadow-[0_0_0_1px_var(--boop-line)] shrink-0">
          <Icon name="key" className="w-[18px] h-[18px]" />
        </span>
        <p className="text-xs text-[var(--boop-muted)]">
          Let an agent or script use your lists through the API. Send the key in the <code>X-API-Key</code> header.
        </p>
      </div>

      {created ? (
        <div className="space-y-2 p-3 rounded-lg bg-[var(--boop-card)] border border-amber-500/60" role="region" aria-label="Your new API key">
          <p className="text-sm font-semibold text-[var(--boop-ink)] break-words">Key created: {created.label}</p>
          <div className="flex gap-2">
            <input
              ref={keyFieldRef}
              readOnly
              value={created.key}
              data-sentry-block
              aria-label="New API key"
              spellCheck={false}
              autoComplete="off"
              onFocus={e => e.currentTarget.select()}
              className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-[var(--boop-panel)] text-[var(--boop-ink)] rounded-lg border border-[var(--boop-line)]"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="px-3 py-2 bg-amber-500 hover:bg-amber-400 text-white rounded-lg text-xs font-semibold transition-colors whitespace-nowrap"
            >
              {copied === "copied" ? "Copied!" : "Copy"}
            </button>
          </div>
          {copied === "failed" && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">Couldn't copy. Select the key and copy it yourself.</p>
          )}
          <p className="text-xs font-medium text-[var(--boop-ink)]">
            You won't see this key again. Copy it now and keep it somewhere safe. If you lose it, revoke it and create a new one.
          </p>
          <button
            type="button"
            onClick={handleDone}
            className="w-full py-2 rounded-lg border border-[var(--boop-line)] text-sm font-medium text-[var(--boop-ink)]"
          >
            Done, I've saved it
          </button>
        </div>
      ) : (
        <form
          className="space-y-3"
          aria-label="Create an API key"
          onSubmit={e => { e.preventDefault(); void handleCreate(); }}
        >
          <input
            ref={labelRef}
            value={label}
            onChange={e => setLabel(e.target.value)}
            maxLength={API_KEY_LABEL_MAX}
            placeholder="Label, e.g. Home assistant"
            aria-label="Key label"
            autoComplete="off"
            className="w-full px-3 py-2 text-sm bg-[var(--boop-card)] text-[var(--boop-ink)] rounded-lg border border-[var(--boop-line)]"
          />
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-[var(--boop-muted)] mb-1">What the key can do</legend>
            {AGENT_SCOPES.map(scope => (
              <label key={scope} className="flex items-center gap-2 text-sm text-[var(--boop-ink)]">
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={() => toggleScope(scope)}
                  className="w-4 h-4 accent-amber-500"
                />
                <span>{SCOPE_LABELS[scope]}</span>
                <code className="text-xs text-[var(--boop-dim)]">{scope}</code>
              </label>
            ))}
          </fieldset>
          {scopes.length === 0 && <p className="text-xs text-[var(--boop-muted)]">Pick at least one permission.</p>}
          <button
            type="submit"
            disabled={!canCreate}
            className="w-full py-2 bg-amber-500 hover:bg-amber-400 text-white rounded-lg text-sm font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {creating ? "Creating…" : "Create key"}
          </button>
        </form>
      )}

      {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</p>}

      <div>
        <p className="text-xs font-medium text-[var(--boop-muted)] mb-1.5">Your keys</p>
        {loadError ? (
          <div className="flex items-center justify-between gap-2">
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">{loadError}</p>
            <button type="button" onClick={() => void load()} className="text-xs font-medium text-[var(--boop-ink)] underline">
              Retry
            </button>
          </div>
        ) : keys === null ? (
          <p className="text-xs text-[var(--boop-muted)]">Loading…</p>
        ) : keys.length === 0 ? (
          <p className="text-xs text-[var(--boop-muted)]">No API keys yet.</p>
        ) : (
          <ul className="space-y-2" aria-label="Your API keys">
            {keys.map(key => (
              <li
                key={key.id}
                className="p-3 rounded-lg bg-[var(--boop-card)] border border-[var(--boop-line)] space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[var(--boop-ink)] break-words">{key.label}</p>
                    <p className="text-xs text-[var(--boop-muted)]">
                      <code className="font-mono">{key.prefix}…</code> · Created {formatCreated(key.createdAt)}
                    </p>
                    <p className="text-xs text-[var(--boop-muted)] break-words">{key.scopes.join(" · ")}</p>
                  </div>
                  {revokingIds.has(key.id) && confirmingId !== key.id ? (
                    <span className="shrink-0 text-xs text-[var(--boop-muted)]">Revoking…</span>
                  ) : confirmingId !== key.id && (
                    <button
                      type="button"
                      data-revoke-id={key.id}
                      onClick={() => { setConfirmingId(key.id); setError(null); }}
                      aria-label={`Revoke ${key.label}`}
                      className="shrink-0 -my-2 -mr-2 px-3 min-h-[44px] text-xs font-medium text-red-600 dark:text-red-400"
                    >
                      Revoke
                    </button>
                  )}
                </div>
                {confirmingId === key.id && (
                  <div className="space-y-2" role="group" aria-label={`Confirm revoking ${key.label}`}>
                    <p className="text-xs text-[var(--boop-ink)]">
                      Revoke this key? Anything using it stops working right away. This can't be undone.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        autoFocus
                        onClick={() => { setConfirmingId(null); focusRevokeButton(key.id); }}
                        disabled={revokingIds.has(key.id)}
                        className="flex-1 py-1.5 rounded-lg border border-[var(--boop-line)] text-xs font-medium text-[var(--boop-ink)] disabled:opacity-50"
                      >
                        Keep key
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRevoke(key.id)}
                        disabled={revokingIds.has(key.id)}
                        className="flex-1 py-1.5 rounded-lg bg-red-500 hover:bg-red-600 text-white text-xs font-semibold disabled:opacity-50"
                      >
                        {revokingIds.has(key.id) ? "Revoking…" : "Revoke key"}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
