import { Elysia, t } from "elysia";
import { Errors } from "../../lib/errors";
import { authResolver, ensureRole } from "../../middleware/auth";

export const inventoryRoutes = new Elysia({ prefix: "/inventory" })
  .derive(authResolver)

  // -------------------------------------------------------------------------
  // GET /inventory/:productId — stock level for a product.
  // -------------------------------------------------------------------------
  .get(
    "/:productId",
    async ({ params, auth }) => {
      const { data, error } = await auth.sb
        .from("inventory")
        .select("product_id, quantity, version, updated_at")
        .eq("product_id", params.productId)
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.notFound("Inventory row not found");
      return { success: true, inventory: data };
    },
    { params: t.Object({ productId: t.String() }) },
  )

  // -------------------------------------------------------------------------
  // PUT /inventory/:productId — set the stock for the product (seller).
  // RLS ensures only the owning seller can write inventory rows.
  // -------------------------------------------------------------------------
  .put(
    "/:productId",
    async ({ params, body, auth }) => {
      ensureRole("SELLER", auth.role);
      const { data, error } = await auth.sb
        .from("inventory")
        .update({ quantity: body.quantity })
        .eq("product_id", params.productId)
        .select()
        .maybeSingle();
      if (error) throw Errors.invalidInput(error.message);
      if (!data) throw Errors.forbidden("You can only manage your own product inventory");
      return { success: true, inventory: data };
    },
    {
      params: t.Object({ productId: t.String() }),
      body: t.Object({ quantity: t.Integer({ minimum: 0 }) }),
    },
  );