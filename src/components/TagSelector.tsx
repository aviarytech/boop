/**
 * Tag selector component for adding/removing tags from items.
 */

import { useState } from "react";
import { useQuery, useMutation } from "../lib/authenticatedConvex";
import { api } from "../../convex/_generated/api";
import type { Id, Doc } from "../../convex/_generated/dataModel";
import { Skeleton } from "./ui/Skeleton";
import { useSettings } from "../hooks/useSettings";
import { showGlobalToast } from "../lib/toast";
import { findTagNamed, tagErrorMessage } from "../../convex/lib/itemTags";

const TAG_COLORS = [
  { name: "Red", value: "#ef4444" },
  { name: "Orange", value: "#f97316" },
  { name: "Yellow", value: "#eab308" },
  { name: "Green", value: "#22c55e" },
  { name: "Teal", value: "#14b8a6" },
  { name: "Blue", value: "#3b82f6" },
  { name: "Purple", value: "#8b5cf6" },
  { name: "Pink", value: "#ec4899" },
  { name: "Gray", value: "#6b7280" },
];

interface TagSelectorProps {
  listId: Id<"lists">;
  itemId: Id<"items">;
  selectedTagIds: Id<"tags">[];
  userDid: string;
  legacyDid?: string;
  canEdit: boolean;
  onSaving?: (pending: boolean) => void;
}

export function TagSelector({
  listId,
  itemId,
  selectedTagIds,
  canEdit,
  onSaving,
}: TagSelectorProps) {
  const { haptic } = useSettings();
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState(TAG_COLORS[0].value);

  // Query all tags for this list
  const tags = useQuery(api.tags.getListTags, { listId });

  // Mutations
  const createTag = useMutation(api.tags.createTag);
  const addTagToItem = useMutation(api.tags.addTagToItem);
  const removeTagFromItem = useMutation(api.tags.removeTagFromItem);

  if (tags === undefined) {
    return (
      <div role="status" aria-label="Loading tags" className="flex flex-wrap gap-2">
        <Skeleton className="h-6 w-16 rounded-full" />
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
    );
  }

  // A name the list already has, ignoring case, is refused here as on the server (convex/tags.ts).
  const sameNameTag = findTagNamed(tags, newTagName);

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim() || !canEdit) return;
    if (sameNameTag) {
      haptic("error");
      return;
    }
    haptic("medium");
    
    onSaving?.(true);
    try {
      const newTagId = await createTag({
        listId,
        name: newTagName.trim(),
        color: newTagColor,

      });
      
      // Automatically add the new tag to the current item
      await addTagToItem({
        itemId,
        tagId: newTagId,

      });
      
      haptic("success");
      setNewTagName("");
      setShowCreateForm(false);
    } catch (err) {
      console.error("Failed to create tag:", err);
      // A tag rule (a name the rule refuses, 50 per list, 10 per item) says so; other failures stay quiet as before.
      const limit = tagErrorMessage(err);
      if (limit) showGlobalToast(limit, "error");
      haptic("error");
    } finally {
      onSaving?.(false);
    }
  };

  const handleToggleTag = async (tagId: Id<"tags">) => {
    if (!canEdit) return;
    haptic("light");
    
    const isSelected = selectedTagIds.includes(tagId);
    
    onSaving?.(true);
    try {
      if (isSelected) {
        await removeTagFromItem({
          itemId,
          tagId,

        });
      } else {
        await addTagToItem({
          itemId,
          tagId,

        });
      }
    } catch (err) {
      console.error("Failed to toggle tag:", err);
      // A tag rule (a name the rule refuses, 50 per list, 10 per item) says so; other failures stay quiet as before.
      const limit = tagErrorMessage(err);
      if (limit) showGlobalToast(limit, "error");
      haptic("error");
    } finally {
      onSaving?.(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Existing tags */}
      <div className="flex flex-wrap gap-2">
        {tags.map((tag) => {
          const isSelected = selectedTagIds.includes(tag._id);
          return (
            <button
              key={tag._id}
              onClick={() => handleToggleTag(tag._id)}
              disabled={!canEdit}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-all ${
                isSelected ? "ring-2 ring-offset-1" : "opacity-60 hover:opacity-100"
              }`}
              style={{
                backgroundColor: `${tag.color}20`,
                color: tag.color,
                "--tw-ring-color": isSelected ? tag.color : undefined,
              } as React.CSSProperties}
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: tag.color }}
              />
              {tag.name}
              {isSelected && (
                <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                </svg>
              )}
            </button>
          );
        })}

        {/* Add new tag button */}
        {canEdit && !showCreateForm && (
          <button
            onClick={() => {
              haptic("light");
              setShowCreateForm(true);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--boop-panel)] text-[var(--boop-muted)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))] transition-colors"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            New tag
          </button>
        )}
      </div>

      {/* Create tag form */}
      {showCreateForm && canEdit && (
        <form onSubmit={handleCreateTag} className="space-y-2 p-3 bg-[var(--boop-panel)] rounded-lg">
          <input
            type="text"
            value={newTagName}
            onChange={(e) => setNewTagName(e.target.value)}
            placeholder="Tag name..."
            aria-label="New tag name"
            aria-invalid={sameNameTag ? true : undefined}
            aria-describedby={sameNameTag ? "tag-name-taken" : undefined}
            autoFocus
            className="w-full px-3 py-1.5 bg-[var(--boop-card)] border border-[var(--boop-line)] rounded text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
          {sameNameTag && (
            <p id="tag-name-taken" role="alert" className="text-xs text-red-600 dark:text-red-400">
              This list already has the tag “{sameNameTag.name}”. Tag names ignore capitals, so use that tag above.
            </p>
          )}

          <div className="flex flex-wrap gap-1">
            {TAG_COLORS.map((color) => (
              <button
                key={color.value}
                type="button"
                onClick={() => setNewTagColor(color.value)}
                className={`w-6 h-6 rounded-full transition-all ${
                  newTagColor === color.value ? "ring-2 ring-offset-2 ring-gray-400" : ""
                }`}
                style={{ backgroundColor: color.value }}
                title={color.name}
                aria-label={`Select ${color.name} color`}
              />
            ))}
          </div>
          
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowCreateForm(false);
                setNewTagName("");
              }}
              className="px-3 py-1 text-xs text-gray-500 hover:text-[var(--boop-ink)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!newTagName.trim() || !!sameNameTag}
              className="px-3 py-1 text-xs bg-amber-500 hover:bg-amber-600 text-white rounded disabled:opacity-50"
            >
              Create
            </button>
          </div>
        </form>
      )}

      {tags.length === 0 && !showCreateForm && (
        <p className="text-xs text-[var(--boop-dim)]">
          No tags yet. Create one to categorize items.
        </p>
      )}
    </div>
  );
}

/**
 * Tag display badges (for showing on items).
 */
interface TagBadgesProps {
  tags: Doc<"tags">[];
  max?: number;
}

export function TagBadges({ tags, max = 3 }: TagBadgesProps) {
  const displayTags = tags.slice(0, max);
  const remaining = tags.length - max;

  return (
    <div className="flex items-center gap-1">
      {displayTags.map((tag) => (
        <span
          key={tag._id}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium"
          style={{
            backgroundColor: `${tag.color}20`,
            color: tag.color,
          }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: tag.color }}
          />
          {tag.name}
        </span>
      ))}
      {remaining > 0 && (
        <span className="text-[10px] text-gray-400">+{remaining}</span>
      )}
    </div>
  );
}
