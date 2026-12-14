import { useEffect } from "react";

/** Restore the app title when navigating to a page without its own title. */
export function usePageTitle(title?: string) {
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = `${title} | boop`;
    return () => { document.title = previous; };
  }, [title]);
}
