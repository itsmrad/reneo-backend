import { createApp } from "../src/app";
import { config } from "../src/config";
import { serviceRoleClient } from "../src/lib/supabase";
import { db } from "../src/lib/db";

export const app = await createApp();
const base = "http://localhost";

let counter = 0;
export function unique(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}`;
}

export interface ApiResponse<T = any> {
  status: number;
  body: T;
}

/** Execute a request against the Elysia app (no live server needed). */
export async function api<T = any>(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await app.handle(
    new Request(base + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  const text = await res.text();
  let parsed: T;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text as unknown as T;
  }
  return { status: res.status, body: parsed };
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  token: string;
  role: "SELLER" | "CUSTOMER";
}

export async function signup(role: "SELLER" | "CUSTOMER", label = ""): Promise<TestUser> {
  const email = `${unique(label || role.toLowerCase())}@example.com`;
  const password = "test-password-123";
  const res = await api<{
    success: boolean;
    user: { id: string; email: string };
    session?: { access_token: string };
  }>("POST", "/auth/signup", { email, password, role });
  if (!res.body.success || !res.body.session?.access_token) {
    throw new Error(`signup failed: ${JSON.stringify(res.body)}`);
  }
  return {
    id: res.body.user.id,
    email,
    password,
    token: res.body.session.access_token,
    role,
  };
}

/** Create a seller, their store, a product and return everything. */
export async function setupSeller() {
  const seller = await signup("SELLER", "seller");
  const store = await api<{ success: boolean; store: { id: string } }>(
    "POST",
    "/stores",
    { name: unique("store"), description: "test store" },
    seller.token,
  );
  return { seller, storeId: store.body.store.id };
}

export async function createProduct(
  sellerToken: string,
  storeId: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await api<{ success: boolean; product: { id: string } }>(
    "POST",
    "/products",
    {
      name: unique("product"),
      price_cents: 50000,
      category: "General",
      store_id: storeId,
      ...overrides,
    },
    sellerToken,
  );
  if (!res.body.success) throw new Error(`createProduct failed: ${JSON.stringify(res.body)}`);
  return res.body.product;
}

export async function setInventory(sellerToken: string, productId: string, quantity: number) {
  const res = await api("PUT", `/inventory/${productId}`, { quantity }, sellerToken);
  if (res.status !== 200) throw new Error(`setInventory failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

/** Clean up test data created by the previous run (best-effort). */
export async function cleanupTestData(emailPrefixes: string[]): Promise<void> {
  const admin = serviceRoleClient();
  for (const pref of emailPrefixes) {
    const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const matches = (list?.users ?? []).filter((u) => u.email?.startsWith(pref));
    for (const u of matches) {
      await admin.auth.admin.deleteUser(u.id);
    }
  }
}

export function closePool() {
  return db().end({ timeout: 5 });
}