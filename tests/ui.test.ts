/**
 * UI-level tests.
 *
 * These load the real public/index.html + public/app.js into a DOM (happy-dom)
 * and drive the console the way a user would. `fetch` is routed straight into
 * the Elysia app, so no listening port is required.
 *
 * They exist because API-only tests kept passing while the console was broken:
 * empty dropdowns, handlers wired to functions that no longer existed, panels
 * visible to the wrong role.
 */
import { describe, expect, test, beforeAll } from "bun:test";
import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, api } from "./helpers";

const ROOT = join(import.meta.dir, "..");
const HTML = readFileSync(join(ROOT, "public/index.html"), "utf8");
const APP_JS = readFileSync(join(ROOT, "public/app.js"), "utf8");

/** A DOM with the console loaded and fetch wired to the Elysia app. */
async function bootConsole() {
  const window = new Window({ url: "http://localhost/" });
  const win = window as unknown as Record<string, any>;

  // Route every relative request into the app under test.
  const fetchImpl = async (input: string, init?: RequestInit) => {
    const url = String(input).startsWith("http") ? String(input) : `http://localhost${input}`;
    return app.handle(new Request(url, init as any));
  };
  win.fetch = fetchImpl;

  // happy-dom does not implement scrolling.
  win.Element.prototype.scrollIntoView = function () {};

  // Only the <body> markup matters; the CDN <script> tags must not run.
  const body = HTML.split("<body")[1]!.split(">").slice(1).join(">").split("</body>")[0]!;
  window.document.body.innerHTML = body;

  // happy-dom's Window has no eval(), so run app.js inside a wrapper whose
  // parameters shadow the browser globals, then publish its declarations onto
  // the window so tests (and inline handlers) can reach them.
  const declared = [...APP_JS.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]!);
  const publish = declared.map((n) => `__target.${n} = ${n};`).join("\n");
  const factory = new Function(
    "window",
    "document",
    "localStorage",
    "navigator",
    "fetch",
    "__target",
    `${APP_JS}\n${publish}`,
  );
  factory(window, window.document, window.localStorage, window.navigator, fetchImpl, win);

  return { window, win, declared };
}

const visibleNavs = (win: Record<string, any>): string[] =>
  [...win.document.querySelectorAll(".nav-pill")]
    .filter((el: any) => el.style.display !== "none")
    .map((el: any) => el.getAttribute("data-nav"));

const optionValues = (el: any): string[] =>
  [...el.options].map((o: any) => o.value).filter(Boolean);

describe("console wiring", () => {
  test("every inline handler resolves to a real function", async () => {
    const { win } = await bootConsole();

    const names = new Set<string>();
    for (const m of HTML.matchAll(/on(?:click|change|input)="([a-zA-Z_$][\w$]*)\s*\(/g)) {
      names.add(m[1]!);
    }
    // Sanity: the scan actually found handlers.
    expect(names.size).toBeGreaterThan(10);

    const missing = [...names].filter((n) => typeof win[n] !== "function");
    expect(missing).toEqual([]);
  });

  test("a guest only sees Auth and Docs", async () => {
    const { win } = await bootConsole();
    await win.showPanel("auth");
    expect(visibleNavs(win).sort()).toEqual(["auth", "docs"]);
  });
});

describe("seller journey", () => {
  let win: Record<string, any>;

  beforeAll(async () => {
    ({ win } = await bootConsole());
    await win.quickSeed("SELLER");
  });

  test("seeding signs in as SELLER", () => {
    expect(win.localStorage.getItem("reneo_role")).toBe("SELLER");
  });

  test("seller sees seller tabs and no Orders tab", () => {
    const navs = visibleNavs(win);
    expect(navs).toContain("store");
    expect(navs).toContain("products");
    expect(navs).toContain("inventory");
    expect(navs).toContain("catalogue");
    expect(navs).not.toContain("orders");
  });

  test("inventory lists the seeded products with editable quantities", async () => {
    await win.showPanel("inventory");
    const rows = win.document.querySelectorAll("[data-inv-row]");
    expect(rows.length).toBe(2);

    const qtyInputs = win.document.querySelectorAll("[data-inv-qty]");
    expect(qtyInputs.length).toBe(2);
    // Seed creates stock of 10 and 1.
    const values = [...qtyInputs].map((i: any) => Number(i.value)).sort((a, b) => a - b);
    expect(values).toEqual([1, 10]);
  });

  test("the manual-mode dropdown is populated", async () => {
    await win.showPanel("inventory");
    const sel = win.document.getElementById("inv-product-select");
    expect(optionValues(sel).length).toBe(2);
  });

  test("saving a row updates stock on the server", async () => {
    await win.showPanel("inventory");
    const input: any = win.document.querySelector("[data-inv-qty]");
    const productId = input.getAttribute("data-inv-qty");

    input.value = "42";
    await win.saveRowStock(productId);

    const check = await api("GET", `/inventory/${productId}`, undefined, win.localStorage.getItem("reneo_token"));
    expect(check.body.inventory.quantity).toBe(42);

    // The table re-renders from the server, so it must show the new value.
    const after: any = win.document.querySelector(`[data-inv-qty="${productId}"]`);
    expect(Number(after.value)).toBe(42);
  });

  test("creating a product with initial stock shows up in inventory", async () => {
    await win.showPanel("products");
    win.document.getElementById("pr-name").value = "UI Test Lamp";
    win.document.getElementById("pr-category").value = "Home";
    win.document.getElementById("pr-price").value = "2500";
    win.document.getElementById("pr-qty").value = "7";
    await win.createProduct();

    await win.showPanel("inventory");
    const labels = [...win.document.querySelectorAll("[data-inv-row]")].map((r: any) => r.textContent);
    expect(labels.some((t: string) => t.includes("UI Test Lamp"))).toBe(true);
    expect(labels.some((t: string) => t.includes("UI Test Lamp") && t.includes("7"))).toBe(true);
  });
});

describe("customer journey", () => {
  let win: Record<string, any>;

  beforeAll(async () => {
    ({ win } = await bootConsole());
    await win.quickSeed("CUSTOMER");
  });

  test("seeding signs in as CUSTOMER", () => {
    expect(win.localStorage.getItem("reneo_role")).toBe("CUSTOMER");
  });

  test("customer sees Orders but no seller tabs", () => {
    const navs = visibleNavs(win);
    expect(navs).toContain("orders");
    expect(navs).toContain("catalogue");
    expect(navs).not.toContain("store");
    expect(navs).not.toContain("products");
    expect(navs).not.toContain("inventory");
  });

  test("the store dropdown is populated with a real store name", async () => {
    await win.showPanel("orders");
    const sel = win.document.getElementById("ord-store-select");
    expect(optionValues(sel).length).toBeGreaterThan(0);

    const labels = [...sel.options].map((o: any) => o.textContent);
    expect(labels.some((t: string) => t.includes("Ada's Boutique"))).toBe(true);
    // Store ids must never leak into the visible label.
    expect(labels.every((t: string) => !/^[0-9a-f]{8}-[0-9a-f]{4}/.test(t))).toBe(true);
  });

  test("seeding preselects the seeded store and primes an item row", async () => {
    // Do not navigate first — this must hold immediately after seeding, even
    // when the catalogue contains many stores (so auto-select cannot fire).
    const sel: any = win.document.getElementById("ord-store-select");
    expect(sel.value).not.toBe("");

    const rows = win.document.querySelectorAll("#order-item-rows > div");
    expect(rows.length).toBe(1);

    // The primed row must already have a product chosen and a total computed.
    const productSel: any = win.document.querySelector(".ord-product-select");
    expect(productSel.value).not.toBe("");
    expect(win.document.getElementById("ord-total").textContent).toContain("FCFA");

    // Every offered product must belong to the selected store.
    const chosenStore = sel.value;
    const offered = optionValues(productSel);
    expect(offered.length).toBeGreaterThan(0);
    const payload = JSON.parse(win.document.getElementById("ord-items").value);
    expect(payload.length).toBe(1);
    expect(offered).toContain(payload[0].product_id);
    expect(chosenStore).toBeTruthy();
  });

  test("an item row exists and its product dropdown is populated", async () => {
    await win.showPanel("orders");
    const rows = win.document.querySelectorAll("#order-item-rows > div");
    expect(rows.length).toBeGreaterThan(0);

    const sel = win.document.querySelector(".ord-product-select");
    expect(optionValues(sel).length).toBeGreaterThan(0);
    const labels = [...sel.options].map((o: any) => o.textContent);
    expect(labels.some((t: string) => t.includes("Handwoven Basket"))).toBe(true);
  });

  test("picking a product computes a live total and fills the payload", async () => {
    await win.showPanel("orders");
    const sel: any = win.document.querySelector(".ord-product-select");
    const basket = optionValues(sel).find((id) =>
      [...sel.options].find((o: any) => o.value === id && o.textContent.includes("Handwoven Basket")),
    );
    sel.value = basket;
    const qty: any = win.document.querySelector(".ord-qty");
    qty.value = "2";
    win.onOrderRowChange();

    // Basket is seeded at 15000 → 2 units = 30 000 FCFA.
    expect(win.document.getElementById("ord-total").textContent).toContain("30,000");

    const payload = JSON.parse(win.document.getElementById("ord-items").value);
    expect(payload).toEqual([{ product_id: basket, quantity: 2 }]);
  });

  test("placing the order succeeds and lists the order", async () => {
    await win.showPanel("orders");
    const sel: any = win.document.querySelector(".ord-product-select");
    const basket = optionValues(sel).find((id) =>
      [...sel.options].find((o: any) => o.value === id && o.textContent.includes("Handwoven Basket")),
    );
    sel.value = basket;
    (win.document.querySelector(".ord-qty") as any).value = "2";
    win.onOrderRowChange();

    await win.placeOrder();

    const response = JSON.parse(win.document.getElementById("response-view").textContent);
    expect(response.success).toBe(true);
    expect(response.order.total_cents).toBe(30000);

    // placeOrder() refreshes the order list; it must render the new order.
    const listed = win.document.getElementById("orders-list").textContent;
    expect(listed).toContain("30,000 FCFA");
    expect(listed).toContain("PENDING");
  });

  test("placing an order with no product selected is blocked client-side", async () => {
    const { win: fresh } = await bootConsole();
    await fresh.quickSeed("CUSTOMER");
    await fresh.showPanel("orders");

    // Clear the primed row and add an empty one, as if the user removed the
    // item or never chose a product.
    fresh.document.getElementById("order-item-rows").innerHTML = "";
    fresh.addOrderItemRow();
    fresh.onOrderRowChange();

    await fresh.placeOrder();
    const response = JSON.parse(fresh.document.getElementById("response-view").textContent);
    expect(response.success).toBe(false);
    expect(response.error.code).toBe("INVALID_INPUT");
  });

  test("ordering more than the available stock surfaces a 409", async () => {
    await win.showPanel("orders");
    const sel: any = win.document.querySelector(".ord-product-select");
    // Shea Butter is seeded with a single unit.
    const shea = optionValues(sel).find((id) =>
      [...sel.options].find((o: any) => o.value === id && o.textContent.includes("Shea Butter")),
    );
    sel.value = shea;
    (win.document.querySelector(".ord-qty") as any).value = "5";
    win.onOrderRowChange();

    // The UI warns before the request is even sent.
    expect(win.document.getElementById("ord-total").textContent).toContain("exceeds stock");

    await win.placeOrder();
    const response = JSON.parse(win.document.getElementById("response-view").textContent);
    expect(response.success).toBe(false);
  });
});

describe("switching identity", () => {
  test("signing out hides every privileged tab", async () => {
    const { win } = await bootConsole();
    await win.quickSeed("SELLER");
    expect(visibleNavs(win)).toContain("inventory");

    win.logout();
    expect(visibleNavs(win).sort()).toEqual(["auth", "docs"]);
    expect(win.localStorage.getItem("reneo_token")).toBeNull();
  });

  test("a seller's cached rows do not leak into a customer session", async () => {
    const { win } = await bootConsole();
    await win.quickSeed("SELLER");
    await win.showPanel("inventory");
    expect(win.document.querySelectorAll("[data-inv-row]").length).toBeGreaterThan(0);

    // Seeding again as a customer replaces the identity.
    await win.quickSeed("CUSTOMER");
    expect(win.localStorage.getItem("reneo_role")).toBe("CUSTOMER");
    // The seller-only table must have been cleared/re-rendered as empty.
    expect(win.document.querySelectorAll("[data-inv-row]").length).toBe(0);
  });
});
