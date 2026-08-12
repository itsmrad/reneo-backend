-- ============================================================================
-- 0001_initial_schema.sql
-- Reneo — Backend Developer Internship Assessment
-- ----------------------------------------------------------------------------
-- Core relational schema. Money is stored as integer _cents_ (BIGINT) to avoid
-- floating-point rounding on currency arithmetic. All FK relationships enforce
-- referential integrity; indexes are created for the join/search columns we
-- know we will filter and sort on (see README for EXPLAIN output).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------
create extension if not exists "pgcrypto";
create extension if not exists "pg_trgm";  -- trigram indexes for fuzzy text search

-- ---------------------------------------------------------------------------
-- ENUM types
-- ---------------------------------------------------------------------------
do $$ begin
  create type app_role as enum ('SELLER', 'CUSTOMER');
exception when duplicate_object then null; end $$;

do $$ begin
  create type order_status as enum ('PENDING', 'CONFIRMED', 'FULFILLED', 'CANCELLED');
exception when duplicate_object then null; end $$;

do $$ begin
  create type event_status as enum ('PENDING', 'SENT', 'FAILED');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- profiles
-- One row per authenticated user. Linked 1:1 to auth.users.
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  role        app_role not null default 'CUSTOMER',
  display_name text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- stores
-- A seller owns at most one store. Owner is the profiles.id.
-- ---------------------------------------------------------------------------
create table if not exists public.stores (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null unique references public.profiles (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 120),
  description text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists stores_owner_id_idx on public.stores (owner_id);

-- ---------------------------------------------------------------------------
-- products
-- Each product belongs to a store. price in integer cents.
-- ---------------------------------------------------------------------------
create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references public.stores (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 200),
  description text,
  category    text,
  price_cents bigint not null check (price_cents >= 0),
  is_archived boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- GIN index over a generated tsvector for fast full-text search (→ README EXPLAIN).
alter table public.products
  add column if not exists search tsvector
  generated always as (
    setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(category, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(description, '')), 'C')
  ) stored;

create index if not exists products_search_idx on public.products using gin (search);
create index if not exists products_store_idx on public.products (store_id);
create index if not exists products_category_price_idx on public.products (category, price_cents);
create index if not exists products_price_idx on public.products (price_cents);

-- ---------------------------------------------------------------------------
-- inventory
-- Quantity tracking per product (1:1). `version` is an optimistic-locking
-- cursor used to make concurrent stock decrements race-safe (see README B1).
-- ---------------------------------------------------------------------------
create table if not exists public.inventory (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null unique references public.products (id) on delete cascade,
  quantity    integer not null default 0 check (quantity >= 0),
  version     integer not null default 0,
  updated_at  timestamptz not null default now()
);

create index if not exists inventory_product_idx on public.inventory (product_id);

-- ---------------------------------------------------------------------------
-- orders
-- Server-owned truth: total_cents is computed by the backend inside the
-- transaction, NEVER taken from the client. idempotency_key is UNIQUE so
-- retried/custom keys cannot create duplicate orders (see README B2).
-- ---------------------------------------------------------------------------
create table if not exists public.orders (
  id               uuid primary key default gen_random_uuid(),
  customer_id      uuid not null references public.profiles (id) on delete cascade,
  store_id         uuid not null references public.stores (id) on delete cascade,
  status           order_status not null default 'PENDING',
  total_cents      bigint not null check (total_cents >= 0),
  idempotency_key  text,
  created_at       timestamptz not null default now()
);

create unique index if not exists orders_idempotency_key_idx on public.orders (idempotency_key)
  where idempotency_key is not null;

create index if not exists orders_customer_idx on public.orders (customer_id);
create index if not exists orders_store_idx on public.orders (store_id);

-- ---------------------------------------------------------------------------
-- order_items
-- Snapshot of product price at order time (unit_price_cents) — the client can
-- change the product price later without rewriting historical orders.
-- ---------------------------------------------------------------------------
create table if not exists public.order_items (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references public.orders (id) on delete cascade,
  product_id       uuid not null references public.products (id),
  quantity         integer not null check (quantity > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  line_total_cents bigint not null check (line_total_cents >= 0)
);

create index if not exists order_items_order_idx on public.order_items (order_id);

-- ---------------------------------------------------------------------------
-- events
-- Outbox pattern: order creation writes an ORDER_CREATED event here inside the
-- same transaction as the order, so the event is never orphaned. A dispatcher
-- then delivers it (see README B3).
-- ---------------------------------------------------------------------------
create table if not exists public.events (
  id           uuid primary key default gen_random_uuid(),
  type         text not null,
  order_id     uuid references public.orders (id) on delete cascade,
  payload      jsonb not null default '{}'::jsonb,
  status       event_status not null default 'PENDING',
  attempts     integer not null default 0,
  created_at   timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists events_status_idx on public.events (status);

-- ============================================================================
-- Timestamp maintenance helper
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_stores_updated_at on public.stores;
create trigger trg_stores_updated_at before update on public.stores
  for each row execute function public.set_updated_at();

drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at before update on public.products
  for each row execute function public.set_updated_at();

drop trigger if exists trg_inventory_updated_at on public.inventory;
create trigger trg_inventory_updated_at before update on public.inventory
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 1:1 inventory row auto-created whenever a product is inserted.
-- ============================================================================
create or replace function public.create_inventory_row()
returns trigger language plpgsql as $$
begin
  insert into public.inventory (product_id) values (new.id);
  return new;
end $$;

drop trigger if exists trg_products_create_inventory on public.products;
create trigger trg_products_create_inventory after insert on public.products
  for each row execute function public.create_inventory_row();

-- ============================================================================
-- Auto-create a profile whenever a user signs up through Supabase Auth.
-- Prevents profile/session race conditions and needs no service-role call.
-- ============================================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
