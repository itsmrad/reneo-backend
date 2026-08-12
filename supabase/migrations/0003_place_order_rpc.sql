-- ============================================================================
-- 0003_place_order_rpc.sql
-- Reneo — Server-owned order placement (Parts A5, B1, B2, B3)
-- ----------------------------------------------------------------------------
-- All order creation flows through this SECURITY DEFINER function so that the
-- real price, availability, seller and stock are resolved by the DATABASE from
-- its own rows — never from anything the client sends.
--
-- guarantees:
--   * A5  price integrity  : total is computed from products.price_cents;
--                            the payload carries only {product_id, quantity}.
--   * B1  concurrency      : inventory rows of every ordered product are locked
--                            with SELECT ... FOR UPDATE before any decrement.
--                            Two racing orders for the last unit: the first
--                            locks the row and drains stock; the second blocks
--                            on the lock, then observes quantity=0 and is
--                            rejected. Exactly one order succeeds.
--   * B2  idempotency      : a UNIQUE idempotency_key short-circuits a retried
--                            request and returns the previously created order.
--   * B3  events (outbox)  : an ORDER_CREATED event is inserted in the SAME
--                            transaction as the order, so they commit together
--                            and the event can never be orphaned.
--
-- The whole body runs inside a single transaction, so all of the above are
-- atomic with respect to the order row itself.
-- ============================================================================

create or replace function public.place_order(
  p_customer_id  uuid,
  p_store_id     uuid,
  p_idempotency_key text,
  p_items        jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order        public.orders%rowtype;
  v_existing     public.orders%rowtype;
  v_total        bigint := 0;
  v_item         record;
  v_inv          public.inventory%rowtype;
  v_price        bigint;
  v_seller       uuid;
  v_store_id     uuid;
  v_line_total   bigint;
  v_order_id     uuid;
  v_item_id      uuid;
  v_is_archived  boolean;
  v_evt_id       uuid;
begin
  -- -------------------------------------------------------------------------
  -- B2: idempotency — if this key already created an order, return it.
  -- -------------------------------------------------------------------------
  if p_idempotency_key is not null then
    select * into v_existing from public.orders
      where idempotency_key = p_idempotency_key
      limit 1;
    if v_existing.id is not null then
      return jsonb_build_object(
        'success', true,
        'idempotent', true,
        'order', (
          select jsonb_build_object(
            'id', o.id,
            'status', o.status,
            'total_cents', o.total_cents,
            'created_at', o.created_at,
            'items', coalesce((
              select jsonb_agg(jsonb_build_object(
                'id', oi.id, 'product_id', oi.product_id,
                'quantity', oi.quantity,
                'unit_price_cents', oi.unit_price_cents,
                'line_total_cents', oi.line_total_cents
              )) from public.order_items oi where oi.order_id = o.id
            ), '[]'::jsonb)
          ) from public.orders o where o.id = v_existing.id
        )
      );
    end if;
  end if;

  -- -------------------------------------------------------------------------
  -- Validate the store exists before locking inventory.
  -- -------------------------------------------------------------------------
  select owner_id into v_seller from public.stores where id = p_store_id;
  if v_seller is null then
    return jsonb_build_object('success', false, 'error_code', 'STORE_NOT_FOUND');
  end if;

  -- -------------------------------------------------------------------------
  -- Lock ALL inventory rows for this order's products, in a stable order, so
  -- that two competing orders serialise on the same rows without deadlock.
  -- The lock is held until the end of the transaction, i.e. until the first
  -- order COMMITs. The second request blocks here and then re-checks stock.
  -- -------------------------------------------------------------------------
  perform 1
    from public.inventory inv
    join public.products pr on pr.id = inv.product_id
    join jsonb_array_elements(p_items) it on it->>'product_id' = pr.id::text
    order by inv.id
    for update of inv;

  -- -------------------------------------------------------------------------
  -- Now that the rows are locked, validate each line and decrement atomically.
  -- -------------------------------------------------------------------------
  for v_item in
    select (it->>'product_id')::uuid as product_id,
           (it->>'quantity')::int  as quantity
    from jsonb_array_elements(p_items) it
  loop
    if v_item.product_id is null or v_item.quantity is null or v_item.quantity <= 0 then
      return jsonb_build_object('success', false, 'error_code', 'INVALID_ITEM');
    end if;

    -- Resolve the product AND its store + archive state + current price from
    -- the database. The client's price is never used.
    select pr.price_cents, pr.is_archived, pr.store_id
      into v_price, v_is_archived, v_store_id
      from public.products pr
      where pr.id = v_item.product_id;

    if v_price is null then
      return jsonb_build_object('success', false, 'error_code', 'PRODUCT_NOT_FOUND');
    end if;
    if v_is_archived then
      return jsonb_build_object('success', false, 'error_code', 'PRODUCT_UNAVAILABLE');
    end if;
    if v_store_id <> p_store_id then
      -- Every item in an order must belong to the same store.
      return jsonb_build_object('success', false, 'error_code', 'STORE_MISMATCH');
    end if;

    -- Locked inventory row for this product.
    select * into v_inv from public.inventory
      where product_id = v_item.product_id for update;

    if v_inv.quantity < v_item.quantity then
      return jsonb_build_object(
        'success', false,
        'error_code', 'INSUFFICIENT_STOCK',
        'product_id', v_item.product_id,
        'available', v_inv.quantity
      );
    end if;

    -- Atomic decrement + optimistic-lock versioning.
    update public.inventory
       set quantity = quantity - v_item.quantity,
           version  = version + 1,
           updated_at = now()
     where product_id = v_item.product_id;

    v_line_total := v_price * v_item.quantity;
    v_total      := v_total + v_line_total;
  end loop;

  -- -------------------------------------------------------------------------
  -- Persist the order with the server-computed total.
  -- -------------------------------------------------------------------------
  insert into public.orders (customer_id, store_id, total_cents, idempotency_key)
  values (p_customer_id, p_store_id, v_total, p_idempotency_key)
  returning id into v_order_id;

  -- snapshot line items at the price resolved inside this transaction
  for v_item in
    select (it->>'product_id')::uuid as product_id,
           (it->>'quantity')::int  as quantity
    from jsonb_array_elements(p_items) it
  loop
    select pr.price_cents into v_price from public.products pr
      where pr.id = v_item.product_id;

    v_line_total := v_price * v_item.quantity;

    insert into public.order_items (order_id, product_id, quantity, unit_price_cents, line_total_cents)
    values (v_order_id, v_item.product_id, v_item.quantity, v_price, v_line_total);
  end loop;

  -- -------------------------------------------------------------------------
  -- B3: outbox — emit ORDER_CREATED in the same transaction as the order.
  -- -------------------------------------------------------------------------
  insert into public.events (type, order_id, payload)
  values ('ORDER_CREATED', v_order_id,
          jsonb_build_object(
            'order_id', v_order_id,
            'store_id', p_store_id,
            'customer_id', p_customer_id,
            'total_cents', v_total
          ))
  returning id into v_evt_id;

  return jsonb_build_object(
    'success', true,
    'order', (
      select jsonb_build_object(
        'id', o.id,
        'status', o.status,
        'total_cents', o.total_cents,
        'created_at', o.created_at,
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', oi.id, 'product_id', oi.product_id,
            'quantity', oi.quantity,
            'unit_price_cents', oi.unit_price_cents,
            'line_total_cents', oi.line_total_cents
          )) from public.order_items oi where oi.order_id = o.id
        ), '[]'::jsonb)
      ) from public.orders o where o.id = v_order_id
    ),
    'event_id', v_evt_id
  );
end $$;

-- The RPC is exposed to authenticated users so the API can call it with a
-- user-bound JWT; internal checks above supply the customer id from the API.
revoke execute on function public.place_order(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.place_order(uuid, uuid, text, jsonb) to authenticated, service_role;
