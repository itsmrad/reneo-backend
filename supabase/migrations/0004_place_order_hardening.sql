-- ============================================================================
-- 0004_place_order_hardening.sql
-- Reneo — hardening the order placement path
-- ----------------------------------------------------------------------------
-- Two improvements over 0003:
--   1. The customer id is now derived from the caller's JWT (auth.uid())
--      instead of a client-supplied argument, so a user can never place an
--      order as someone else.
--   2. Orders remember a sha256 of the items payload so that re-using an
--      idempotency key with a DIFFERENT payload returns an explicit
--      IDEMPOTENCY_CONFLICT instead of silently returning the old order.
-- ============================================================================

alter table public.orders add column if not exists payload_hash text;

create or replace function public.place_order(
  p_store_id        uuid,
  p_idempotency_key text,
  p_items           jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer_id  uuid := auth.uid();
  v_existing     public.orders%rowtype;
  v_total        bigint := 0;
  v_item         record;
  v_inv          public.inventory%rowtype;
  v_price        bigint;
  v_seller       uuid;
  v_store_id     uuid;
  v_line_total   bigint;
  v_order_id     uuid;
  v_is_archived  boolean;
  v_hash         text;
  v_evt_id       uuid;
begin
  if v_customer_id is null then
    return jsonb_build_object('success', false, 'error_code', 'UNAUTHENTICATED');
  end if;

  v_hash := encode(sha256((coalesce(p_idempotency_key, '') || ':' || p_items::text)::bytea), 'hex');

  -- -------------------------------------------------------------------------
  -- B2: idempotency — key already used? Same payload → return it (idempotent).
  --                                   Different payload → conflict.
  -- -------------------------------------------------------------------------
  if p_idempotency_key is not null then
    select * into v_existing from public.orders
      where idempotency_key = p_idempotency_key
      order by created_at desc
      limit 1;
    if v_existing.id is not null then
      if v_existing.payload_hash = v_hash then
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
      else
        return jsonb_build_object('success', false, 'error_code', 'IDEMPOTENCY_CONFLICT');
      end if;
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
  -- two competing orders serialise without deadlock. The lock is released only
  -- at the end of the transaction, i.e. when the winner COMMITs. The loser
  -- blocks here, then observes drained stock and is rejected.
  -- -------------------------------------------------------------------------
  perform 1
    from public.inventory inv
    join public.products pr on pr.id = inv.product_id
    join jsonb_array_elements(p_items) it on it->>'product_id' = pr.id::text
    order by inv.id
    for update of inv;

  -- -------------------------------------------------------------------------
  -- Validate each line and resolve authoritative data from the DB.
  -- -------------------------------------------------------------------------
  for v_item in
    select (it->>'product_id')::uuid as product_id,
           (it->>'quantity')::int  as quantity
    from jsonb_array_elements(p_items) it
  loop
    if v_item.product_id is null or v_item.quantity is null or v_item.quantity <= 0 then
      return jsonb_build_object('success', false, 'error_code', 'INVALID_ITEM');
    end if;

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
      return jsonb_build_object('success', false, 'error_code', 'STORE_MISMATCH');
    end if;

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

    update public.inventory
       set quantity = quantity - v_item.quantity,
           version  = version + 1,
           updated_at = now()
     where product_id = v_item.product_id;

    v_line_total := v_price * v_item.quantity;
    v_total      := v_total + v_line_total;
  end loop;

  -- -------------------------------------------------------------------------
  -- Persist order + snapshot line items + outbox event atomically.
  -- -------------------------------------------------------------------------
  insert into public.orders (customer_id, store_id, total_cents, idempotency_key, payload_hash)
  values (v_customer_id, p_store_id, v_total, p_idempotency_key, v_hash)
  returning id into v_order_id;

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

  insert into public.events (type, order_id, payload)
  values ('ORDER_CREATED', v_order_id,
          jsonb_build_object(
            'order_id', v_order_id,
            'store_id', p_store_id,
            'customer_id', v_customer_id,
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

revoke execute on function public.place_order(uuid, text, jsonb) from public, anon;
grant execute on function public.place_order(uuid, text, jsonb) to authenticated, service_role;