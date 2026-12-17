/**
 * JWT validation helper for Convex mutations.
 *
 * Uses jose library for token verification (Web Crypto API - works everywhere).
 */

import * as jose from "jose";
import { legacyMobileExpiresAt, MOBILE_SESSION_TYPES } from "../../shared/sessionLimits";

/**
 * Result of a successful token verification.
 */
export interface AuthTokenPayload {
  /** When the token stops being accepted (ms). Every session has one. */
  expiresAt: number;
  /** A phone session: it is also signed out after a stretch without use. */
  mobile: boolean;
  /** Turnkey sub-organization ID (stable user identifier) */
  turnkeySubOrgId: string;
  /** User's email address */
  email: string;
  /** Optional Turnkey session token for wallet operations */
  sessionToken?: string;
}

/**
 * JWT payload structure from @originals/auth
 */
interface JWTPayload {
  sub: string;
  email: string;
  sessionToken?: string;
  iat?: number;
  exp?: number;
  sessionType?: string;
  jti?: string;
}

/**
 * Verify a JWT auth token and return the decoded payload.
 *
 * @param token - JWT token string
 * @returns Decoded token payload with turnkeySubOrgId and email
 * @throws Error if token is invalid, expired, or missing required fields
 */
/**
 * jose decodes base64url leniently: the unused low bits of a segment's final
 * character may vary, so one signature has several valid token strings. Sessions and
 * revocation tombstones are keyed by the token string's hash, so a re-encoded copy of a
 * logged-out token would otherwise establish a fresh session. Accept only the single
 * canonical encoding, which is what jose's signer produces.
 */
function isCanonicalJwt(token: string): boolean {
  const parts = token.split(".");
  return parts.length === 3 && parts.every(part => {
    if (!/^[A-Za-z0-9_-]+$/.test(part)) return false;
    try { return jose.base64url.encode(jose.base64url.decode(part)) === part; }
    catch { return false; }
  });
}

export async function verifyAuthToken(token: string): Promise<AuthTokenPayload> {
  if (!token) {
    throw new Error("Token is required");
  }
  if (!isCanonicalJwt(token)) {
    throw new Error("Invalid token");
  }

  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error("JWT_SECRET environment variable not set");
  }

  try {
    // Encode secret as Uint8Array for jose
    const secret = new TextEncoder().encode(jwtSecret);

    // Pin issuer/audience. Only legacy phone sessions may omit exp.
    const { payload } = await jose.jwtVerify(token, secret, {
      algorithms: ["HS256"],
      issuer: "originals-auth",
      audience: "originals-api",
    });

    const jwtPayload = payload as unknown as JWTPayload;
    const mobile = (MOBILE_SESSION_TYPES as readonly string[]).includes(jwtPayload.sessionType ?? "");

    let expiresAt: number;
    if (jwtPayload.exp !== undefined) {
      expiresAt = jwtPayload.exp * 1000;
    } else {
      // Phone sessions signed before they had a limit: the same limit, from iat.
      if (
        jwtPayload.sessionType !== "mobile_persistent" ||
        typeof jwtPayload.jti !== "string" || !jwtPayload.jti ||
        typeof jwtPayload.iat !== "number"
      ) {
        throw new Error('Token missing "exp" claim');
      }
      expiresAt = legacyMobileExpiresAt(jwtPayload.iat);
      if (expiresAt <= Date.now()) throw new Error("Token has expired");
    }

    // Validate required fields
    if (!jwtPayload.sub) {
      throw new Error("Token missing sub-organization ID");
    }
    if (!jwtPayload.email) {
      throw new Error("Token missing email");
    }

    return {
      expiresAt,
      mobile,
      turnkeySubOrgId: jwtPayload.sub,
      email: jwtPayload.email,
      sessionToken: jwtPayload.sessionToken,
    };
  } catch (error) {
    if (error instanceof jose.errors.JWTExpired) {
      throw new Error("Token has expired");
    }
    if (error instanceof jose.errors.JWTInvalid) {
      throw new Error("Invalid token");
    }
    throw error;
  }
}

/**
 * Extract JWT token from an HTTP request.
 *
 * Checks Authorization header first (Bearer token), then falls back to auth_token cookie.
 *
 * @param request - HTTP request object
 * @returns JWT token string or null if not found
 */
export function extractTokenFromRequest(request: Request): string | null {
  // Check Authorization header first
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7); // Remove "Bearer " prefix
  }

  // Fall back to cookie
  const cookieHeader = request.headers.get("Cookie");
  if (cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    if (cookies.auth_token) {
      return cookies.auth_token;
    }
  }

  return null;
}

/**
 * Parse a cookie header string into key-value pairs.
 */
function parseCookies(cookieHeader: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  const pairs = cookieHeader.split(";");

  for (const pair of pairs) {
    const [name, ...rest] = pair.trim().split("=");
    if (name) {
      cookies[name] = rest.join("="); // Handle values with = in them
    }
  }

  return cookies;
}
