import { describe, expect, test, afterAll } from "bun:test";
import {
  api,
  signup,
  setupSeller,
  createProduct,
  setInventory,
  closePool,
} from "./helpers";

/**
 * Part C — the five mandatory tests.
 *
 * NOTE: these run against the real Supabase Postgres (free tier), so
 * concurrency serialisation is performed by PostgreSQL row locks, exactly as
 * in production. Test 5 fires the two requests simultaneously via Promise.all
 * so they actually race.
 */
afterAll(async () => {
  closePool();
});

describe("Part C — Reneo backend", () => {
  test("1. Seller A creates a product → Success", async () => {
    const { seller, storeId } = await setupSeller();
    const res = await api("POST", "/products", {
      store_id: storeId,
      name: "Premium Widget",
      price_cents: 75000,
      category: "Electronics",
    }, seller.token);

    expect(res.status).toBe(200);
    expect((res.body as any).success).toBe(true);
    expect((res.body as any).product).toMatchObject({
      name: "Premium Widget",
      price_cents: 75000,
      category: "Electronics",
    });
  });

  test("2. Seller B attempts to modify Seller A's product → Denied (RLS)", async () => {
    const sellerA = await setupSeller();
    const product = await createProduct(sellerA.seller.token, sellerA.storeId);

    // Seller B, unrelated to the product
    const sellerB = await signup("SELLER", "seller_b");
    await api("POST", "/stores", { name: "Store B", description: "" }, sellerB.token);

    const res = await api("PATCH", `/products/${product.id}`, { name: "Hijacked" }, sellerB.token);

    // The database rejects the write because RLS hides Seller A's row from B.
    expect(res.status).toBe(403);
    expect((res.body as any).error?.code).toBe("FORBIDDEN");

    // And the product is unchanged (still owned by A, not renamed):
    const check = await api("GET", `/products/${product.id}`, undefined, sellerA.seller.token);
    expect((check.body as any).product.name).not.toBe("Hijacked");
  });

  test("3. Customer orders an available product → Success (server price)", async () => {
    const { seller, storeId } = await setupSeller();
    const product = await createProduct(seller.token, storeId);
    await setInventory(seller.token, product.id, 5);

    const customer = await signup("CUSTOMER", "customer");
    const res = await api("POST", "/orders", {
      store_id: storeId,
      items: [{ product_id: product.id, quantity: 2 }],
    }, customer.token);

    expect(res.status).toBe(200);
    const order = (res.body as any).order;
    expect(order.total_cents).toBe(50000 * 2); // 100000, from DB not client
    expect(order.items).toHaveLength(1);
    expect(order.items[0].unit_price_cents).toBe(50000);
  });

  test("4. Customer orders more than available stock → Denied (409)", async () => {
    const { seller, storeId } = await setupSeller();
    const product = await createProduct(seller.token, storeId);
    await setInventory(seller.token, product.id, 3);

    const customer = await signup("CUSTOMER", "customer");
    const res = await api("POST", "/orders", {
      store_id: storeId,
      items: [{ product_id: product.id, quantity: 99 }],
    }, customer.token);

    expect(res.status).toBe(409);
    expect((res.body as any).error?.code).toBe("CONFLICT");
    expect((res.body as any).error?.details?.available).toBe(3);
  });

  test("5. Two simultaneous orders for the last item → exactly one succeeds", async () => {
    const { seller, storeId } = await setupSeller();
    const product = await createProduct(seller.token, storeId);
    await setInventory(seller.token, product.id, 1); // ONE last item

    const customer = await signup("CUSTOMER", "customer");

    const makeOrder = () =>
      api("POST", "/orders", {
        store_id: storeId,
        items: [{ product_id: product.id, quantity: 1 }],
      }, customer.token);

    // Fire BOTH requests at once so they truly race for the single unit.
    const [res1, res2] = await Promise.all([makeOrder(), makeOrder()]);

    const statuses = [res1.status, res2.status];
    const successes = statuses.filter((s) => s === 200).length;
    const conflicts = statuses.filter((s) => s === 409).length;

    // Exactly one succeeds and exactly one is denied.
    expect(successes).toBe(1);
    expect(conflicts).toBe(1);

    // The winning order's total must be server-owned.
    const winner = res1.status === 200 ? res1 : res2;
    expect((winner.body as any).order.total_cents).toBe(50000);
  });

  test("5b. (extra) A price injected by the client is rejected (A5)", async () => {
    const { seller, storeId } = await setupSeller();
    const product = await createProduct(seller.token, storeId, { price_cents: 50000 });
    await setInventory(seller.token, product.id, 5);
    const customer = await signup("CUSTOMER", "customer");

    const res = await api("POST", "/orders", {
      store_id: storeId,
      items: [{ product_id: product.id, quantity: 1 }],
      price_cents: 5, // attacker tries to set 5 FCFA
    }, customer.token);

    expect(res.status).toBe(400);
    expect((res.body as any).error?.code).toBe("INVALID_INPUT");
  });

  test("5c. (extra) idempotency: same key + same payload → one order (B2)", async () => {
    const { seller, storeId } = await setupSeller();
    const product = await createProduct(seller.token, storeId);
    await setInventory(seller.token, product.id, 10);
    const customer = await signup("CUSTOMER", "customer");

    const key = `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const payload = { store_id: storeId, idempotency_key: key, items: [{ product_id: product.id, quantity: 1 }] };

    const res1 = await api("POST", "/orders", payload, customer.token);
    const res2 = await api("POST", "/orders", payload, customer.token);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect((res2.body as any).idempotent).toBe(true);
    expect((res1.body as any).order.id).toBe((res2.body as any).order.id);
  });

  test("5d. (extra) same idempotency key with a different payload → conflict (B2)", async () => {
    const { seller, storeId } = await setupSeller();
    const p1 = await createProduct(seller.token, storeId);
    await setInventory(seller.token, p1.id, 10);
    const customer = await signup("CUSTOMER", "customer");

    const key = `idem-conflict-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const res1 = await api("POST", "/orders", {
      store_id: storeId, idempotency_key: key, items: [{ product_id: p1.id, quantity: 1 }],
    }, customer.token);
    const res2 = await api("POST", "/orders", {
      store_id: storeId, idempotency_key: key, items: [{ product_id: p1.id, quantity: 3 }],
    }, customer.token);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(409);
    expect((res2.body as any).error?.code).toBe("IDEMPOTENCY_CONFLICT");
  });
});
