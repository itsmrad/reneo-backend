import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { config } from "../config";

/**
 * Service-role client: used ONLY for admin tasks that are safe to run with
 * elevated rights (creating the auth user at signup). It bypasses RLS.
 */
let serviceClient: SupabaseClient | null = null;
export function serviceRoleClient(): SupabaseClient {
  if (!serviceClient) {
    serviceClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return serviceClient;
}

/**
 * Build a client bound to a specific user's access token. Because the token is
 * attached to every request, PostgREST applies that user's Row Level Security
 * policies to every row read/write — Seller B literally cannot see or touch
 * Seller A's rows (Part A6).
 */
export function userClient(accessToken: string): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
}