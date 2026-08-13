const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
};

export const config = {
  supabaseUrl: required("SUPABASE_URL"),
  supabaseAnonKey: required("SUPABASE_ANON_KEY"),
  supabaseServiceRoleKey: required("SUPABASE_SERVICE_ROLE_KEY"),
  supabaseJwtSecret: required("SUPABASE_JWT_SECRET"),
  databaseUrl: required("DATABASE_URL"),
  port: Number(process.env.PORT ?? 3000),
  /**
   * Mount every route under this prefix. Empty (the default) serves the API at
   * the root, which is what local development and the test suite use. Set it
   * when the app sits behind a shared reverse proxy that routes by path —
   * BASE_PATH=/reneo serves /reneo, /reneo/health, /reneo/products, and so on.
   */
  basePath: normalizeBasePath(process.env.BASE_PATH),
  corsOrigins: (process.env.CORS_ORIGINS ?? "http://localhost:3000")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
};

/** "" | "/reneo" — leading slash, no trailing slash. */
function normalizeBasePath(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}