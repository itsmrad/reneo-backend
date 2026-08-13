import { Elysia } from "elysia";
import { config } from "../../config";

/**
 * OpenAPI delivery.
 *
 * `docs/openapi.yaml` is the hand-maintained source of truth — it is committed
 * so a reviewer can read the contract without booting anything. These routes
 * make the same document available to tooling (Postman/Insomnia import,
 * client generators) and render it as a browsable reference.
 *
 * The file is read per request rather than cached so editing the spec in watch
 * mode is picked up without a restart. It is a few dozen KB; not a hot path.
 */
const SPEC_PATH = "docs/openapi.yaml";

// Bun.YAML exists at runtime (Bun >= 1.2) but is not in the shipped typings.
const YAML = (Bun as unknown as { YAML?: { parse(input: string): unknown } }).YAML;

// The spec URL must carry the mount point. An absolute "/openapi.yaml" would
// leave this app when it shares a host with another one — and if that host
// answers 200 there, the reference silently renders the wrong API.
const REFERENCE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Reneo Backend — API reference</title>
  </head>
  <body>
    <script id="api-reference" data-url="${config.basePath}/openapi.yaml"></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </body>
</html>
`;

export const docsRoutes = new Elysia()
  // Raw spec. Import this URL straight into Postman or Insomnia.
  .get(
    "/openapi.yaml",
    async () =>
      new Response(await Bun.file(SPEC_PATH).text(), {
        headers: { "content-type": "application/yaml; charset=utf-8" },
      }),
    { detail: { summary: "OpenAPI 3.1 specification (YAML)" } },
  )

  // Same document as JSON, for generators that will not read YAML.
  .get(
    "/openapi.json",
    async ({ set }) => {
      const text = await Bun.file(SPEC_PATH).text();
      if (!YAML) {
        set.status = 501;
        return {
          success: false,
          error: {
            code: "INTERNAL_ERROR",
            message: "This runtime cannot convert YAML; use /openapi.yaml instead",
          },
        };
      }
      return YAML.parse(text);
    },
    { detail: { summary: "OpenAPI 3.1 specification (JSON)" } },
  )

  // Human-readable reference UI.
  .get(
    "/docs",
    () =>
      new Response(REFERENCE_HTML, {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    { detail: { summary: "Browsable API reference" } },
  );
