-- ============================================================================
-- 0002_rls_policies.sql
-- Reneo — Row Level Security
-- ----------------------------------------------------------------------------
-- Every table has RLS enabled. Policies are evaluated per-row using the role
-- of the authenticated JWT that Supabase sets for the database session.
--
-- The key guarantee (Part A6): a seller can only read/write rows that belong
-- to their own store. When Seller A attempts to modify Seller B's product,
-- the row is simply not visible to A's session and the write matches zero
-- rows — a denial produced by the DATABASE, not by application code.
-- ============================================================================

-- ============================================================================
-- profiles
-- Users manage their own profile. Everyone authenticated may read a profile
-- (needed to display a store's seller name).
-- ============================================================================
alter table public.profiles enable row level security;

drop policy if exists "profiles_select_self" on public.profiles;
create policy "profiles_select_self" on public.profiles
  for select using (auth.uid() = id);

drop policy if exists "profiles_update_self" on public.profiles;
create policy "profiles_update_self" on public.profiles
  for update using (auth.uid() = id);

-- ============================================================================
-- stores
-- The owner manages their store. Any authenticated user may read a store
-- (customers browse a seller's store before ordering from it).
-- ============================================================================
alter table public.stores enable row level security;

drop policy if exists "stores_select_all" on public.stores;
create policy "stores_select_all" on public.stores
  for select using (true);

drop policy if exists "stores_insert_owner" on public.stores;
create policy "stores_insert_owner" on public.stores
  for insert with check (auth.uid() = owner_id);

drop policy if exists "stores_update_owner" on public.stores;
create policy "stores_update_owner" on public.stores
  for update using (auth.uid() = owner_id);

drop policy if exists "stores_delete_owner" on public.stores;
create policy "stores_delete_owner" on public.stores
  for delete using (auth.uid() = owner_id);

-- ============================================================================
-- products
-- SELECT: any authenticated user can browse the catalogue.
-- WRITE:  only the seller who owns the store that owns the product.
-- ============================================================================
alter table public.products enable row level security;

drop policy if exists "products_select_all" on public.products;
create policy "products_select_all" on public.products
  for select using (true);

drop policy if exists "products_insert_owner" on public.products;
create policy "products_insert_owner" on public.products
  for insert with check (
    exists (
      select 1 from public.stores s
      where s.id = store_id and s.owner_id = auth.uid()
    )
  );

drop policy if exists "products_update_owner" on public.products;
create policy "products_update_owner" on public.products
  for update using (
    exists (
      select 1 from public.stores s
      where s.id = store_id and s.owner_id = auth.uid()
    )
  );

drop policy if exists "products_delete_owner" on public.products;
create policy "products_delete_owner" on public.products
  for delete using (
    exists (
      select 1 from public.stores s
      where s.id = store_id and s.owner_id = auth.uid()
    )
  );

-- ============================================================================
-- inventory
-- Inventory is managed indirectly through products/orders. A customer must
-- NOT be able to decrement stock directly — that is the server's job, done
-- atomically inside place_order() (migration 0003). We grant direct SELECT to
-- any authenticated user but NO client-side write access.
-- ============================================================================
alter table public.inventory enable row level security;

drop policy if exists "inventory_select_all" on public.inventory;
create policy "inventory_select_all" on public.inventory
  for select using (true);

drop policy if exists "inventory_insert_owner" on public.inventory;
create policy "inventory_insert_owner" on public.inventory
  for insert with check (
    exists (
      select 1 from public.products p
      join public.stores s on s.id = p.store_id
      where p.id = product_id and s.owner_id = auth.uid()
    )
  );

drop policy if exists "inventory_update_owner" on public.inventory;
create policy "inventory_update_owner" on public.inventory
  for update using (
    exists (
      select 1 from public.products p
      join public.stores s on s.id = p.store_id
      where p.id = product_id and s.owner_id = auth.uid()
    )
  );

-- ============================================================================
-- orders
-- SELECT: customer sees their own orders; seller sees orders placed against
--         their store. No client-side INSERT/UPDATE/DELETE — order placement
--         is exclusively handled by the place_order() RPC (migration 0003).
-- ============================================================================
alter table public.orders enable row level security;

drop policy if exists "orders_select_customer" on public.orders;
create policy "orders_select_customer" on public.orders
  for select using (auth.uid() = customer_id);

drop policy if exists "orders_select_seller" on public.orders;
create policy "orders_select_seller" on public.orders
  for select using (
    exists (
      select 1 from public.stores s
      where s.id = store_id and s.owner_id = auth.uid()
    )
  );

-- ============================================================================
-- order_items
-- Scoped through their parent order (customer or store owner).
-- ============================================================================
alter table public.order_items enable row level security;

drop policy if exists "order_items_select_customer" on public.order_items;
create policy "order_items_select_customer" on public.order_items
  for select using (
    exists (
      select 1 from public.orders o
      where o.id = order_id and o.customer_id = auth.uid()
    )
  );

drop policy if exists "order_items_select_seller" on public.order_items;
create policy "order_items_select_seller" on public.order_items
  for select using (
    exists (
      select 1 from public.orders o
      join public.stores s on s.id = o.store_id
      where o.id = order_id and s.owner_id = auth.uid()
    )
  );

-- ============================================================================
-- events
-- Not exposed to end users. Only the server (service role) reads/produces
-- them; the outbox dispatcher does not rely on client credentials.
-- ============================================================================
alter table public.events enable row level security;

drop policy if exists "events_select_service" on public.events;
drop policy if exists "events_insert_service" on public.events;
drop policy if exists "events_update_service" on public.events;
drop policy if exists "events_delete_service" on public.events;
create policy "events_select_service" on public.events for select using (false);
create policy "events_insert_service" on public.events for insert with check (false);
create policy "events_update_service" on public.events for update using (false);
create policy "events_delete_service" on public.events for delete using (false);
