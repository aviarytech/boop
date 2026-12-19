import { SignJWT } from "jose";

import { MOBILE_SESSION_SECONDS, WEB_SESSION_SECONDS } from "../../shared/sessionLimits";

export { DAY_MS, MOBILE_IDLE_MS, MOBILE_SESSION_SECONDS, WEB_SESSION_SECONDS } from "../../shared/sessionLimits";

/** Phone sessions last longer than web ones but still expire, and stay revocable. */
export async function signSessionToken(subOrgId: string, email: string, mobile = false): Promise<string> {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) throw new Error("JWT_SECRET environment variable not set");

  return new SignJWT({ sub: subOrgId, email, ...(mobile ? { sessionType: "mobile" } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setJti(crypto.randomUUID())
    .setIssuer("originals-auth")
    .setAudience("originals-api")
    .setExpirationTime(`${mobile ? MOBILE_SESSION_SECONDS : WEB_SESSION_SECONDS}s`)
    .sign(new TextEncoder().encode(jwtSecret));
}
