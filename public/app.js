// Reneo API Console — frontend controller
// Dependency-free client for the backend API. The access token lives in
// localStorage so a page reload keeps the session.

// The console is served from the app's mount point: "/" in local development,
// or a sub-path such as "/reneo" when the API shares a reverse proxy with
// another application. Deriving the base from the current URL means the same
// bundle works in both cases with no build step and no injected config.
// (Read through `window` rather than a bare global so the DOM tests, which run
// app.js inside a wrapper function, resolve it too.)
const BASE = window.location.pathname.replace(/\/(index\.html)?$/, "");
let TOKEN = localStorage.getItem("reneo_token") || null;
let ROLE = localStorage.getItem("reneo_role") || null;
let USER = JSON.parse(localStorage.getItem("reneo_user") || "null");

// Cached server state that drives the dropdowns / tables.
let cachedProducts = [];   // every product visible to me (incl. store_name, quantity)
let cachedStore = null;    // my own store (sellers only)

const $ = (id) => document.getElementById(id);
const fcfa = (n) => `${Number(n || 0).toLocaleString("en-US")} FCFA`;

const API_DOCS = `AUTH
  POST   /auth/signup      { email, password, displayName?, role: SELLER|CUSTOMER }
  POST   /auth/login       { email, password }
  GET    /auth/me

STORES
  POST   /stores           { name, description? }            (SELLER)
  GET    /stores/me                                          (SELLER)
  GET    /stores/:id
  PATCH  /stores/:id       { name?, description? }           (owner)

PRODUCTS
  POST   /products         { store_id?, name, category?, price_cents, description? } (SELLER)
  GET    /products         ?page&limit&q&category&min_price&max_price&available&sort
                           → each row includes store_name and quantity
  GET    /products/:id
  PATCH  /products/:id     { name?, category?, price_cents?, description?, is_archived? } (owner)
  DELETE /products/:id                                       (owner)
  POST   /products/:id/archive                               (owner)

INVENTORY
  GET    /inventory/:productId
  PUT    /inventory/:productId   { quantity }                (SELLER)

ORDERS
  POST   /orders           { store_id, idempotency_key?, items: [{product_id, quantity}] } (CUSTOMER)
                           A price in the payload is rejected — the server owns price.
  GET    /orders           (customer: own | seller: store)
  GET    /orders/:id

EVENTS
  GET    /events           (outbox list)
  POST   /events/dispatch  (run dispatcher once)

ERROR SHAPE
  { "success": false, "error": { "code", "message", "details?" } }
`;

// ---------------------------------------------------------------------------
// Role-based navigation
// ---------------------------------------------------------------------------
const NAV_ACCESS = {
  auth: ["SELLER", "CUSTOMER", "GUEST"],
  store: ["SELLER"],
  products: ["SELLER"],
  inventory: ["SELLER"],
  catalogue: ["SELLER", "CUSTOMER"],
  orders: ["CUSTOMER"],
  events: ["SELLER", "CUSTOMER"],
  docs: ["SELLER", "CUSTOMER", "GUEST"],
};

const currentRole = () => (TOKEN && ROLE ? ROLE : "GUEST");

function canAccess(name) {
  return (NAV_ACCESS[name] || []).includes(currentRole());
}

function updateNavVisibility() {
  document.querySelectorAll(".nav-pill").forEach((pill) => {
    const nav = pill.getAttribute("data-nav");
    pill.style.display = canAccess(nav) ? "" : "none";
  });
}

/** Default landing panel for the active role. */
function defaultPanel() {
  if (currentRole() === "SELLER") return "products";
  if (currentRole() === "CUSTOMER") return "orders";
  return "auth";
}

async function showPanel(name) {
  if (!canAccess(name)) name = "auth";

  document.querySelectorAll(".panel").forEach((p) => p.classList.add("hidden"));
  $("panel-" + name)?.classList.remove("hidden");

  document.querySelectorAll(".nav-pill").forEach((n) => {
    n.classList.remove("bg-accent", "text-zinc-50");
    n.classList.add("text-zinc-400");
  });
  const pill = document.querySelector(`[data-nav="${name}"]`);
  if (pill) {
    pill.classList.add("bg-accent", "text-zinc-50");
    pill.classList.remove("text-zinc-400");
  }

  if (name === "docs") $("docs-view").textContent = API_DOCS;

  // Panels that read server state must have it loaded BEFORE they are shown,
  // otherwise the user sees empty dropdowns.
  if (TOKEN && ["inventory", "orders", "catalogue", "products"].includes(name)) {
    await refreshProducts();
    if (name === "orders" && $("order-item-rows").children.length === 0) {
      addOrderItemRow();
    }
  }

  updateNavVisibility();
  renderSession();
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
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
  $("response-meta").textContent = String(status);
  $("response-view").textContent = JSON.stringify(data, null, 2);
  $("response-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
function renderSession() {
  const el = $("session-detail");
  if (!el) return;
  const info = document.querySelector("#session-info span");
  if (TOKEN) {
    const badge = ROLE === "SELLER"
      ? "border-sky-800 text-sky-400"
      : "border-emerald-800 text-emerald-400";
    el.innerHTML = `
      <div class="mb-2 flex items-center gap-2 flex-wrap">
        <span class="text-sm font-medium text-zinc-100">${escapeHtml(USER?.email || "(unknown email)")}</span>
        <span class="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${badge}">${escapeHtml(ROLE || "")}</span>
      </div>
      <div class="text-xs text-muted-foreground mb-2">${
        ROLE === "SELLER"
          ? "You can manage a store, products and stock."
          : "You can browse the catalogue and place orders."
      }</div>
      <details>
        <summary class="text-xs text-muted-foreground cursor-pointer hover:text-zinc-300">Access token</summary>
        <div class="font-mono text-[11px] text-muted-foreground break-all mt-1">${escapeHtml(TOKEN)}</div>
      </details>
      <button class="mt-3 h-8 rounded-md border border-red-900 text-red-400 text-xs font-medium px-3 hover:bg-red-950 transition-colors" onclick="logout()">Sign out</button>
    `;
    if (info) info.textContent = `${USER?.email || "Signed in"} · ${ROLE || ""}`;
  } else {
    el.innerHTML = "No session yet — sign up or sign in.";
    if (info) info.textContent = "Not signed in";
  }
}

/** Apply a new session, load its data, then land on the role's default panel. */
async function setSession({ user, access_token }, opts = {}) {
  TOKEN = access_token || null;
  ROLE = user?.role || null;
  USER = user || null;
  if (TOKEN) localStorage.setItem("reneo_token", TOKEN);
  else localStorage.removeItem("reneo_token");
  localStorage.setItem("reneo_role", ROLE || "");
  localStorage.setItem("reneo_user", JSON.stringify(USER || null));

  // A fresh identity must not inherit the previous user's cached rows.
  cachedStore = null;
  cachedProducts = [];
  $("order-item-rows").innerHTML = "";

  updateNavVisibility();
  renderSession();

  if (TOKEN) {
    await fetchMyStore();
    await refreshProducts();
  }
  if (opts.navigate !== false) await showPanel(defaultPanel());
}

function logout() {
  TOKEN = null; ROLE = null; USER = null;
  cachedProducts = [];
  cachedStore = null;
  localStorage.clear();
  $("order-item-rows").innerHTML = "";
  $("inventory-rows").innerHTML = "";
  $("my-products").innerHTML = "";
  $("product-cards").innerHTML = "";
  updateNavVisibility();
  renderSession();
  showPanel("auth");
  renderResponse(200, { success: true, message: "Signed out locally (token discarded)" });
}

// ---------------------------------------------------------------------------
// Server state loaders
// ---------------------------------------------------------------------------
async function fetchMyStore() {
  if (!TOKEN || ROLE !== "SELLER") return;
  const { data } = await call("GET", "/stores/me");
  if (data && data.success !== false && data.store) {
    cachedStore = data.store;
    const storeIdInput = $("pr-store-id");
    if (storeIdInput) storeIdInput.value = cachedStore.id;
    const hint = $("pr-store-hint");
    if (hint) hint.textContent = `Store: ${cachedStore.name}`;
  } else {
    const hint = $("pr-store-hint");
    if (hint) hint.textContent = "No store yet — create one first.";
  }
}

async function refreshProducts() {
  if (!TOKEN) return;
  const { data } = await call("GET", "/products?limit=100&sort=created_desc");
  if (data && Array.isArray(data.data)) {
    cachedProducts = data.data;
  } else {
    console.warn("Could not load products:", data);
    return;
  }
  renderInventoryRows();
  renderMyProducts();
  populateStoreSelect();
  populateExistingItemRows();
  renderProductCards();
  updateOrderTotal();
}

/** Products belonging to my own store (sellers). */
function myProducts() {
  if (!cachedStore) return [];
  return cachedProducts.filter((p) => p.store_id === cachedStore.id);
}

/** Unique stores discovered from the catalogue, with real names. */
function knownStores() {
  const map = new Map();
  if (cachedStore) map.set(cachedStore.id, cachedStore.name);
  cachedProducts.forEach((p) => {
    if (p.store_id && !map.has(p.store_id)) {
      map.set(p.store_id, p.store_name || `Store ${p.store_id.slice(0, 8)}…`);
    }
  });
  return [...map.entries()].map(([id, name]) => ({ id, name }));
}

const productById = (id) => cachedProducts.find((p) => p.id === id);

// ---------------------------------------------------------------------------
// SELLER — products list
// ---------------------------------------------------------------------------
function renderMyProducts() {
  const box = $("my-products");
  if (!box) return;
  const mine = myProducts();
  if (mine.length === 0) {
    box.innerHTML = `<p class="text-xs text-muted-foreground">${
      cachedStore ? "No products yet — create one above." : "Create a store first (Store tab)."
    }</p>`;
    return;
  }
  box.innerHTML = mine.map((p) => `
    <div class="flex items-center justify-between rounded-md border border-border bg-accent px-3 py-2 gap-3">
      <div class="min-w-0 flex-1">
        <div class="text-sm font-medium text-zinc-100 truncate">${escapeHtml(p.name)}</div>
        <div class="text-xs text-muted-foreground">${escapeHtml(p.category || "no category")} · ${fcfa(p.price_cents)} · stock ${p.quantity}</div>
      </div>
      <div class="flex gap-1 shrink-0">
        <button class="h-7 rounded-md border border-border text-[11px] font-medium px-2 text-zinc-300 hover:bg-zinc-800 transition-colors" onclick="copyToClipboard('${p.id}')">Copy ID</button>
        <button class="h-7 rounded-md border border-border text-[11px] font-medium px-2 text-zinc-300 hover:bg-zinc-800 transition-colors" onclick="showPanel('inventory')">Stock</button>
      </div>
    </div>
  `).join("");
}

// ---------------------------------------------------------------------------
// SELLER — inventory table (edit qty inline, save per row)
// ---------------------------------------------------------------------------
function renderInventoryRows() {
  const box = $("inventory-rows");
  if (!box) return;
  const mine = myProducts();
  if (mine.length === 0) {
    box.innerHTML = `<p class="text-xs text-muted-foreground">${
      cachedStore ? "No products yet — add one in the Products tab." : "Create a store first (Store tab)."
    }</p>`;
    return;
  }
  box.innerHTML = mine.map((p) => `
    <div class="flex items-center gap-3 rounded-md border border-border bg-accent px-3 py-2" data-inv-row="${p.id}">
      <div class="min-w-0 flex-1">
        <div class="text-sm font-medium text-zinc-100 truncate">${escapeHtml(p.name)}</div>
        <div class="text-xs text-muted-foreground">${fcfa(p.price_cents)} · current stock ${p.quantity}</div>
      </div>
      <input type="number" min="0" value="${p.quantity}" data-inv-qty="${p.id}"
        class="h-8 w-24 rounded-md border border-border bg-transparent px-2 text-sm text-zinc-100 focus:outline-none focus:ring-1 focus:ring-ring" />
      <button class="h-8 rounded-md bg-white text-black text-xs font-medium px-3 hover:bg-zinc-200 transition-colors"
        onclick="saveRowStock('${p.id}')">Save</button>
    </div>
  `).join("");

  // Keep the manual-mode dropdown in sync too.
  const sel = $("inv-product-select");
  if (sel) {
    const current = sel.value;
    sel.innerHTML = '<option value="">-- Select a product --</option>' +
      mine.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} — ${fcfa(p.price_cents)}</option>`).join("");
    if (current) sel.value = current;
  }
}

async function saveRowStock(productId) {
  const input = document.querySelector(`[data-inv-qty="${productId}"]`);
  const quantity = Number(input?.value);
  if (!Number.isInteger(quantity) || quantity < 0) {
    return renderResponse(400, {
      success: false,
      error: { code: "INVALID_INPUT", message: "Quantity must be a whole number ≥ 0." },
    });
  }
  const { status, data } = await call("PUT", `/inventory/${productId}`, { quantity });
  renderResponse(status, data);
  if (data?.success) await refreshProducts();
}

// ---------------------------------------------------------------------------
// SELLER — inventory manual mode
// ---------------------------------------------------------------------------
function onInvProductSelect() {
  const sel = $("inv-product-select");
  if (sel?.value) {
    $("inv-product").value = sel.value;
    const p = productById(sel.value);
    if (p) $("inv-qty").value = p.quantity;
  }
}

async function setStock() {
  const productId = $("inv-product").value.trim();
  if (!productId) {
    return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "Pick a product or paste a product_id." } });
  }
  const { status, data } = await call("PUT", `/inventory/${productId}`, { quantity: Number($("inv-qty").value) });
  renderResponse(status, data);
  $("inventory-view").textContent = JSON.stringify(data, null, 2);
  if (data?.success) await refreshProducts();
}

async function getStock() {
  const productId = $("inv-product").value.trim();
  if (!productId) {
    return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "Pick a product or paste a product_id." } });
  }
  const { status, data } = await call("GET", `/inventory/${productId}`);
  renderResponse(status, data);
  $("inventory-view").textContent = JSON.stringify(data, null, 2);
}

// ---------------------------------------------------------------------------
// CATALOGUE
// ---------------------------------------------------------------------------
function renderProductCards(list, meta) {
  const container = $("product-cards");
  if (!container) return;
  const rows = list || cachedProducts;
  const metaBox = $("catalogue-meta");
  if (metaBox) {
    metaBox.textContent = meta
      ? `${meta.total} match(es) · page ${meta.page} of ${meta.total_pages || 1}`
      : `${rows.length} product(s) loaded`;
  }
  if (rows.length === 0) {
    container.innerHTML = '<p class="text-xs text-muted-foreground">No products matched.</p>';
    return;
  }
  container.innerHTML = rows.map((p) => `
    <div class="flex items-center justify-between rounded-md border border-border bg-accent px-3 py-2 gap-3">
      <div class="min-w-0 flex-1">
        <div class="text-sm font-medium text-zinc-100 truncate">${escapeHtml(p.name)}</div>
        <div class="text-xs text-muted-foreground truncate">${escapeHtml(p.store_name || "unknown store")} · ${escapeHtml(p.category || "no category")} · ${fcfa(p.price_cents)}</div>
        <div class="text-xs ${p.quantity > 0 ? "text-emerald-500" : "text-red-400"}">${p.quantity > 0 ? `In stock: ${p.quantity}` : "Out of stock"}</div>
      </div>
      <div class="flex gap-1 shrink-0">
        <button class="h-7 rounded-md border border-border text-[11px] font-medium px-2 text-zinc-300 hover:bg-zinc-800 transition-colors" onclick="copyToClipboard('${p.id}')">Copy ID</button>
        ${currentRole() === "CUSTOMER"
          ? `<button class="h-7 rounded-md bg-white text-black text-[11px] font-medium px-2 hover:bg-zinc-200 transition-colors" onclick="orderThis('${p.id}')">Order</button>`
          : `<button class="h-7 rounded-md border border-border text-[11px] font-medium px-2 text-zinc-300 hover:bg-zinc-800 transition-colors" onclick="showPanel('inventory')">Stock</button>`}
      </div>
    </div>
  `).join("");
}

function resetSearch() {
  ["sr-q", "sr-category", "sr-min", "sr-max"].forEach((id) => { $(id).value = ""; });
  $("sr-available").value = "";
  $("sr-sort").value = "created_desc";
  searchProducts();
}

async function searchProducts() {
  const qs = new URLSearchParams();
  const q = $("sr-q").value.trim();
  const cat = $("sr-category").value.trim();
  const min = $("sr-min").value;
  const max = $("sr-max").value;
  if (q) qs.set("q", q);
  if (cat) qs.set("category", cat);
  if (min) qs.set("min_price", min);
  if (max) qs.set("max_price", max);
  if ($("sr-available").value) qs.set("available", $("sr-available").value);
  if ($("sr-sort").value) qs.set("sort", $("sr-sort").value);
  qs.set("limit", "50");

  const { status, data } = await call("GET", "/products?" + qs.toString());
  renderResponse(status, data);
  $("product-view").textContent = JSON.stringify(data, null, 2);
  if (data && Array.isArray(data.data)) {
    renderProductCards(data.data, data.meta);
  }
}

// ---------------------------------------------------------------------------
// CUSTOMER — order builder
// ---------------------------------------------------------------------------
function populateStoreSelect() {
  const sel = $("ord-store-select");
  if (!sel) return;
  const stores = knownStores();
  const current = sel.value;
  sel.innerHTML = '<option value="">-- Select store --</option>' +
    stores.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("");

  // Keep the previous choice, otherwise auto-select when there is only one store.
  if (current && stores.some((s) => s.id === current)) {
    sel.value = current;
  } else if (stores.length === 1) {
    sel.value = stores[0].id;
  }
  updateStoreHint();
}

function updateStoreHint() {
  const hint = $("ord-store-hint");
  if (!hint) return;
  const storeId = $("ord-store-select").value;
  if (!storeId) {
    hint.textContent = knownStores().length === 0
      ? "No stores found yet — press Refresh, or seed demo data from the Auth tab."
      : "Pick the store you want to order from.";
    return;
  }
  const n = productsForStore(storeId).length;
  hint.textContent = `${n} product(s) available in this store. An order cannot span two stores.`;
}

function productsForStore(storeId) {
  return cachedProducts.filter((p) => p.store_id === storeId);
}

function onOrdStoreChange() {
  // Switching store invalidates any already-picked items.
  $("order-item-rows").innerHTML = "";
  addOrderItemRow();
  updateStoreHint();
}

function itemOptionsHtml(storeId, selectedId) {
  const list = storeId ? productsForStore(storeId) : cachedProducts;
  if (list.length === 0) return '<option value="">-- no products --</option>';
  return '<option value="">-- Select product --</option>' + list.map((p) =>
    `<option value="${p.id}" ${p.id === selectedId ? "selected" : ""}>${escapeHtml(p.name)} — ${fcfa(p.price_cents)} · stock ${p.quantity}</option>`
  ).join("");
}

function addOrderItemRow(productId, quantity) {
  const storeId = $("ord-store-select").value;
  const row = document.createElement("div");
  row.className = "flex gap-2 items-center";
  row.innerHTML = `
    <select class="ord-product-select flex-1 h-9 rounded-md border border-border bg-background px-3 text-sm text-zinc-100 focus:outline-none focus:ring-1 focus:ring-ring" onchange="onOrderRowChange()">
      ${itemOptionsHtml(storeId, productId || "")}
    </select>
    <input type="number" min="1" value="${quantity || 1}" class="ord-qty h-9 w-20 rounded-md border border-border bg-transparent px-3 text-sm text-zinc-100 focus:outline-none focus:ring-1 focus:ring-ring" placeholder="qty" oninput="onOrderRowChange()" />
    <button title="Remove item" class="h-9 w-9 rounded-md border border-border text-zinc-500 hover:text-red-400 hover:border-red-900 transition-colors flex items-center justify-center" onclick="this.parentElement.remove(); onOrderRowChange()">✕</button>
  `;
  $("order-item-rows").appendChild(row);
  onOrderRowChange();
}

/** Re-fill the option lists of rows that already exist (after a data refresh). */
function populateExistingItemRows() {
  const storeId = $("ord-store-select")?.value || "";
  document.querySelectorAll(".ord-product-select").forEach((sel) => {
    const current = sel.value;
    sel.innerHTML = itemOptionsHtml(storeId, current);
    if (current) sel.value = current;
  });
}

function collectOrderItems() {
  const items = [];
  document.querySelectorAll("#order-item-rows > div").forEach((row) => {
    const id = row.querySelector("select")?.value;
    const qty = Number(row.querySelector(".ord-qty")?.value) || 0;
    if (id && qty > 0) items.push({ product_id: id, quantity: qty });
  });
  return items;
}

function onOrderRowChange() {
  const items = collectOrderItems();
  $("ord-items").value = JSON.stringify(items, null, 2);

  // A picked product implies its store — keep the store select honest.
  if (items.length > 0 && !$("ord-store-select").value) {
    const p = productById(items[0].product_id);
    if (p) {
      $("ord-store-select").value = p.store_id;
      updateStoreHint();
    }
  }
  updateOrderTotal();
}

function updateOrderTotal() {
  const box = $("ord-total");
  if (!box) return;
  const items = collectOrderItems();
  if (items.length === 0) { box.textContent = ""; return; }
  let total = 0;
  let overStock = false;
  items.forEach((i) => {
    const p = productById(i.product_id);
    if (!p) return;
    total += p.price_cents * i.quantity;
    if (i.quantity > p.quantity) overStock = true;
  });
  box.innerHTML = `Estimated total: <span class="font-mono">${fcfa(total)}</span>` +
    (overStock ? ' <span class="text-amber-500">· exceeds stock, expect 409</span>' : "");
}

/** Jump from a catalogue card straight into a prepared order. */
async function orderThis(productId) {
  const p = productById(productId);
  await showPanel("orders");
  if (p) {
    $("ord-store-select").value = p.store_id;
    $("order-item-rows").innerHTML = "";
    addOrderItemRow(p.id, 1);
    updateStoreHint();
  }
}

function fillIdemKey() {
  $("ord-idem").value = `key-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function placeOrder(concurrency = false) {
  const storeId = $("ord-store-select").value;
  if (!storeId) {
    return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "Choose a store first (step 1)." } });
  }

  let items;
  const raw = $("ord-items").value.trim();
  try {
    items = raw ? JSON.parse(raw) : [];
  } catch {
    return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "The JSON payload is malformed. Fix it, or rebuild the items with the pickers." } });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "Add at least one item and pick a product for it (step 2)." } });
  }

  const idempotency_key = $("ord-idem").value.trim() || undefined;
  const make = () => call("POST", "/orders", { store_id: storeId, items, idempotency_key });

  if (!concurrency) {
    const { status, data } = await make();
    renderResponse(status, data);
    if (data?.success) {
      // Refresh silently so the order confirmation stays on screen.
      await refreshProducts();
      await listOrders(true);
    }
    return;
  }

  // Two identical orders in flight at once — the DB must let only one win.
  const [r1, r2] = await Promise.all([make(), make()]);
  renderResponse(200, {
    note: "Two concurrent requests for the same stock",
    request_1: { status: r1.status, ...r1.data },
    request_2: { status: r2.status, ...r2.data },
  });
  await refreshProducts();
}

async function listOrders(silent = false) {
  const { status, data } = await call("GET", "/orders");
  if (!silent) renderResponse(status, data);
  $("orders-view").textContent = JSON.stringify(data, null, 2);
  const box = $("orders-list");
  if (!box) return;
  const orders = data?.orders || [];
  if (orders.length === 0) {
    box.innerHTML = '<p class="text-xs text-muted-foreground">No orders yet.</p>';
    return;
  }
  const storeName = (id) => knownStores().find((s) => s.id === id)?.name || id.slice(0, 8) + "…";
  box.innerHTML = orders.map((o) => `
    <div class="flex items-center justify-between rounded-md border border-border bg-accent px-3 py-2">
      <div class="min-w-0">
        <div class="text-sm font-medium text-zinc-100">${fcfa(o.total_cents)}</div>
        <div class="text-xs text-muted-foreground">${escapeHtml(storeName(o.store_id))} · ${new Date(o.created_at).toLocaleString()}</div>
      </div>
      <span class="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border border-zinc-700 text-zinc-300">${escapeHtml(o.status)}</span>
    </div>
  `).join("");
}

// ---------------------------------------------------------------------------
// Clipboard
// ---------------------------------------------------------------------------
function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// AUTH
// ---------------------------------------------------------------------------
async function signup() {
  const { status, data } = await call("POST", "/auth/signup", {
    email: $("su-email").value.trim(),
    password: $("su-pass").value,
    role: $("su-role").value,
    displayName: $("su-name").value.trim() || undefined,
  });
  renderResponse(status, data);
  if (data?.session) await setSession({ user: data.user, access_token: data.session.access_token });
}

async function login() {
  const { status, data } = await call("POST", "/auth/login", {
    email: $("li-email").value.trim(),
    password: $("li-pass").value,
  });
  renderResponse(status, data);
  if (data?.session) await setSession({ user: data.user, access_token: data.session.access_token });
}

// ---------------------------------------------------------------------------
// SEED — build a demo environment, then sign in as the requested role
// ---------------------------------------------------------------------------
async function quickSeed(asRole = "SELLER") {
  const status = $("seed-status");
  const buttons = [$("seed-seller-btn"), $("seed-customer-btn")];
  buttons.forEach((b) => b && (b.disabled = true));
  if (status) status.textContent = "Seeding…";

  try {
    const ts = Date.now();
    const password = "password123";

    const signUp = async (role, label) => {
      const email = `${label}-${ts}@demo.com`;
      const { data } = await call("POST", "/auth/signup", {
        email, password, role, displayName: label,
      });
      if (!data?.session) throw new Error(`${role} signup failed: ${JSON.stringify(data?.error || data)}`);
      return { email, token: data.session.access_token, user: data.user };
    };

    const seller = await signUp("SELLER", "ada-seller");
    const customer = await signUp("CUSTOMER", "bob-customer");

    // Build the shop while authenticated as the seller.
    await setSession({ user: seller.user, access_token: seller.token }, { navigate: false });

    const storeRes = await call("POST", "/stores", { name: "Ada's Boutique", description: "Seeded demo store" });
    const storeId = storeRes.data?.store?.id;
    if (!storeId) throw new Error(`store creation failed: ${JSON.stringify(storeRes.data)}`);

    const mkProduct = async (name, category, price, qty) => {
      const res = await call("POST", "/products", { store_id: storeId, name, category, price_cents: price });
      const id = res.data?.product?.id;
      if (id) await call("PUT", `/inventory/${id}`, { quantity: qty });
      return id;
    };
    const basket = await mkProduct("Handwoven Basket", "Home", 15000, 10);
    const shea = await mkProduct("Organic Shea Butter", "Beauty", 8000, 1); // 1 unit → concurrency demo

    const chosen = asRole === "CUSTOMER" ? customer : seller;
    await setSession({ user: chosen.user, access_token: chosen.token });

    // A customer should land on Orders ready to submit: preselect the store we
    // just built and prime an item row. Auto-select cannot be relied on here
    // because the catalogue usually contains many stores.
    if (asRole === "CUSTOMER") {
      const sel = $("ord-store-select");
      if (sel) sel.value = storeId;
      $("order-item-rows").innerHTML = "";
      addOrderItemRow(basket, 1);
      updateStoreHint();
    }

    if (status) {
      status.textContent = `Signed in as ${asRole}. Both demo accounts use password "${password}".`;
    }
    renderResponse(200, {
      message: `Demo data ready. Signed in as ${asRole}.`,
      seller: { email: seller.email, password },
      customer: { email: customer.email, password },
      store: { id: storeId, name: "Ada's Boutique" },
      products: { basket_stock_10: basket, shea_butter_stock_1: shea },
      tip: asRole === "CUSTOMER"
        ? "Go to Orders: the store is preselected and the pickers are populated."
        : "Go to Inventory to edit stock, or Products to add more items.",
    });
  } catch (err) {
    if (status) status.textContent = `Seeding failed: ${err.message}`;
    renderResponse(500, { success: false, error: { code: "SEED_FAILED", message: err.message } });
  } finally {
    buttons.forEach((b) => b && (b.disabled = false));
  }
}

// ---------------------------------------------------------------------------
// STORES
// ---------------------------------------------------------------------------
async function createStore() {
  const { status, data } = await call("POST", "/stores", {
    name: $("st-name").value.trim(),
    description: $("st-desc").value.trim() || undefined,
  });
  renderResponse(status, data);
  if (data?.store) {
    cachedStore = data.store;
    $("pr-store-id").value = cachedStore.id;
    $("pr-store-hint").textContent = `Store: ${cachedStore.name}`;
    renderStoreSummary(cachedStore);
    await refreshProducts();
  }
}

function renderStoreSummary(store) {
  const box = $("store-summary");
  if (!box) return;
  if (!store) { box.textContent = "No store yet — create one above."; return; }
  box.innerHTML = `
    <div class="text-sm font-medium text-zinc-100">${escapeHtml(store.name)}</div>
    <div class="text-xs text-muted-foreground">${escapeHtml(store.description || "No description")}</div>
    <div class="text-[11px] font-mono text-zinc-600 mt-1">${store.id}</div>
  `;
}

async function getMyStore() {
  const { status, data } = await call("GET", "/stores/me");
  renderResponse(status, data);
  $("store-view").textContent = JSON.stringify(data, null, 2);
  if (data?.store) {
    cachedStore = data.store;
    renderStoreSummary(cachedStore);
    await refreshProducts();
  } else {
    renderStoreSummary(null);
  }
}

// ---------------------------------------------------------------------------
// PRODUCTS (seller)
// ---------------------------------------------------------------------------
async function createProduct() {
  const price = Number($("pr-price").value);
  if (!$("pr-name").value.trim()) {
    return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "Product name is required." } });
  }
  if (!Number.isInteger(price) || price < 0) {
    return renderResponse(400, { success: false, error: { code: "INVALID_INPUT", message: "Price must be a whole number ≥ 0." } });
  }

  const { status, data } = await call("POST", "/products", {
    store_id: $("pr-store-id").value.trim() || undefined,
    name: $("pr-name").value.trim(),
    category: $("pr-category").value.trim() || undefined,
    price_cents: price,
    description: $("pr-desc").value.trim() || undefined,
  });

  // Optional convenience: seed the stock straight away.
  const qtyRaw = $("pr-qty").value;
  if (data?.product?.id && qtyRaw !== "") {
    const quantity = Number(qtyRaw);
    if (Number.isInteger(quantity) && quantity >= 0) {
      await call("PUT", `/inventory/${data.product.id}`, { quantity });
    }
  }

  renderResponse(status, data);
  if (data?.product) {
    ["pr-name", "pr-category", "pr-price", "pr-desc", "pr-qty"].forEach((id) => { $(id).value = ""; });
    await refreshProducts();
  }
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

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
document.addEventListener("DOMContentLoaded", async () => {
  updateNavVisibility();
  renderSession();
  if (TOKEN) {
    await fetchMyStore();
    await refreshProducts();
    renderStoreSummary(cachedStore);
    await showPanel(defaultPanel());
  } else {
    await showPanel("auth");
  }
});
