/**
 * Most DIDs one users.getUsersByDids call names. The server refuses more;
 * callers that can see more people ask for the first this many, and the rest
 * fall back to their generic label.
 */
export const MAX_ATTRIBUTION_DIDS = 200;
