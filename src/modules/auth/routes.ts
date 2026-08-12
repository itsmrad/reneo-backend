import { Elysia, t } from "elysia";
import { serviceRoleClient } from "../../lib/supabase";
import { Errors } from "../../lib/errors";
import { authResolver } from "../../middleware/auth";

/**
 * Authentication routes (Part A1).
 *
 * Supabase Auth signs the JWTs; the `profiles` table is populated by the
 * `handle_new_user` trigger. The trigger reads `role` from app_metadata, so
 * the role is decided by the SERVER at signup time, never by the client.
 */
export const authRoutes = new Elysia({ prefix: "/auth" })

  // -------------------------------------------------------------------------
  // POST /auth/signup
  // -------------------------------------------------------------------------
  .post(
    "/signup",
    async ({ body }) => {
      const { email, password, displayName, role } = body;

      const admin = serviceRoleClient();

      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: displayName ?? null },
        app_metadata: { role },
      });
      if (createError) {
        if (createError.code === "user_already_exists" || createError.message.includes("already")) {
          throw Errors.conflict("An account with this email already exists");
        }
        throw Errors.invalidInput(createError.message);
      }
      const user = created?.user;

      // Sign the user in right away so tests / frontend get an access token.
      const { data: sessionData, error: signInError } = await admin.auth.signInWithPassword({
        email,
        password,
      });
      if (signInError) throw Errors.invalidInput(signInError.message);

      return {
        success: true,
        user: {
          id: user.id,
          email: user.email,
          role,
        },
        session: {
          access_token: sessionData.session?.access_token,
          refresh_token: sessionData.session?.refresh_token,
        },
      };
    },
    {
      body: t.Object({
        email: t.String({
          pattern: "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$",
        }),
        password: t.String({ minLength: 8 }),
        displayName: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
        role: t.Union([t.Literal("SELLER"), t.Literal("CUSTOMER")]),
      }),
      detail: { summary: "Create a seller/customer account" },
    },
  )

  // -------------------------------------------------------------------------
  // POST /auth/login
  // -------------------------------------------------------------------------
  .post(
    "/login",
    async ({ body }) => {
      const { data, error } = await serviceRoleClient().auth.signInWithPassword({
        email: body.email,
        password: body.password,
      });
      if (error) throw Errors.unauthenticated("Invalid credentials");

      const { data: profile } = await serviceRoleClient()
        .from("profiles")
        .select("id, role, display_name")
        .eq("id", data.user.id)
        .maybeSingle();

      return {
        success: true,
        user: {
          id: data.user.id,
          email: data.user.email,
          role: profile?.role ?? "CUSTOMER",
          display_name: profile?.display_name,
        },
        session: {
          access_token: data.session?.access_token,
          refresh_token: data.session?.refresh_token,
        },
      };
    },
    {
      body: t.Object({
        email: t.String(),
        password: t.String({ minLength: 1 }),
      }),
      detail: { summary: "Sign in and receive an access token" },
    },
  )

  // -------------------------------------------------------------------------
  // GET /auth/me
  // -------------------------------------------------------------------------
  .derive(authResolver)
  .get(
    "/me",
    async ({ auth }) => {
      const { data: profile } = await auth.sb
        .from("profiles")
        .select("id, role, display_name, created_at")
        .eq("id", auth.userId)
        .maybeSingle();
      return { success: true, user: profile ?? { id: auth.userId, role: auth.role } };
    },
    { detail: { summary: "Fetch the authenticated user's profile" } },
  );