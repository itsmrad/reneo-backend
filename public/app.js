// Reneo API Console — frontend controller
// A thin, dependency-free client for the backend API. Uses the same base URL it
// is served from, storing the access token in localStorage for convenience.

const BASE = ""; // same origin as the served page
let TOKEN = localStorage.getItem("reneo_token") || null;
let ROLE = localStorage.getItem("reneo_role") || null;
let USER = JSON.parse(localStorage.getItem("reneo_user") || "null");

const $ = (id) => document.getElementById(id);

const API_DOCS = `
AUTH
  POST   /auth/signup      { email, password, displayName?, role: SELLER|CUSTOMER }
  POST   /auth/login       { email, password }
  GET    /auth/me

STORES
  POST   /stores           { name, description? }            (SELLER)
  GET    /stores/me                                            (SELLER)
  GET    /stores/:id
  PATCH  /stores/:id       { name?, description? }            (owner)

PRODUCTS
  POST   /products         { store_id?, name, category?, price_cents, description? } (SELLER)
  GET    /products         ?page&limit&q&category&min_price&max_price&available&include_archived&store_id&sort
  GET    /products/:id
  PATCH  /products/:id     { name?, category?, price_cents?, description?, is_archived? } (owner)
  DELETE /products/:id                                        (owner)
  POST   /products/:id/archive                                (owner)

INVENTORY
  GET    /inventory/:productId
  PUT    /inventory/:productId   { quantity }                 (SELLER)

ORDERS
  POST   /orders           { store_id, idempotency_key?, items: [{product_id, quantity}] } (CUSTOMER)
                           Rejects any injected price. Server owns the truth.
  GET    /orders           (customer: own | seller: store)
  GET    /orders/:id

EVENTS
  GET    /events           (outbox list)
  POST   /events/dispatch  (run dispatcher once)

ERROR SHAPE
  { "success": false, "error": { "code", "message", "details?" } }
`;

function showPanel(name) {
  document.querySelectorAll(".panel").forEach((p) => p.classList.add("hidden"));
  const panel = $("panel-" + name);
  if (panel) panel.classList.remove("hidden");
  document.querySelectorAll("[data-nav]").forEach((n) => n.classList.remove("active"));
  const pill = document.querySelector(`[data-nav="${name}"]`);
  if (pill) pill.classList.add("active");
  if (name === "docs") $("docs-view").textContent = API_DOCS;
  renderSession();
}

function authHeaders() {
  const h = { "Content-Type": "application/json" };
  if (TOKEN) h.Authorization = `Bearer ${TOKEN}`;
  return h;
}

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: authHeaders(),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

function renderResponse(status, data) {
  $("response-meta").textContent = `HTTP ${status}`;
  $("response-view").textContent = JSON.stringify(data, null, 2);
  const card = $("response-card");
  if (card.classList.contains("hidden")) card.classList.remove("hidden");
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderSession() {
  const el = $("session-detail");
  if (!el) return;
  const info = document.querySelector("#session-info span");
  if (TOKEN) {
    el.innerHTML = `
      <div class="mb-2"><b>${escapeHtml(USER?.email || "")}</b>
        <span class="ml-2 px-2 py-0.5 rounded-full text-xs font-semibold ${
          ROLE === "SELLER" ? "bg-indigo-100 text-indigo-700" : "bg-emerald-100 text-emerald-700"
        }">${escapeHtml(ROLE || "")}</span>
      </div>
      <div class="font-mono text-[11px] text-slate-500 break-all">${escapeHtml(TOKEN)}</div>
      <button class="btn btn-red mt-3" onclick="logout()">Sign out</button>
    `;
    if (info) info.textContent = `Signed in as ${USER?.email || "?"}`;
  } else {
    el.innerHTML = `No session yet — sign up or sign in below.`;
    if (info) info.textContent = "Not signed in";
  }
}

function setSession({ user, access_token }) {
  TOKEN = access_token || null;
  ROLE = user?.role || null;
  USER = user || null;
  if (TOKEN) localStorage.setItem("reneo_token", TOKEN);
  else localStorage.removeItem("reneo_token");
  localStorage.setItem("reneo_role", ROLE || "");
  localStorage.setItem("reneo_user", JSON.stringify(USER || null));
  renderSession();
}

function logout() {
  TOKEN = null; ROLE = null; USER = null;
  localStorage.clear();
  renderSession();
  renderResponse(200, { success: true, message: "Signed out locally (token discarded)" });
}

// ---------------------------------------------------------------------------
// AUTH
// ---------------------------------------------------------------------------
async function signup() {
  const { status, data } = await call("POST", "/auth/signup", {
    email: $("su-email").value,
    password: $("su-pass").value,
    role: $("su-role").value,
    displayName: $("su-name").value || undefined,
  });
  renderResponse(status, data);
  if (data?.session) setSession({ user: data.user, access_token: data.session.access_token });
}

async function login() {
  const { status, data } = await call("POST", "/auth/login", {
    email: $("li-email").value,
    password: $("li-pass").value,
  });
  renderResponse(status, data);
  if (data?.session) setSession({ user: data.user, access_token: data.session.access_token });
}

// ---------------------------------------------------------------------------
// SEED — one-click demo environment
// ---------------------------------------------------------------------------
async function quickSeed() {
  const ts = Date.now();
  const seedAccount = async (role, name) => {
    const email = `${name.toLowerCase().replace(/[^a-z0-9]/g, "")}-${ts}@demo.com`;
    const { status, data } = await call("POST", "/auth/signup", {
      email, password: "password123", role, displayName: name,
    });
    if (!data?.session) throw new Error(`${role} signup failed: ${status} ${JSON.stringify(data)}`);
    return { email, token: data.session.access_token, name };
  };

  const seller = await seedAccount("SELLER", "Ada Seller");
  const customer = await seedAccount("CUSTOMER", "Bob Customer");
  window.__customerToken = customer.token;

  // Act as seller: create store + products + inventory.
  setSession({ user: { email: seller.email, role: "SELLER" }, access_token: seller.token });

  const storeRes = await call("POST", "/stores", { name: "Ada's Boutique", description: "Demo store" });
  const storeId = storeRes.data?.store?.id;
  const build = await call("POST", "/products", { store_id: storeId, name: "Handwoven Basket", category: "Home", price_cents: 15000, description: "A beautiful basket" });
  const productA = build.data?.product?.id;
  const build2 = await call("POST", "/products", { store_id: storeId, name: "Organic Shea Butter", category: "Beauty", price_cents: 8000 });
  const productB = build2.data?.product?.id;
  if (storeId) await call("PUT", `/inventory/${productA}`, { quantity: 10 });
  if (storeId) await call("PUT", `/inventory/${productB}`, { quantity: 1 }); // 1: for concurrency demo

  renderResponse(200, {
    message: "Demo created. You're signed in as Ada (SELLER).",
    store_id: storeId,
    product_a: productA,
    product_b_last_one: productB,
    customer: `Bob Customer ${customer.email} / password123`,
  });
  showPanel("store");
  window.__demoStoreId = storeId;
  window.__demoProductId = productB;
}

// ---------------------------------------------------------------------------
// STORES
// ---------------------------------------------------------------------------
async function createStore() {
  const { status, data } = await call("POST", "/stores", {
    name: $("st-name").value,
    description: $("st-desc").value || undefined,
  });
  renderResponse(status, data);
}

async function getMyStore() {
  const { status, data } = await call("GET", "/stores/me");
  renderResponse(status, data);
  $("store-view").textContent = JSON.stringify(data, null, 2);
}

// ---------------------------------------------------------------------------
// PRODUCTS
// ---------------------------------------------------------------------------
async function createProduct() {
  const { status, data } = await call("POST", "/products", {
    store_id: $("pr-store-id").value || undefined,
    name: $("pr-name").value,
    category: $("pr-category").value || undefined,
    price_cents: Number($("pr-price").value),
    description: $("pr-desc").value || undefined,
  });
  renderResponse(status, data);
}

async function searchProducts() {
  const q = new URLSearchParams();
  const qv = $("sr-q")?.value, cat = $("sr-category")?.value;
  const min = $("sr-min")?.value, max = $("sr-max")?.value;
  if (qv) q.set("q", qv);
  if (cat) q.set("category", cat);
  if (min) q.set("min_price", min);
  if (max) q.set("max_price", max);
  if ($("sr-available").value) q.set("available", $("sr-available").value);
  if ($("sr-sort").value) q.set("sort", $("sr-sort").value);
  q.set("limit", "20");
  const { status, data } = await call("GET", "/products?" + q.toString());
  renderResponse(status, data);
  $("product-view").textContent = JSON.stringify(data, null, 2);
}

// ---------------------------------------------------------------------------
// INVENTORY
// ---------------------------------------------------------------------------
async function setStock() {
  const { status, data } = await call("PUT", `/inventory/${$("inv-product").value}`, {
    quantity: Number($("inv-qty").value),
  });
  renderResponse(status, data);
  $("inventory-view").textContent = JSON.stringify(data, null, 2);
}

async function getStock() {
  const { status, data } = await call("GET", `/inventory/${$("inv-product").value}`);
  renderResponse(status, data);
  $("inventory-view").textContent = JSON.stringify(data, null, 2);
}

// ---------------------------------------------------------------------------
// ORDERS
// ---------------------------------------------------------------------------
async function placeOrder(concurrency = false) {
  const storeId = $("ord-store").value || window.__demoStoreId;
  let items;
  try { items = JSON.parse($("ord-items").value); }
  catch { return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "items must be valid JSON" } }); }

  const idempotency_key = $("ord-idem").value || undefined;
  const make = () => call("POST", "/orders", { store_id: storeId, items, idempotency_key });

  if (!concurrency) {
    const { status, data } = await make();
    return renderResponse(status, data);
  }

  // Concurrency demo: swap to the customer token and fire two simultaneous orders.
  const prev = TOKEN;
  if (window.__customerToken) TOKEN = window.__customerToken;
  const [r1, r2] = await Promise.all([make(), make()]);
  TOKEN = prev;
  renderResponse(r1.status, { request_1: { status: r1.status, ...r1.data }, request_2: { status: r2.status, ...r2.data } });
}

async function listOrders() {
  const { status, data } = await call("GET", "/orders");
  renderResponse(status, data);
  $("orders-view").textContent = JSON.stringify(data, null, 2);
}

// ---------------------------------------------------------------------------
// EVENTS
// ---------------------------------------------------------------------------
async function listEvents() {
  const { status, data } = await call("GET", "/events");
  renderResponse(status, data);
  $("events-view").textContent = JSON.stringify(data, null, 2);
}

async function dispatchEvents() {
  const { status, data } = await call("POST", "/events/dispatch");
  renderResponse(status, data);
}

// Initialise on load
document.addEventListener("DOMContentLoaded", () => {
  showPanel("auth");
});
