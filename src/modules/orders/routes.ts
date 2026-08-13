import { Elysia, t } from "elysia";
import { config } from "../../config";
import { Errors, fromPlaceOrderResult } from "../../lib/errors";
import { authResolver, ensureRole } from "../../middleware/auth";

// Part A5: a price sent by the client must be REJECTED, never trusted.
// Elysia strips unknown keys during schema validation, so we inspect the raw
// request body before it is consumed (onRequest) and reject it outright.
const FORBIDDEN_ORDER_FIELDS = ["price_cents", "unit_price", "unit_price_cents", "price"];

// The hook sees the full request path, so it has to account for the mount point
// (BASE_PATH): behind a shared proxy this is "/reneo/orders", not "/orders".
const ORDERS_PATH = `${config.basePath}/orders`;

export const orderRoutes = new Elysia({ prefix: "/orders" })
  .derive(authResolver)
  .onRequest(async ({ request, set }) => {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (request.method !== "POST" || path !== ORDERS_PATH) return;
    let text = "";
    try {
      text = await request.clone().text();
    } catch {
      return;
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      return; // let Elysia's JSON parser produce its validation error
    }
    const junk = Object.keys(parsed).filter((k) => FORBIDDEN_ORDER_FIELDS.includes(k));
    if (junk.length > 0) {
      set.status = 400;
      return {
        success: false,
        error: {
          code: "INVALID_INPUT",
          message: `Unexpected field(s) in order payload: ${junk.join(", ")}`,
        },
      };
    }
  })

  // -------------------------------------------------------------------------
  // POST /orders — place an order (CUSTOMER only).
  //
  // The client sends ONLY the store_id, an optional idempotency key and the
  // line items (product_id + quantity). NO price may appear in the payload — a
  // price is resolved from the database inside the place_order RPC.
  // -------------------------------------------------------------------------
  .post(
    "/",
    async ({ body, auth }) => {
      ensureRole("CUSTOMER", auth.role);

      const { data, error } = await auth.sb.rpc("place_order", {
        p_store_id: body.store_id,
        p_idempotency_key: body.idempotency_key ?? null,
        // Pass a real JSON array — PostgREST encodes it for the jsonb param.
        p_items: body.items.map((i) => ({ product_id: i.product_id, quantity: i.quantity })),
      });

      if (error) {
        throw Errors.conflict(`Order failed: ${error.message}`);
      }

      const result = data as {
        success: boolean;
        idempotent?: boolean;
        error_code?: string;
        product_id?: string;
        available?: number;
        order?: unknown;
      };

      fromPlaceOrderResult(result);
      return {
        success: true,
        idempotent: result.idempotent ?? false,
        order: result.order,
      };
    },
    {
      body: t.Object(
        {
          store_id: t.String(),
          idempotency_key: t.Optional(t.String({ minLength: 8, maxLength: 128 })),
          items: t.Array(
            t.Object({
              product_id: t.String(),
              quantity: t.Integer({ minimum: 1 }),
            }),
            { minItems: 1 },
          ),
        },
        // Deliberately NOT additionalProperties:false — Elysia silently strips
        // unknown keys. We want them PRESERVED so the handler can reject any
        // injected price (Part A5) instead of quietly ignoring it.
      ),
      detail: { summary: "Place an order (customer)" },
    },
  )

  // -------------------------------------------------------------------------
  // GET /orders — list orders the authenticated user can see.
  // Customers see their own; sellers see orders against their store.
  // -------------------------------------------------------------------------
  .get(
    "/",
    async ({ auth }) => {
      let query = auth.sb
        .from("orders")
        .select("id, status, total_cents, created_at, store_id")
        .order("created_at", { ascending: false });

      if (auth.role === "CUSTOMER") {
        query = query.eq("customer_id", auth.userId);
      }
      // SELLER: rows are RLS-filtered server-side to their own store orders.

      const { data, error } = await query;
      if (error) throw Errors.invalidInput(error.message);
      return { success: true, orders: data ?? [] };
    },
    { detail: { summary: "List my orders (customer) or store orders (seller)" } },
  )

  // -------------------------------------------------------------------------
  // GET /orders/:id — fetch one order with its items.
  // -------------------------------------------------------------------------
  .get(
    "/:id",
    async ({ params, auth }) => {
      const { data: order, error } = await auth.sb
        .from("orders")
        .select("id, customer_id, store_id, status, total_cents, created_at")
        .eq("id", params.id)
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!order) throw Errors.notFound("Order not found");

      const { data: items } = await auth.sb
        .from("order_items")
        .select("product_id, quantity, unit_price_cents, line_total_cents")
        .eq("order_id", order.id);
      return { success: true, order: { ...order, items: items ?? [] } };
    },
    { params: t.Object({ id: t.String() }) },
  );