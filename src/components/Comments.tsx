/**
 * Comments component - Thread discussions on items for shared lists.
 * Displays comment thread and allows adding/deleting comments.
 */

import { useState } from "react";
import { useQuery, useMutation } from "../lib/authenticatedConvex";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { IssueMarkdown } from "./board/IssueMarkdown";
import { useSettings } from "../hooks/useSettings";

interface CommentsProps {
  itemId: Id<"items">;
  canEdit: boolean;
  variant?: "details" | "activity";
  offline?: boolean;
}

function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days}d ago`;
  if (hours > 0) return `${hours}h ago`;
  if (minutes > 0) return `${minutes}m ago`;
  return "just now";
}

function truncateDid(did: string): string {
  if (did.length <= 20) return did;
  return `${did.slice(0, 12)}...${did.slice(-6)}`;
}

export function Comments({ itemId, canEdit, variant = "details", offline = false }: CommentsProps) {
  const { haptic } = useSettings();
  const [newComment, setNewComment] = useState("");
  const [sendFailed, setSendFailed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<Id<"comments"> | null>(null);

  const comments = useQuery(api.comments.getItemComments, { itemId });

  const addComment = useMutation(api.comments.addComment);
  const deleteComment = useMutation(api.comments.deleteComment);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || offline || !newComment.trim() || isSubmitting) return;

    haptic("light");
    setSendFailed(false);
    setIsSubmitting(true);

    try {
      await addComment({ itemId, text: newComment.trim() });
      setNewComment("");
      haptic("success");
    } catch {
      setSendFailed(true);
      haptic("error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (commentId: Id<"comments">) => {
    if (!canEdit || deletingId) return;

    haptic("medium");
    setDeletingId(commentId);

    try {
      await deleteComment({
        commentId,

      });
      haptic("success");
    } catch (err) {
      console.error("Failed to delete comment:", err);
      haptic("error");
    } finally {
      setDeletingId(null);
    }
  };

  if (comments === undefined) {
    if (offline) return <p className="text-sm text-[var(--boop-muted)]">Reconnect to load comments.</p>;
    return (
      <div className="animate-pulse space-y-2">
        <div className="h-16 bg-[var(--boop-panel)] rounded-lg" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Comment thread */}
      {comments.length > 0 ? (
        <div className={variant === "activity" ? "space-y-3" : "space-y-2 max-h-48 overflow-y-auto"}>
          {comments.map((comment) => (
            <div
              key={comment._id}
              className="group bg-[var(--boop-panel)] rounded-lg p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs text-[var(--boop-muted)] mb-1">
                    <span
                      className="font-medium truncate"
                      title={comment.userDid}
                    >
                      {comment.agentName ? (
                        <span className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-[var(--boop-accent-soft)] px-1.5 py-0.5 text-[var(--boop-accent-ink)]">
                          <span className="truncate">{comment.agentName}</span>
                          <span className="text-[10px] font-semibold uppercase tracking-wide">bot</span>
                        </span>
                      ) : truncateDid(comment.userDid)}
                    </span>
                    <span>•</span>
                    <span>{formatRelativeTime(comment.createdAt)}</span>
                  </div>
                  {variant === "activity" ? (
                    <IssueMarkdown text={comment.text} compact />
                  ) : (
                    <p className="text-sm text-[var(--boop-ink)] whitespace-pre-wrap break-words">
                      {comment.text}
                    </p>
                  )}
                </div>
                {canEdit && variant === "details" && (
                  <button
                    onClick={() => handleDelete(comment._id)}
                    disabled={deletingId === comment._id}
                    className="opacity-0 group-hover:opacity-100 p-1 text-gray-400 hover:text-red-500 dark:hover:text-red-400 transition-all disabled:opacity-50"
                    aria-label="Delete comment"
                  >
                    {deletingId === comment._id ? (
                      <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        />
                      </svg>
                    ) : (
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                        />
                      </svg>
                    )}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-[var(--boop-dim)] text-center py-2">
          No comments yet
        </p>
      )}

      {/* Add comment form */}
      {canEdit && <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="text"
          value={newComment}
          readOnly={isSubmitting || offline}
          onChange={(e) => {
            setNewComment(e.target.value);
            setSendFailed(false);
          }}
          aria-label="Add a comment"
          placeholder="Add a comment..."
          className="min-w-0 min-h-11 flex-1 px-3 py-2 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-[var(--boop-ink)] placeholder:text-[var(--boop-dim)] focus:outline-none focus:ring-2 focus:ring-[var(--boop-accent)]"
        />
        <button
          type="submit"
          aria-label="Send comment"
          disabled={offline || !newComment.trim() || isSubmitting}
          className="min-w-11 px-3 py-2 grid place-items-center bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)] enabled:hover:brightness-95 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isSubmitting ? (
            <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle
                className="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="4"
              />
              <path
                className="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
              />
            </svg>
          ) : (
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"
              />
            </svg>
          )}
        </button>
      </form>}
      {canEdit && offline && <p role="status" className="text-sm text-[var(--boop-muted)]">Reconnect to send a comment.</p>}
      {canEdit && sendFailed && !offline && (
        <p role="alert" className="text-sm text-[var(--danger-ink)]">Couldn’t send your comment. Try again.</p>
      )}
    </div>
  );
}
