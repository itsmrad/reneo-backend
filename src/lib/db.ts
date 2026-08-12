import postgres from "postgres";
import { config } from "../config";

/**
 * Single shared connection pool for direct SQL operations that need to run
 * with elevated privileges or bypass RLS intentionally:
 *   - calling place_order rpc would normally be done through supabase-js rpc
 *     (user-scoped) — but for the concurrency tests we call the same function
 *     through the pool; and
 *   - the outbox event dispatcher reads events and marks them sent.
 *
 * We keep exactly ONE pool to avoid exhausting the free-tier pooler connections.
 */
let pool: postgres.Sql | null = null;

export function db(): postgres.Sql {
  if (!pool) {
    pool = postgres(config.databaseUrl, {
      max: 10,
      idle_timeout: 20,
      connect_timeout: 10,
      onnotice: () => {},
    });
  }
  return pool;
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end({ timeout: 5 });
    pool = null;
  }
}