import { Elysia } from "elysia";
import { db } from "../../lib/db";

/**
 * Events read endpoints (server/service context). Used by the frontend demo to
 * show the outbox in action. Production would scope this behind an internal
 * route, but for this assignment it documents the B3 event flow.
 */
export const eventRoutes = new Elysia({ prefix: "/events" })
  .get(
    "/",
    async () => {
      const sql = db();
      const events = await sql`
        select id, type, order_id, payload, status, attempts, created_at, processed_at
        from events
        order by created_at desc
        limit 100
      `;
      return { success: true, events };
    },
    { detail: { summary: "List order events (outbox)" } },
  )

  // Trigger a dispatcher run immediately (useful to observe delivery).
  .post(
    "/dispatch",
    async () => {
      const { dispatchPendingOrders } = await import("./dispatcher");
      const delivered = await dispatchPendingOrders(process.env.ORDER_EVENT_WEBHOOK_URL);
      return { success: true, delivered };
    },
    { detail: { summary: "Run the outbox dispatcher once" } },
  );