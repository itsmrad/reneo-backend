import { Elysia } from "elysia";
import { db } from "../../lib/db";
import { Errors } from "../../lib/errors";
import { authResolver } from "../../middleware/auth";

/**
 * Outbox read endpoints (Part B3), used by the console to show the event flow.
 *
 * The `events` table is service-role only — its RLS policies deny every
 * authenticated role outright — so these handlers cannot simply hand the table
 * to the caller. Instead the caller's *visible orders* are resolved through the
 * RLS-bound client first, and only events for those orders are returned. A
 * customer therefore sees events for their own orders, a seller for their
 * store's orders, and nobody sees anyone else's payloads.
 */
export const eventRoutes = new Elysia({ prefix: "/events" })
  .derive(authResolver)
  .get(
    "/",
    async ({ auth }) => {
      // RLS decides what this caller may see; we never re-implement that rule.
      const { data: orders, error } = await auth.sb
        .from("orders")
        .select("id")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw Errors.invalidInput(error.message);

      const orderIds = (orders ?? []).map((o) => o.id as string);
      if (orderIds.length === 0) return { success: true, events: [] };

      const sql = db();
      const events = await sql`
        select id, type, order_id, payload, status, attempts, created_at, processed_at
        from events
        where order_id in ${sql(orderIds)}
        order by created_at desc
        limit 100
      `;
      return { success: true, events };
    },
    { detail: { summary: "List order events (outbox) visible to the caller" } },
  )

  // Trigger a dispatcher run immediately (useful to observe delivery).
  // Requires authentication; it returns only a delivered count, never payloads.
  .post(
    "/dispatch",
    async () => {
      const { dispatchPendingOrders } = await import("./dispatcher");
      const delivered = await dispatchPendingOrders(process.env.ORDER_EVENT_WEBHOOK_URL);
      return { success: true, delivered };
    },
    { detail: { summary: "Run the outbox dispatcher once" } },
  );
