import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

export interface OwnerIdentity {
  userId: string;
  email: string | null;
}

/** Turns an owner's bearer token into who they are, or null. */
export type OwnerVerifier = (token: string) => Promise<OwnerIdentity | null>;

/**
 * Supabase Auth: owners sign in on the web app and send their access token.
 * Verifies against the project's signing keys (JWKS), or the legacy shared
 * secret if SUPABASE_JWT_SECRET is set.
 */
export function supabaseVerifier(supabaseUrl: string, legacySecret?: string): OwnerVerifier {
  const issuer = `${supabaseUrl.replace(/\/$/, "")}/auth/v1`;
  const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  const secret = legacySecret ? new TextEncoder().encode(legacySecret) : null;
  return async (token) => {
    try {
      const { payload } = secret
        ? await jwtVerify(token, secret, { issuer, audience: "authenticated" })
        : await jwtVerify(token, jwks, { issuer, audience: "authenticated" });
      return identity(payload);
    } catch {
      return null;
    }
  };
}

function identity(p: JWTPayload): OwnerIdentity | null {
  if (!p.sub) return null;
  return { userId: p.sub, email: typeof p.email === "string" ? p.email : null };
}

/**
 * Local development only: "Bearer dev:<user id>" signs in as that user.
 * Refuses to run when NODE_ENV is production.
 */
export function devVerifier(): OwnerVerifier {
  if (process.env.NODE_ENV === "production") throw new Error("The dev owner verifier cannot run in production");
  return async (token) => (token.startsWith("dev:") && token.length > 4 ? { userId: token.slice(4), email: null } : null);
}

export function ownerVerifierFromEnv(env = process.env): OwnerVerifier {
  if (env.SUPABASE_URL) return supabaseVerifier(env.SUPABASE_URL, env.SUPABASE_JWT_SECRET);
  if (env.ALLOW_DEV_AUTH === "1") return devVerifier();
  throw new Error("Set SUPABASE_URL (or ALLOW_DEV_AUTH=1 for local development)");
}
