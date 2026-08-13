# Reneo Backend — Technical Assessment

A production-minded backend for **Reneo**, a commerce platform where solo
entrepreneurs in Africa manage their own catalogues while customers place
orders across sellers.

Built with **Bun + Elysia + Supabase (PostgreSQL)** for the Reneo **Backend
Developer Internship** technical assessment.

## Live demo

| | |
| --- | --- |
| **Console (start here)** | **http://13.221.158.220/reneo** |
| API reference (OpenAPI) | http://13.221.158.220/reneo/docs |
| Raw spec | http://13.221.158.220/reneo/openapi.yaml |
| Health | http://13.221.158.220/reneo/health |

Open the console and click **⚡ Seed demo accounts** to get a seller, a customer,
a store, products and stock in one step — then place an order.

The instance shares a host with an unrelated application, so this API is mounted
under **`/reneo`** (`BASE_PATH=/reneo`); every route is `/reneo/<path>`, e.g.
`POST /reneo/orders`. It is HTTP-only: there is no domain on the box, so there is
no certificate. Treat the demo credentials as throwaway — see
[Deployment](#deployment).

> **TL;DR (local)** — `bun install` → configure `.env` → `bun run dev` → open
> `http://localhost:3000` → click **⚡ Seed demo accounts**. Run the test suite
> with `bun test`.

---

## Table of contents

1. [Live demo](#live-demo)
2. [Highlights](#highlights)
3. [Architecture](#architecture)
4. [Setup](#setup)
5. [Deployment](#deployment)
6. [Project structure](#project-structure)
7. [Database schema & design decisions](#database-schema--design-decisions)
8. [API reference](#api-reference)
9. [Part A — Core](#part-a--core)
10. [Part B — Challenges](#part-b--challenges)
11. [Part C — Automated tests](#part-c--automated-tests)
12. [Part D — Written answers](#part-d--written-answers)
13. [Security](#security)
14. [Known limitations](#known-limitations)
15. [Deliverables checklist](#deliverables-checklist)

---

## Highlights

- **Correctness under concurrency is the priority.** Stock is drained by a
  `SECURITY DEFINER` database function that locks rows with
  `SELECT … FOR UPDATE`; two simultaneous orders for the last item can never
  both succeed (Part B1 / test 5).
- **The server owns the truth.** Order totals are computed inside the database
  from `products.price_cents`. A `price` in the client payload is **rejected**,
  never trusted (Part A5).
- **Row Level Security is the access control.** Seller B literally cannot see
  or touch Seller A's rows — the denial comes from Postgres, not from a hidden
  button (Part A6).
- **Outbox events.** `ORDER_CREATED` events are written atomically with the
  order and dispatched asynchronously; nothing is lost (Part B3).
- **A small but real admin console** (plain HTML + Tailwind) exercises every
  endpoint so a reviewer can click through the whole product.

---

## Architecture

```
                         ┌───────────────────────────────────────────┐
                         │              Browser (UI console)         │
                         │        plain HTML + Tailwind (CDN)        │
                         └───────────────────┬───────────────────────┘
                                             │ REST / JSON
                                             ▼
                        ┌──────────────────────────────────────────┐
                        │             Bun + Elysia API              │
                        │  auth / stores / products / inventory /  │
                        │  orders / events  +  outbox dispatcher   │
                        │                                          │
                        │  JWT verify (JWKS) → RLS-bound client     │
                        └───────┬───────────────────────────┬──────┘
                                │ JWT (user-scoped)         │ service role
                                ▼                           ▼
                     ┌─────────────────────┐      ┌──────────────────────┐
                     │   Supabase GoTrue   │      │   PostgreSQL          │
                     │   (Auth, JWKS ES256)│      │   RLS policies        │
                     └─────────────────────┘      │   place_order() RPC   │
                                                  │   outbox `events` tbl │
                                                  └──────────────────────┘
```

- **Elysia** handles routing, request validation (TypeBox) and a single
  consistent error envelope.
- Every request is authenticated by verifying the Supabase-issued JWT against
  the **JWKS** endpoint (ES256). We then build a Supabase client scoped to that
  user's token, so **every row read/write passes through RLS**.
- Order placement calls the `place_order(...)` RPC, which does the atomic stock
  work and snapshot pricing **inside a single Postgres transaction**.
- The **outbox dispatcher** (a lightweight worker in the same process) polls
  `events` and delivers them (`ORDER_EVENT_WEBHOOK_URL` if set, else logs).

---

## Setup

### Prerequisites

- [Bun](https://bun.com) ≥ 1.1
- A [Supabase](https://supabase.com) project (free tier is fine)

### 1. Install dependencies

```bash
bun install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Fill in your Supabase project values:

| Variable | Description |
| --- | --- |
| `SUPABASE_URL` | `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | public anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | server-side key (bypasses RLS — never exposed) |
| `SUPABASE_JWT_SECRET` | legacy HS256 secret; current projects sign ES256 and are verified via JWKS |
| `DATABASE_URL` | pooler connection string for the outbox worker / `/events` reader |
| `SUPABASE_DB_PASSWORD` | database password, used only by `bun run db:migrate` |
| `PORT` | API port (default `3000`) |
| `BASE_PATH` | *(optional)* mount every route under a prefix, e.g. `/reneo`. Empty serves at the root |
| `CORS_ORIGINS` | comma-separated allowed origins |
| `ORDER_EVENT_WEBHOOK_URL` | *(optional)* notification endpoint for B3 |

All variables without a default are required at boot — `src/config.ts` throws on
a missing one rather than failing later with a confusing error.

> `.env` is git-ignored. **No real secrets are committed.**

### 3. Apply database migrations

A linked Supabase CLI is set up. Push migrations with:

```bash
bun run db:migrate        # supabase db push --password "$SUPABASE_DB_PASSWORD"
```

The migrations live in [`supabase/migrations/`](supabase/migrations) and
rebuild the database from scratch in order (Schema → RLS → RPC).

### 4. Run

```bash
bun run dev        # watch mode
# or
bun run start
```

Open **http://localhost:3000** — the API console is served there, and the
OpenAPI reference at **http://localhost:3000/docs**.

### 5. Tests

```bash
bun test            # everything (API + console), ~30s against live Supabase
bun run test:api    # Part C only — the five mandatory scenarios
bun run test:ui     # console wiring
```

---

## Deployment

The live demo runs on an AWS Lightsail instance (Ubuntu 24.04) that **already
hosted an unrelated application** owning ports 80/443 through a Caddy container.
Rather than move anything, Reneo was mounted beside it:

```
             http://13.221.158.220
                      │
              ┌───────▼────────┐
              │ Caddy (docker) │   existing reverse proxy, unchanged
              └───┬────────┬───┘
       /reneo*    │        │   everything else
                  ▼        ▼
   ┌──────────────────┐   ┌──────────────────┐
   │ reneo-backend    │   │ the other app    │
   │ systemd, :3000   │   │ (untouched)      │
   │ BASE_PATH=/reneo │   └──────────────────┘
   └────────┬─────────┘
            ▼
     Supabase Postgres (managed, off-box)
```

Deliberate choices:

- **`BASE_PATH=/reneo`** mounts the whole app under a prefix. A path prefix was
  necessary rather than cosmetic: the co-hosted app already serves `/`, `/health`,
  `/docs` and `/openapi.json` — the exact paths Reneo uses. Anything the browser
  resolves (the console's API base, its script URL, the spec URL in the reference
  page) is derived from the mount point, because an absolute `/openapi.yaml`
  would have loaded the *other* app's spec, which returns `200` there.
- **One additive `handle /reneo*` block** in the existing Caddyfile, backed up
  first, applied with `caddy reload` (not a restart) after `caddy validate`.
  Caddy keeps serving the old config if validation fails, so the neighbour cannot
  be taken down by a bad edit. Its containers never restarted.
- **systemd unit** (`reneo-backend.service`) with `Restart=always` and
  `MemoryMax=220M`. The box has 414 MB of RAM; the cap means a leak here gets
  this process killed rather than triggering a global OOM that could take the
  neighbour with it.
- **Port 3000 is not public.** The Lightsail firewall only opens 22/80/443, and a
  single UFW rule allows `172.18.0.0/16 → :3000` so only the Caddy container can
  reach the app.
- Secrets live only in `/home/ubuntu/reneo-backend/.env` (mode `600`, loaded by
  Bun); they are never baked into the unit file or the image.

Redeploying is `git pull && sudo systemctl restart reneo-backend`.

**This deployment is HTTP-only.** There is no domain pointing at the box, so
there is no certificate and tokens travel in cleartext — acceptable for a
throwaway demo, not for anything real. With a domain, Caddy would issue a
certificate automatically and this becomes HTTPS with no code change.

---

## Project structure

```
.
├── index.ts                        # entry point (server bootstrap)
├── src/
│   ├── app.ts                      # Elysia app factory (error handler, CORS, static)
│   ├── config.ts                   # env configuration
│   ├── lib/
│   │   ├── errors.ts               # consistent error envelope + AppError
│   │   ├── jwt.ts                  # JWKS-based ES256 token verification
│   │   ├── supabase.ts             # service-role + user-scoped clients
│   │   └── db.ts                   # direct Postgres pool (worker/migrations)
│   ├── middleware/
│   │   └── auth.ts                 # authResolver (JWT → RLS-bound client + role)
│   └── modules/
│       ├── auth/                   # signup / login / me
│       ├── docs/                   # OpenAPI spec + /docs reference UI
│       ├── stores/                 # store CRUD
│       ├── products/               # product CRUD + search/pagination
│       ├── inventory/              # stock management
│       ├── orders/                 # order placement (RPC) + listing
│       └── events/                 # outbox dispatcher + read endpoints
├── supabase/migrations/            # 0001..0006 rebuild the DB from scratch
├── public/                         # API console (plain HTML + app.js)
├── tests/                          # Part C automated tests
└── docs/
    ├── openapi.yaml                # OpenAPI 3.1 specification
    └── API.md                      # narrative API reference
```

---

## Database schema & design decisions

```
profiles (auth.users 1:1)
   │
stores (owner_id → profiles)
   │
   ├─ products (store_id → stores)
   │     └─ inventory (product_id → products, 1:1)
   │
orders (customer_id → profiles, store_id → stores)
   └─ order_items (order_id → orders, product_id → products)
events  (order_id → orders)  — outbox
```

### Key choices (and why)

- **Money is stored as integer cents** (`price_cents`, `total_cents` —
  `BIGINT minor units`). Floating-point currency arithmetic is a classic
  source of subtle rounding bugs; integers are exact and index/paginate cleanly.
- **`inventory` is separate from `products`** so a zero-stock product can still
  be browsed, and stock updates don't rewrite product rows.
- **`order_items` snapshot the price** (`unit_price_cents`)
  at order time, so later price changes never rewrite history while immutable
  `orders.total_cents` stays correct.
- **`version` column on `inventory`** supports optimistic concurrency and
  doubles as a cursor for auditing stock changes.
- **`events` table** implements the transactional **outbox** pattern (see B3).
- **Indexes** target the letter of Part A4 — see the [search section](#a4-search-and-pagination).

---

## API reference

The contract is specified in **[`docs/openapi.yaml`](docs/openapi.yaml)**
(OpenAPI 3.1, 21 operations, every route documented with its request schema,
response schemas and error codes). With the server running:

| URL | What it is |
| --- | --- |
| `/docs` | browsable reference UI rendered from the spec |
| `/openapi.yaml` | the raw spec — import this URL into Postman or Insomnia |
| `/openapi.json` | the same document as JSON, for client generators |

[`docs/API.md`](docs/API.md) is the narrative companion (worked examples and the
role matrix). Quick map:

```
POST   /auth/signup        POST   /auth/login         GET  /auth/me
POST   /stores             GET    /stores/me          GET  /stores/:id    PATCH /stores/:id
POST   /products           GET    /products           GET  /products/:id  PATCH /products/:id
                           DELETE /products/:id       POST /products/:id/archive
GET    /inventory/:productId     PUT /inventory/:productId
POST   /orders             GET    /orders             GET  /orders/:id
GET    /events             POST   /events/dispatch
GET    /health             GET    /docs               GET  /openapi.yaml|json
```

### Error shape (Part A7)

Every error uses the same envelope:

```json
{ "success": false, "error": { "code": "PRODUCT_NOT_FOUND", "message": "…", "details": "…" } }
```

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | invalid/malformed payload (incl. injected price) |
| 401 | `UNAUTHENTICATED` | missing/invalid/expired token |
| 403 | `FORBIDDEN` | authenticated but not the owner / wrong role, or RLS denial |
| 404 | `NOT_FOUND` | resource does not exist |
| 409 | `CONFLICT` | stock conflict, duplicate resource |
| 409 | `IDEMPOTENCY_CONFLICT` | idempotency key reused with a different payload |
| 500 | `INTERNAL_ERROR` | unexpected failure (details withheld) |

---

## Part A — Core

### A1. Authentication and roles

Supabase Auth issues ES256 JWTs, verified server-side against the project's
JWKS. A `profiles` row is auto-created by a trigger on `auth.users` (no race, no
service-role call needed at signup). Roles are `SELLER` and `CUSTOMER`:

- The **role is set by the server at signup** (from `app_metadata`) and read back
  from the signed token — a client cannot self-promote.
- `ensureRole(...)` gates role-scoped endpoints, and RLS is the second,
  database-level layer.

> Note: the profiles trigger can race GoTrue populating `app_metadata`, so the
> authoritative role for a request is taken from the **signed token** and the
> profile is kept in sync. Documented here intentionally (see D3).

### A2. PostgreSQL schema

Described above, with all FKs, `NOT NULL` + `CHECK` constraints, unique
constraints, and targeted indexes. Migrations are numbered and idempotent where
possible.

### A3. Product API

Seller-only CRUD with validation (TypeBox): `POST /products`,
`GET /products`, `GET /products/:id`, `PATCH /products/:id`,
`DELETE /products/:id` and `POST /products/:id/archive` (soft archive).
Explicit write rejection for a non-owner happens at the database via RLS.

### A4. Search and pagination

`GET /products` supports:

- `q` — full-text search (GIN index over a generated `tsvector`)
- `category`, `min_price`, `max_price`, `available` (in-stock only)
- `include_archived`, `store_id`
- `sort` — `created_desc | created_asc | price_asc | price_desc`
- `page` / `limit` — cursor-style pagination with `total`/`total_pages`

Relevant indexes:

- `products_search_idx` — **GIN** on the generated `search` tsvector
- `products_category_price_idx` — composite `(category, price_cents)`
- `products_price_idx` — btree on `price_cents`
- `products_store_idx` — btree on `store_id`

**EXPLAIN output** for a representative search (price-constrained):

```
Limit  (cost=3.42..3.43 rows=1 width=96) (actual time=0.070..0.071 rows=0 loops=1)
  ->  Sort  (cost=3.42..3.43 rows=1 width=96) (actual time=0.069..0.069 rows=0 loops=1)
        Sort Key: created_at DESC
        ->  Bitmap Heap Scan on products  (cost=1.27..3.41 rows=1 width=96)
              Recheck Cond: ((price_cents >= 1000) AND (price_cents <= 100000))
              Filter: ((NOT is_archived) AND (search @@ '''basket'''::tsquery))
              ->  Bitmap Index Scan on products_price_idx
                    Index Cond: ((price_cents >= 1000) AND (price_cents <= 100000))
Planning Time: 13.093 ms
Execution Time: 0.122 ms
```

The planner narrows candidate rows with the cheap btree price index, applies the
remaining filters, and sorts. When the text search alone is selective, the
planner instead drives from `products_search_idx` (GIN) first. A real
million-row deployment would confirm which plan wins via `EXPLAIN ANALYZE`
against production data — the schema is designed so both indexes are available.

### A5. Orders — the server owns the truth

`POST /orders` accepts **only** `store_id`, `idempotency_key?`, and
`items:[{product_id, quantity}]`. No price field:

1. A **price in the payload is rejected** outright (400) by inspecting the raw
   request body, because Elysia would otherwise silently strip the key.
2. The `place_order(...)` RPC resolves price, seller, availability and stock
   **from the database** and computes the total inside the transaction.

An attacker changing `50000` → `500` gets a `400` reject; even if a price
slipped through, it is never read.

### A6. Row Level Security

RLS is **enabled on every table** with 21 policies in
[`migrations/0002_rls_policies.sql`](supabase/migrations/0002_rls_policies.sql).
The guarantee: a customer is scoped to self; a seller only to their own store.

Because the API runs queries through a client bound to the caller's JWT, Seller
A modifying Seller B's product matches **zero rows** in the database and the API
surfaces a `403`. There is no application-level back-door: `service_role` is
used solely for signups and the outbox worker.

### A7. Error handling

A consistent envelope (above) across validation, auth, authorization, not-found,
conflict and internal errors.

---

## Part B — Challenges

### B1. Concurrent stock (the most important)

**Scenario:** one unit in stock; two customers order it simultaneously.

**What is atomic:** the entire `place_order(...)` function runs in a **single
Postgres transaction**.

**What is locked:** every inventory row referenced by the order is locked with
`SELECT … FOR UPDATE` at the start, in a **stable sort order** (by `id`) to
avoid deadlocks between overlapping multi-item orders.

**What happens to the second request:** it blocks on the row lock while the
first transaction is in flight. Once the winner commits and releases the lock,
the second transaction re-reads the just-committed `quantity = 0`, sees
`quantity < required`, and returns `INSUFFICIENT_STOCK` → HTTP `409`. Exactly
one order succeeds.

**Why this holds:** `SELECT … FOR UPDATE` + a re-check inside the same
transaction means the decision and the decrement cannot interleave — the check
reads the post-lock, post-commit value. I also considered a bare atomic
`UPDATE … SET quantity = quantity - 1 WHERE quantity >= 1`, which is simpler
but harder to reason about across multi-item orders and doesn't naturally expose
the "available" count; I preferred the explicit lock for clarity and because
everything (order + items + event) must be atomic together.

### B2. Idempotency

`POST /orders` accepts an optional `idempotency_key` (8–128 chars).

- A unique partial index enforces one order per `(key)`.
- `place_order` stores a `sha256` of the key + normalized items payload
  (`payload_hash`).
- **Same key + same payload** → returns the existing order (`idempotent: true`,
  HTTP 200), no duplicate.
- **Same key + different payload** → `IDEMPOTENCY_CONFLICT` (HTTP 409).
- Keys are kept **forever** in this MVP (they are small); in production you'd
  add a TTL so old keys expire.

### B3. Events on order creation

Orders emit `ORDER_CREATED` via the **transactional outbox pattern**:

1. `place_order` inserts an `ORDER_CREATED` row into `events` **in the same
   transaction** as the order — the event is never orphaned and never lost if
   the order commits.
2. A dispatcher worker polls `PENDING` events and delivers them (webhook at
   `ORDER_EVENT_WEBHOOK_URL`, else logs as the sink), marking them `SENT`.
3. On failure the event is marked `FAILED` with an incremented `attempts`
   counter and **retried** on the next poll — it is never deleted.

**If notification fails:** the *order is unaffected* (already committed); only
the event retries. The durable `events` table is the record of truth, so no
notification is silently dropped.

The `events` table itself is service-role only — its RLS policies deny every
authenticated role. `GET /events` therefore resolves the caller's *visible
orders* through the RLS-bound client first and returns only events belonging to
those orders, so a customer sees their own and a seller sees their store's.

---

## Part C — Automated tests

```bash
bun test            # 27 tests, ~30s
bun run test:api    # the five mandatory scenarios only
```

`bun test` runs against the real Supabase Postgres, so concurrency is exercised
by actual Postgres row locking. The suite (`tests/`) covers:

| # | Scenario | Expected |
| --- | --- | --- |
| 1 | Seller A creates a product | Success (200) |
| 2 | Seller B attempts to modify A's product | Denied (403, RLS) |
| 3 | Customer orders an available product | Success (200, server price) |
| 4 | Customer orders more than stock | Denied (409) |
| 5 | **Two simultaneous orders for the last item** | **Exactly one succeeds** |
| — | (extra) price injected by client | Rejected (400) |
| — | (extra) same idempotency key + same payload | One order, `idempotent: true` |
| — | (extra) same key + different payload | Conflict (409) |

**Test 5** fires both `POST /orders` requests with `Promise.all` so they truly
race for the single unit of stock.

`tests/ui.test.ts` adds 19 further tests that drive the console against the live
API (role-gated navigation, inventory edits, order placement, a 409 surfacing,
and that one identity's cached rows never leak into another session).

---

## Part D — Written answers

### D1. Scaling from 100 users to 10M

My architecture is designed to evolve rather than be rewritten. The biggest
assumption of this MVP is the **single outbox dispatcher running inside the API
process** and the **single Postgres primary**; both yield at a different point.

```mermaid
flowchart LR
    U[10M users] --> CDN[Edge/CDN]
    CDN --> API[API replicas ... K8s]
    API --> Cache[(Redis cache: catalogue, sessions)]
    API --> PG[(Postgres primary)]
    API --> Q[Queue - e.g. BullMQ / NATS]
    Q --> W1[Order workers]
    Q --> W2[Notification workers]
    Q --> W3[Email/SMS]
    PG --> RO[(Postgres read replicas)]
```

**Database.** Wrap Postgres with **read replicas** for catalogue/search reads;
later **shard by `store_id`** (each store is an island of data) or move to a
distributed store. The catalogue that searches millions of rows actually
migrates best to a dedicated **search engine (Elasticsearch/OpenSearch/Meilisearch)**
that derives data from Postgres.

**Caching.** The catalogue and product pages move to **Redis** (or a CDN), with
invalidating events published when a seller edits a product. Stale-while-
revalidate avoids stampedes.

**Queues & workers.** Order placement itself stays atomic in Postgres (it is a
single-row write per order), but everything *around* it — notifications, emails,
inventory sync, analytics — moves to a **durable queue** consumed by scale-out
workers. That replaces my in-process outbox dispatcher and gives per-queue
retries, DLQs, and flow control.

**Storage.** Product images/attachments move to object storage (S3/R2) with a
signed-URL layer, never the API process. Metadata stays in Postgres.

**Monitoring.** Start with structured logs + `pg_stat_statements`, request
latency percentiles, and error-rate alerting. Add distributed tracing
(OpenTracing/OTel) once there are multiple services.

**What breaks first?** *The connection to Postgres* (the pooler becomes the
bottleneck), closely followed by *the single API process / in-process
dispatcher* (brittle under deploy/scale) and *hot rows* on best-selling
inventory. You'd know from monitoring connection-pool saturation, p95
latency, and queue back-pressure before order volumes really grow.

**What I would NOT do yet:** introduce microservices, Kubernetes, or a custom
sharding framework for day-one. A single well-indexed Postgres plus replicas
and a queue handles several orders of magnitude more than 100 users, and each
abstraction above adds real operational cost.

### D2. What I did not have time to do, and what I'd do with two more days

Not done (and why):

- **Refresh-token/session rotation UI** — tokens are issued by Supabase and
  verified; real client-side refresh plumbing is backend-adjacent.
- **Full admin/analytics endpoints** — seller dashboards (revenue, inventory
  forecast) were out of scope.
- **Idempotency-key TTL / pruning** — implemented correctness; retention is
  unbounded for now.
- **A dedicated queue (planned in D1)** replaced the in-process dispatcher.
- **Pagination cursor encoding + consistency under writes** — `OFFSET/LIMIT` is
  simple and fine here but drifts under concurrent inserts.
- **Spec-first generation** — `docs/openapi.yaml` is hand-maintained rather than
  derived from the TypeBox schemas, so the two can drift. Generating it in CI
  (or asserting it against the route definitions in a test) is the fix.

With two more days I would: (1) move the dispatcher onto a queue-backed worker
with a DLQ, (2) add refresh-token rotation + a proper frontend session layer,
(3) seed a realistic dataset and commit the full `EXPLAIN ANALYZE` at that scale,
and (4) generate the OpenAPI spec from the Elysia schemas so it cannot drift.

### D3. Where I used a library or an AI assistant

- **Bun + Elysia** — Elysia handles routing, validation and lifecycle; the
  framework's derive/plugin semantics took some iteration (Elysia *strips*
  unknown body keys and does not propagate a `derive` plugin's types through
  `.use()`), which I worked around with a raw-body `onRequest` guard.
- **Supabase/Auth + Postgres** — I leaned on Supabase Auth and PostgREST; the
  key learning was that Supabase Auth now issues **ES256** tokens verified via
  the **JWKS** endpoint (not the HS256 secret), which required switching the
  JWT verification path.
- **`postgres` (porsager)** and **`jose`** for the direct pool and JWKS.
- **An AI assistant** was used for scaffolding, writing migrations, and
  troubleshooting Postgres/PostgREST edge cases (e.g. `jsonb_array_elements`
  on a scalar caused by double-encoding a JSON string through an RPC argument —
  fixed by passing a real JSON array). Afterwards I verified each behaviour by
  hand against the live database and the test suite.

An honest note: these tools accelerated mechanically repetitive work; the
concurrency, RLS and server-owned-price logic was reasoned about and validated
line-by-line against the running Postgres.

---

## Security

- Secrets only in git-ignored `.env` (`service_role` key, DB password).
- RLS on every table; clients are scoped to their own JWT.
- Price/cost fields are never trusted from the client.
- Consistent, non-leaky error messages (no stack/DB details on 500s).
- JWT signature verified against the project's JWKS.
- Every endpoint except `/auth/signup`, `/auth/login`, `/health` and the docs
  routes requires a valid token — including the outbox reader, which is scoped
  to the caller's own orders.

---

## Known limitations

- Tokens rely on Supabase Auth's signing; session/RBAC state is minimal by
  design (roles come from the token).
- Stock locking uses `SELECT … FOR UPDATE` — perfect for correctness; for very
  high contention you'd later move to a queue (see D1).
- The API console stores the access token in `localStorage` for demo
  convenience; production would use httpOnly cookies/refresh flow.
- `OFFSET/LIMIT` pagination (acceptable here; see D2).
- `POST /events/dispatch` requires authentication but is not restricted further.
  It only returns a delivered count and does the same work the background worker
  does every five seconds; in production it would be an internal/ops route
  rather than a public one.
- `docs/openapi.yaml` is maintained by hand — see D2.
- The live demo is **HTTP-only** and shares a box with an unrelated app; see
  [Deployment](#deployment). Anyone can sign up on it, so treat everything there
  as public throwaway data.
- The test suite runs at the root, so it would not have caught the `BASE_PATH`
  path-matching bug in the Part A5 guard that a smoke test against the deployed
  URL did. Parameterising the suite over `BASE_PATH` is the fix.

---

## Deliverables checklist

- [x] GitHub repository with real, incremental commit history
- [x] README: architecture, setup, technical choices, known limitations, Part D answers
- [x] SQL migrations that rebuild the database from scratch ([`supabase/migrations/`](supabase/migrations))
- [x] RLS policies in the repository ([`0002_rls_policies.sql`](supabase/migrations/0002_rls_policies.sql))
- [x] API documentation — OpenAPI 3.1 ([`docs/openapi.yaml`](docs/openapi.yaml), served at `/reneo/docs`)
- [x] Automated tests runnable with a documented command (`bun test`)
- [x] `.env.example` and no real secrets in the repo or git history
- [x] Live deployment — http://13.221.158.220/reneo
- [ ] 3–5 min walkthrough video (final step, includes the concurrency test running)
