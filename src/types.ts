import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthTokenPayload } from "./lib/jwt";

/** Extended context Elysia middleware + routes operate on. */
export interface AuthContext {
  userId?: string;
  accessToken?: string;
  userClient?: SupabaseClient;
  role?: "SELLER" | "CUSTOMER" | undefined;
  jwtClaims?: AuthTokenPayload;
}

export type ElysiaContext = Request & AuthContext & Record<string, unknown>;