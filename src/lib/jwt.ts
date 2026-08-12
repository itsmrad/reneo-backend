import { createRemoteJWKSet, jwtVerify } from "jose";
import { config } from "../config";

/**
 * Supabase Auth issues JWTs signed with ES256 (ECDSA P-256) via a JWKS
 * endpoint. We verify them with `createRemoteJWKSet`, caching the public keys.
 */
const jwksUri = new URL(`${config.supabaseUrl}/auth/v1/.well-known/jwks.json`);
const remoteJWKS = createRemoteJWKSet(jwksUri, {
  cacheMaxAge: 3600_000, // cache JWKS for 1h
  cooldownDuration: 30_000,
});

export interface AuthTokenPayload {
  sub: string;
  email?: string;
  role?: string;
  [key: string]: unknown;
}

/** Verify a Supabase-issued JWT using the project's published JWKS. */
export async function verifyToken(token: string): Promise<AuthTokenPayload> {
  const { payload } = await jwtVerify(token, remoteJWKS, { algorithms: ["ES256"] });
  return payload as AuthTokenPayload;
}
