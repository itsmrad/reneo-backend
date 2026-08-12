import { Elysia } from "elysia";
import { verifyToken } from "../lib/jwt";
import { userClient } from "../lib/supabase";
import { Errors } from "../lib/errors";

export interface AuthUser {
  userId: string;
  role: "SELLER" | "CUSTOMER";
  sb: ReturnType<typeof userClient>;
}

/**
 * Authentication context resolver.
 *
 * Returns a single `auth` object describing the authenticated user. Because
 * `derive` returns the value directly (not via shared mutable store), it is
 * visible to every handler mounted after this in the same group, and
 * TypeScript infers the shape correctly.
 *
 * NOTE: this is passed to `.derive(...)` directly in each route group rather
 * than wrapped in a `.use()` plugin, because Elysia does not propagate a
 * plugin's derived type through `.use()` in the installed version.
 */
export const authResolver = ({ headers }: { headers: Record<string, string | undefined> }) => {
  return resolveAuth(headers);
};

async function resolveAuth(headers: Record<string, string | undefined>) {
  const authorization = headers["authorization"];
  if (!authorization?.startsWith("Bearer ")) {
    throw Errors.unauthenticated();
  }
  const token = authorization.slice("Bearer ".length).trim();
  if (!token) throw Errors.unauthenticated();

  let payload: Awaited<ReturnType<typeof verifyToken>>;
  try {
    payload = await verifyToken(token);
  } catch {
    throw Errors.unauthenticated("Invalid or expired token");
  }

  const userId = payload.sub;
  const sb = userClient(token);

  // Authoritative role comes from the signed token's app_metadata, which the
  // server set at signup (the profiles trigger can race app_metadata being
  // written by GoTrue, so we don't depend on it for authorization).
  const tokenRole = (payload.app_metadata as { role?: string } | undefined)?.role;
  const role = tokenRole === "SELLER" ? "SELLER" : "CUSTOMER";

  const { data: profile, error } = await sb
    .from("profiles")
    .select("id, role, display_name")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw Errors.unauthenticated("Could not resolve profile");
  if (!profile) throw Errors.unauthenticated("Profile not found");

  // Keep the profile role in sync with the token (idempotent).
  if (profile.role !== role) {
    await sb.from("profiles").update({ role }).eq("id", userId);
  }

  return {
    auth: {
      userId,
      role,
      sb,
    } as AuthUser,
  };
}

/** Throw FORBIDDEN unless the authenticated user holds the given role. */
export function ensureRole(required: "SELLER" | "CUSTOMER", actual: unknown): void {
  if (actual !== required) {
    throw Errors.forbidden(`This endpoint requires the ${required} role`);
  }
}