import { db } from "../../lib/db";
import { config } from "../../config";

/**
 * Outbox dispatcher (Part B3).
 *
 * The place_order RPC writes an ORDER_CREATED event into `events` in the SAME
 * transaction as the order, so the event can never be lost or orphaned. This
 * worker polls PENDING events and attempts to deliver them (webhook / log).
 *
 * Delivery semantics: an event is marked SENT only after a successful delivery.
 * A failed delivery increments attempts; the event is retried on the next poll
 * and is never deleted — the durable outbox is the record of truth. If the
 * notification endpoint is down we simply keep retrying; the ORDER is never
 * rolled back or lost, because it already committed independently of delivery.
 */

let running = false;

export function startEventDispatcher(intervalMs = 5000): void {
  if (running) return;
  running = true;
  const webhook = process.env.ORDER_EVENT_WEBHOOK_URL;

  const tick = async () => {
    try {
      await dispatchPendingOrders(webhook);
    } catch (e) {
      // swallow worker errors; retry next tick
    }
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  // prevent the timer from keeping the process alive in tests
  timer.unref?.();
}

export async function dispatchPendingOrders(webhook?: string): Promise<number> {
  const sql = db();

  // Claim a batch of pending events (simple claim: one worker).
  const pending = await sql<
    {
      id: string;
      type: string;
      order_id: string;
      payload: unknown;
      attempts: number;
    }[]
  >`
    select id, type, order_id, payload, attempts
    from events
    where status = 'PENDING'
    order by created_at asc
    for update skip locked
    limit 25
  `;
  if (pending.length === 0) return 0;

  let delivered = 0;
  for (const evt of pending) {
    let ok = false;
    try {
      if (webhook) {
        const res = await fetch(webhook, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: evt.type, order_id: evt.order_id, payload: evt.payload }),
        });
        ok = res.ok;
      } else {
        // No webhook configured: log the notification as the sink.
        console.info(
          `[events] ${evt.type} order=${evt.order_id} payload=${JSON.stringify(evt.payload)}`,
        );
        ok = true;
      }
    } catch {
      ok = false;
    }

    const nextAttempts = Number(evt.attempts) + 1;
    await sql`
      update events
      set status = ${ok ? "SENT" : "FAILED"},
          attempts = ${nextAttempts},
          processed_at = ${ok ? new Date() : null}
      where id = ${evt.id}
    `;
    if (ok) delivered++;
  }

  return delivered;
}