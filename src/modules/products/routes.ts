import { Elysia, t } from "elysia";
import { Errors } from "../../lib/errors";
import { authResolver, ensureRole } from "../../middleware/auth";

export const productRoutes = new Elysia({ prefix: "/products" })
  .derive(authResolver)

  // -------------------------------------------------------------------------
  // POST /products — create a product (SELLER).
  // -------------------------------------------------------------------------
  .post(
    "/",
    async ({ body, auth }) => {
      ensureRole("SELLER", auth.role);

      let storeId = body.store_id;
      if (!storeId) {
        const { data: store } = await auth.sb
          .from("stores")
          .select("id")
          .eq("owner_id", auth.userId)
          .maybeSingle();
        if (!store) throw Errors.notFound("Create a store before adding products");
        storeId = store.id;
      }

      const { data, error } = await auth.sb
        .from("products")
        .insert({
          store_id: storeId,
          name: body.name,
          description: body.description ?? null,
          category: body.category ?? null,
          price_cents: body.price_cents,
        })
        .select("id, store_id, name, category, price_cents, is_archived, created_at")
        .single();
      if (error) throw Errors.invalidInput(error.message);
      return { success: true, product: data };
    },
    {
      body: t.Object({
        store_id: t.Optional(t.String()),
        name: t.String({ minLength: 1, maxLength: 200 }),
        description: t.Optional(t.String({ maxLength: 2000 })),
        category: t.Optional(t.String({ maxLength: 80 })),
        price_cents: t.Integer({ minimum: 0 }),
      }),
      detail: { summary: "Create a product (seller)" },
    },
  )

  // -------------------------------------------------------------------------
  // GET /products — list catalogue with search, filters, pagination, sort.
  // -------------------------------------------------------------------------
  .get(
    "/",
    async ({ query: q, auth }) => {
      const page = Math.max(1, Number(q?.page ?? 1));
      const limit = Math.min(100, Math.max(1, Number(q?.limit ?? 20)));
      const from = (page - 1) * limit;
      const to = from + limit - 1;

      // Map sort param → column + direction
      const sortCol =
        q?.sort === "price_asc" || q?.sort === "price_desc" ? "price_cents" : "created_at";
      const sortAsc = q?.sort === "price_asc" || q?.sort === "created_asc";

      // Embed the owning store's name and the stock level so a single call gives
      // the client everything it needs to render a catalogue. `available=true`
      // requires an INNER join so PostgREST can filter on the embedded quantity.
      const inventoryEmbed = q?.available === "true" ? "inventory!inner(quantity)" : "inventory(quantity)";
      const select =
        "id, store_id, name, description, category, price_cents, is_archived, created_at, " +
        `store:stores(name), ${inventoryEmbed}`;

      let query = auth.sb
        .from("products")
        .select(select, { count: "exact" })
        .order(sortCol, { ascending: sortAsc });

      if (q?.q) {
        // Use ilike for short/simple queries, textSearch for longer phrases.
        // textSearch with 'simple' config requires exact token matches; ilike is
        // more forgiving for partial/fuzzy matches users expect from a search box.
        const term = q.q.trim();
        query = query.or(`name.ilike.%${term}%,category.ilike.%${term}%,description.ilike.%${term}%`);
      }
      if (q?.category) query = query.eq("category", q.category);
      if (q?.min_price !== undefined) query = query.gte("price_cents", Number(q.min_price));
      if (q?.max_price !== undefined) query = query.lte("price_cents", Number(q.max_price));
      if (q?.available === "true") query = query.gt("inventory.quantity", 0);
      if (q?.include_archived !== "true") query = query.eq("is_archived", false);
      if (q?.store_id) query = query.eq("store_id", q.store_id);

      const { data, error, count } = await query.range(from, to);
      if (error) throw Errors.invalidInput(error.message);

      // Flatten the embedded store/inventory rows into scalar fields.
      type Row = Record<string, unknown> & {
        store?: { name?: string } | { name?: string }[] | null;
        inventory?: { quantity?: number } | { quantity?: number }[] | null;
      };
      const first = <T,>(v: T | T[] | null | undefined): T | undefined =>
        Array.isArray(v) ? v[0] : (v ?? undefined);

      const rows = ((data ?? []) as unknown as Row[]).map((r) => {
        const { store, inventory, ...rest } = r;
        return {
          ...rest,
          store_name: first(store)?.name ?? null,
          quantity: first(inventory)?.quantity ?? 0,
        };
      });

      return {
        success: true,
        data: rows,
        meta: {
          page,
          limit,
          total: count ?? 0,
          total_pages: count ? Math.ceil(count / limit) : 0,
        },
      };
    },
    {
      query: t.Object({
        page: t.Optional(t.String()),
        limit: t.Optional(t.String()),
        q: t.Optional(t.String()),
        category: t.Optional(t.String()),
        min_price: t.Optional(t.String()),
        max_price: t.Optional(t.String()),
        available: t.Optional(t.Union([t.Literal("true"), t.Literal("false")])),
        include_archived: t.Optional(t.Union([t.Literal("true"), t.Literal("false")])),
        store_id: t.Optional(t.String()),
        sort: t.Optional(
          t.Union([
            t.Literal("created_desc"),
            t.Literal("created_asc"),
            t.Literal("price_asc"),
            t.Literal("price_desc"),
          ]),
        ),
      }),
      detail: { summary: "Search the catalogue (pagination, filters, sort)" },
    },
  )

  // -------------------------------------------------------------------------
  // GET /products/:id — fetch one product.
  // -------------------------------------------------------------------------
  .get(
    "/:id",
    async ({ params, auth }) => {
      const { data, error } = await auth.sb
        .from("products")
        .select("id, store_id, name, description, category, price_cents, is_archived, created_at")
        .eq("id", params.id)
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.notFound("Product not found");

      const { data: inv } = await auth.sb
        .from("inventory")
        .select("quantity")
        .eq("product_id", params.id)
        .maybeSingle();

      return { success: true, product: { ...data, quantity: inv?.quantity ?? 0 } };
    },
    { params: t.Object({ id: t.String() }) },
  )

  // -------------------------------------------------------------------------
  // PATCH /products/:id — update own product (seller). RLS enforces ownership.
  // -------------------------------------------------------------------------
  .patch(
    "/:id",
    async ({ params, body, auth }) => {
      ensureRole("SELLER", auth.role);
      const update: Record<string, unknown> = {};
      if (body.name !== undefined) update.name = body.name;
      if (body.description !== undefined) update.description = body.description;
      if (body.category !== undefined) update.category = body.category;
      if (body.price_cents !== undefined) update.price_cents = body.price_cents;
      if (body.is_archived !== undefined) update.is_archived = body.is_archived;

      const { data, error } = await auth.sb
        .from("products")
        .update(update)
        .eq("id", params.id)
        .select()
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.forbidden("You can only modify your own products");
      return { success: true, product: data };
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
        description: t.Optional(t.String({ maxLength: 2000 })),
        category: t.Optional(t.String({ maxLength: 80 })),
        price_cents: t.Optional(t.Integer({ minimum: 0 })),
        is_archived: t.Optional(t.Boolean()),
      }),
      detail: { summary: "Update a product (owner)" },
    },
  )

  // -------------------------------------------------------------------------
  // DELETE /products/:id — delete own product (seller). RLS enforces ownership.
  // -------------------------------------------------------------------------
  .delete(
    "/:id",
    async ({ params, auth }) => {
      ensureRole("SELLER", auth.role);
      const { data: existing } = await auth.sb
        .from("products")
        .select("id")
        .eq("id", params.id)
        .maybeSingle();
      if (!existing) throw Errors.notFound("Product not found");

      const { error } = await auth.sb.from("products").delete().eq("id", params.id);
      if (error) throw Errors.invalidInput(error.message);
      return { success: true, deleted: true };
    },
    { params: t.Object({ id: t.String() }) },
  )

  // -------------------------------------------------------------------------
  // POST /products/:id/archive — soft-archive (seller).
  // -------------------------------------------------------------------------
  .post(
    "/:id/archive",
    async ({ params, auth }) => {
      ensureRole("SELLER", auth.role);
      const { data, error } = await auth.sb
        .from("products")
        .update({ is_archived: true })
        .eq("id", params.id)
        .select()
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.forbidden("You can only archive your own products");
      return { success: true, product: data };
    },
    { params: t.Object({ id: t.String() }) },
  );