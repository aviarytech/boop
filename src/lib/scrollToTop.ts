import { useEffect, useRef } from 'react';
import { useNavigationType } from 'react-router-dom';

/**
 * Jump to the top of the page on arrival, without the site's smooth scroll.
 *
 * A link clicked while a smooth scroll is still moving can leave part of that
 * scroll to land after the first jump, so jump once more on the next frame.
 * A URL with a #fragment is left to the browser, which scrolls to that anchor.
 * Returns a cleanup that cancels the second jump (for a useEffect).
 */
export function scrollToTopOnArrival(): () => void {
  if (window.location.hash) return () => {};
  window.scrollTo({ top: 0, behavior: 'instant' });
  const frame = requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  return () => cancelAnimationFrame(frame);
}

/**
 * Open a page at its top when it is reached by a link (PUSH or REPLACE).
 * Back and Forward (POP) are left alone so the browser can restore the
 * reader's place; a first load is also POP, which starts at the top anyway.
 * Call it after any effect that makes the page scrollable.
 */
export function useScrollToTopOnArrival(): void {
  // Read once, on mount: the page's arrival decides, not later navigations.
  const arrivedBy = useRef(useNavigationType());
  useEffect(() => (arrivedBy.current === 'POP' ? undefined : scrollToTopOnArrival()), []);
}
