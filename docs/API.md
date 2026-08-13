# Reneo Backend — API Reference

Base URL: `http://localhost:3000`

> The machine-readable contract is [`openapi.yaml`](openapi.yaml) (OpenAPI 3.1),
> served at `/openapi.yaml` and rendered at `/docs`. This file is the narrative
> companion: worked examples, semantics and the role matrix.

All endpoints except `POST /auth/*` require an `Authorization: Bearer <token>`
header with a Supabase-issued JWT.

Response envelope (success):

```json
{ "success": true, "data": { ... } }
```

Error envelope (all status codes ≥ 400):

```json
{ "success": false, "error": { "code": "…", "message": "…", "details": "…" } }
```

> Amounts are expressed as **integer minor units** (FCFA: no decimals, so the
> value *is* FCFA). Fields named `*_cents` are the monetary minor-unit figures.

---

## Auth

### `POST /auth/signup`

Create a seller or customer account. The server decides the role; a JWT session
is returned immediately.

```json
{
  "email": "seller@example.com",
  "password": "secret-1234",        // min 8
  "displayName": "Ada",             // optional
  "role": "SELLER"                  // "SELLER" | "CUSTOMER"
}
```

Response `200`:

```json
{ "success": true, "user": { "id": "…", "email": "…", "role": "SELLER" },
  "session": { "access_token": "…", "refresh_token": "…" } }
```

Error `409` if the email already exists; `400` on invalid input.

### `POST /auth/login`

```json
{ "email": "seller@example.com", "password": "secret-1234" }
```

Response `200` same shape as signup. `401` on invalid credentials.

### `GET /auth/me`

Returns the authenticated user's profile.

```json
{ "success": true, "user": { "id": "…", "role": "SELLER", "display_name": "Ada", "created_at": "…" } }
```

---

## Stores

### `POST /stores` — SELLER

```json
{ "name": "Ada's Boutique", "description": "Optional" }
```

A seller owns at most one store (unique `owner_id`). `200` returns the store;
`409` if the seller already owns one; `403` for non-sellers.

### `GET /stores/me` — SELLER

Returns the caller's store. `404` if none.

### `GET /stores/:id`

Any authenticated user. Returns a store by id.

### `PATCH /stores/:id` — owner

```json
{ "name": "New name", "description": "New description" }
```

`403` if not the owner.

---

## Products

### `POST /products` — SELLER

```json
{ "store_id": "…",          // optional — defaults to the caller's store
  "name": "Basket",          // 1–200 chars
  "category": "Home",        // optional
  "price_cents": 15000,      // >= 0, integer cents
  "description": "…" }       // optional
```

`200` returns the product. A customer calling this gets `403`. Requires a store
to exist (else `404`).

### `GET /products`

Searchable, filterable, paginated catalogue.

Query params:

| Param | Description |
| --- | --- |
| `q` | full-text search on name/category/description |
| `category` | exact match |
| `min_price` / `max_price` | price range (minor units) |
| `available` | `true` → only products with stock `> 0` |
| `include_archived` | `true` → include archived products (sellers) |
| `store_id` | scope to one store |
| `sort` | `created_desc` (default) \| `created_asc` \| `price_asc` \| `price_desc` |
| `page` / `limit` | default `1` / `20` (max `100`) |

Response:

```json
{ "success": true,
  "data": [ { "id": "…", "name": "…", "price_cents": 15000,
              "store_name": "Ada's Boutique", "quantity": 10, … } ],
  "meta": { "page": 1, "limit": 20, "total": 42, "total_pages": 3 } }
```

Each row is flattened for the client: `store_name` comes from the owning store
and `quantity` from the product's inventory row, so a catalogue can be rendered
from this single call. `q` matches case-insensitively on name, category and
description (substring), so partial words work.

### `GET /products/:id`

Single product including current `quantity` (availability).

### `PATCH /products/:id` — owner

Any subset of `{ name, category, price_cents, description, is_archived }`.
`403` for a non-owner (RLS-denied at the database).

### `DELETE /products/:id` — owner

Hard-deletes the product (and its inventory via cascade). `404` if missing;
`403` if not the owner.

### `POST /products/:id/archive` — owner

Soft-archives (`is_archived = true`).

---

## Inventory

### `GET /inventory/:productId`

Returns the stock row (`quantity`, `version`, `updated_at`).

### `PUT /inventory/:productId` — SELLER

```json
{ "quantity": 25 }
```

Sets the stock level. `403` if not the owning seller.

---

## Orders

### `POST /orders` — CUSTOMER

The most security-sensitive endpoint. The payload carries **no price** — the
server/database resolve price, seller, availability and stock.

```json
{ "store_id": "…",
  "idempotency_key": "client-key-1234",   // optional, 8–128 chars
  "items": [ { "product_id": "…", "quantity": 2 } ] }
```

- `200` → order created (`idempotent: false`) or, if the key matches an earlier
  identical order, the existing order (`idempotent: true`).
- `400` → invalid input, or a **price was injected** (immediately rejected).
- `403` → not a CUSTOMER.
- `404` → store/product not found.
- `409` → insufficient stock (`details.available()`), product unavailable, or
  `IDEMPOTENCY_CONFLICT` (key reused with a different payload).

Response:

```json
{ "success": true, "idempotent": false,
  "order": { "id": "…", "status": "PENDING", "total_cents": 30000,
             "created_at": "…",
             "items": [ { "id": "…", "product_id": "…", "quantity": 2,
                          "unit_price_cents": 15000, "line_total_cents": 30000 } ] } }
```

### `GET /orders`

Customers see their own orders; sellers see orders against their store (RLS).

### `GET /orders/:id`

A single order with its items. `404` if not visible to the caller; `403` if RLS
hides it.

---

## Events (outbox — Part B3)

### `GET /events`

Lists recent outbox events:

```json
{ "success": true, "events": [ { "id": "…", "type": "ORDER_CREATED",
   "order_id": "…", "payload": { … }, "status": "SENT", "attempts": 1,
   "created_at": "…", "processed_at": "…" } ] }
```

### `POST /events/dispatch`

Runs the outbox dispatcher once and returns how many events were delivered:

```json
{ "success": true, "delivered": 3 }
```

---

## Health

### `GET /health`

```json
{ "status": "ok", "service": "reneo-backend" }
```

---

## Role matrix

| Endpoint | SELLER | CUSTOMER |
| --- | --- | --- |
| `/auth/*` | ✅ | ✅ |
| `POST /stores` | ✅ | ❌ |
| `GET /stores/me`, `PATCH /stores/:id` | ✅ | ❌ |
| `POST /products`, `PATCH/DELETE/archive /products/:id` | ✅ (own) | ❌ |
| `GET /products*` | ✅ | ✅ |
| `PUT /inventory/:productId` | ✅ (own) | ❌ |
| `POST /orders` | ❌ | ✅ |
| `GET /orders*` | ✅ (store) | ✅ (own) |