/** Loading board (spec §11): three lanes of grey cards, no shimmer under reduced motion. */

const BLOCK = "rounded-xl bg-gradient-to-r from-[var(--boop-panel)] via-[var(--boop-card)] to-[var(--boop-panel)] bg-[length:200%_100%] motion-safe:animate-shimmer";

export function BoardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading board" role="status" className="flex gap-3 overflow-hidden">
      {[4, 3, 4].map((cards, col) => (
        <div key={col} className="w-[calc(100%-24px)] flex-none rounded-2xl bg-[var(--board-lane)] px-1.5 pb-1.5 pt-1 sm:w-64">
          <div className="flex h-10 items-center px-2">
            <div className={`h-4 w-28 ${BLOCK}`} />
          </div>
          <div className="flex flex-col gap-1.5">
            {Array.from({ length: cards }, (_, i) => (
              <div key={i} className={`${i % 2 ? "h-14" : "h-[76px]"} ${BLOCK}`} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
