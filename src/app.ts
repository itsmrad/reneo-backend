import { Elysia } from "elysia";
import { cors } from "@elysiajs/cors";
import { staticPlugin } from "@elysiajs/static";
import { config } from "./config";
import { errorBody } from "./lib/errors";
import { authRoutes } from "./modules/auth/routes";
import { docsRoutes } from "./modules/docs/routes";
import { storeRoutes } from "./modules/stores/routes";
import { productRoutes } from "./modules/products/routes";
import { inventoryRoutes } from "./modules/inventory/routes";
import { orderRoutes } from "./modules/orders/routes";
import { eventRoutes } from "./modules/events/routes";

export async function createApp() {
  // Everything the app serves lives under config.basePath. It is "" by default
  // (root), and e.g. "/reneo" when the app shares a reverse proxy with another
  // application on the same host. Mounting the whole tree in one prefixed
  // group means no route has to know about it.
  const site = new Elysia({ prefix: config.basePath })
    .use(await staticPlugin({ assets: "public", prefix: "/" }))

    // Serve the console UI at the mount point (+ health check). The page loads
    // app.js relative to its own mount point, so it needs no templating here.
    .get("/", async () => new Response(await Bun.file("public/index.html").text(), {
      headers: { "content-type": "text/html; charset=utf-8" },
    }))
    .get("/health", () => ({ status: "ok", service: "reneo-backend" }))

    // Routes
    .use(docsRoutes)
    .use(authRoutes)
    .use(storeRoutes)
    .use(productRoutes)
    .use(inventoryRoutes)
    .use(orderRoutes)
    .use(eventRoutes);

  return (
    new Elysia()

      // Global error handling → consistent A7 error shape.
      // Registered FIRST so it wraps errors thrown by all later routes/hooks.
      .onError(({ code, error, set }) => {
        // Elysia validation errors (body/query/params)
        if (code === "VALIDATION") {
          const all = (error as { all?: { message: string }[] }).all;
          const details = all?.map((e) => e.message);
          set.status = 400;
          return {
            success: false,
            error: { code: "INVALID_INPUT", message: "Invalid input", details },
          };
        }
        if (code === "NOT_FOUND") {
          set.status = 404;
          return {
            success: false,
            error: { code: "NOT_FOUND", message: "Route not found" },
          };
        }
        if (code === "PARSE") {
          set.status = 400;
          return {
            success: false,
            error: { code: "INVALID_INPUT", message: "Could not parse request body" },
          };
        }

        const mapped = errorBody(error);
        set.status = mapped.status;
        return mapped.body;
      })

      .use(
        await cors({
          origin: config.corsOrigins,
          credentials: true,
          methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        }),
      )

      .use(site)

      .onRequest(({ request }) => {
        if (process.env.NODE_ENV !== "test") {
          console.info(`${new Date().toISOString()} ${request.method} ${request.url}`);
        }
      })
  );
}