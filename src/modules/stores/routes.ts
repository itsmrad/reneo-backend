import { Elysia, t } from "elysia";
import { Errors } from "../../lib/errors";
import { authResolver, ensureRole } from "../../middleware/auth";

export const storeRoutes = new Elysia({ prefix: "/stores" })
  .derive(authResolver)

  // -------------------------------------------------------------------------
  // POST /stores — create a store for the authenticated SELLER.
  // -------------------------------------------------------------------------
  .post(
    "/",
    async ({ body, auth }) => {
      ensureRole("SELLER", auth.role);
      const { data: existing } = await auth.sb
        .from("stores")
        .select("id")
        .eq("owner_id", auth.userId)
        .maybeSingle();
      if (existing) throw Errors.conflict("This seller already owns a store");

      const { data, error } = await auth.sb
        .from("stores")
        .insert({ owner_id: auth.userId, name: body.name, description: body.description })
        .select()
        .single();
      if (error) throw Errors.invalidInput(error.message);
      return { success: true, store: data };
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 120 }),
        description: t.Optional(t.String({ maxLength: 500 })),
      }),
      detail: { summary: "Create your store (seller)" },
    },
  )

  // -------------------------------------------------------------------------
  // GET /stores/me — the seller's own store.
  // -------------------------------------------------------------------------
  .get(
    "/me",
    async ({ auth }) => {
      ensureRole("SELLER", auth.role);
      const { data, error } = await auth.sb
        .from("stores")
        .select("*")
        .eq("owner_id", auth.userId)
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.notFound("No store found for this seller");
      return { success: true, store: data };
    },
    { detail: { summary: "Fetch the seller's own store" } },
  )

  // -------------------------------------------------------------------------
  // GET /stores/:id — any authenticated user can view a store (catalogue).
  // -------------------------------------------------------------------------
  .get(
    "/:id",
    async ({ params, auth }) => {
      const { data, error } = await auth.sb
        .from("stores")
        .select("*")
        .eq("id", params.id)
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.notFound("Store not found");
      return { success: true, store: data };
    },
    { params: t.Object({ id: t.String() }) },
  )

  // -------------------------------------------------------------------------
  // PATCH /stores/:id — update own store.
  // -------------------------------------------------------------------------
  .patch(
    "/:id",
    async ({ params, body, auth }) => {
      ensureRole("SELLER", auth.role);
      const { data, error } = await auth.sb
        .from("stores")
        .update({ name: body.name, description: body.description })
        .eq("id", params.id)
        .select()
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.forbidden("You can only update your own store");
      return { success: true, store: data };
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        name: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
        description: t.Optional(t.String({ maxLength: 500 })),
      }),
      detail: { summary: "Update your store" },
    },
  );