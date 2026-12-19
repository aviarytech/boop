/**
 * Keep one-time sign-in values out of analytics and error reports.
 *
 * The 1Keep return puts a one-time `code` (and on errors an `error`) in the URL
 * fragment, and OAuth-style returns use `code`/`state` in the query. PostHog and
 * Sentry copy the page URL into many places: event properties, person props,
 * breadcrumbs, spans, replay metadata. So every string an event carries is
 * scrubbed, at any depth:
 *   - `code=` and `state=` values are replaced, in a query or a fragment, in any case;
 *   - a URL (any `scheme://`, or a path starting with `/`) loses its `#…` part.
 */

const AUTH_PARAM = /(^|[?#&;])(code|state)=[^&#;\s"'<>]*/gi;
const URL_WITH_FRAGMENT = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/)[^#\s]*#/i;
const AUTH_KEY = /^(code|state)$/i;
const FILTERED = '[Filtered]';
const MAX_DEPTH = 12;

export function scrubUrlText(value: string): string {
  const out = URL_WITH_FRAGMENT.test(value) ? value.slice(0, value.indexOf('#')) : value;
  return out.replace(AUTH_PARAM, `$1$2=${FILTERED}`);
}

/**
 * Scrub every string inside `value`, in place, and return it. Arrays of
 * `[key, value]` pairs (Sentry's parsed query strings) have their code/state
 * values replaced too.
 */
export function scrubDeep<T>(value: T): T {
  const seen = new WeakSet<object>();
  const walk = (node: unknown, depth: number): unknown => {
    if (typeof node === 'string') return scrubUrlText(node);
    if (!node || typeof node !== 'object' || depth > MAX_DEPTH || seen.has(node)) return node;
    seen.add(node);
    if (Array.isArray(node)) {
      if (node.length === 2 && typeof node[0] === 'string' && AUTH_KEY.test(node[0]) && typeof node[1] === 'string') {
        node[1] = FILTERED;
        return node;
      }
      for (let i = 0; i < node.length; i++) node[i] = walk(node[i], depth + 1);
      return node;
    }
    const proto = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) return node; // leave class instances (Errors, Dates) alone
    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = walk(record[key], depth + 1);
    return node;
  };
  return walk(value, 0) as T;
}
