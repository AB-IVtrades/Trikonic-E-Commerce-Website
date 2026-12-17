(() => {
  // The Google Sheet is the catalog source of truth. Never render bundled sample data first.
  let products = [];
  const catalogImageVersion = "images-a57dc2b449b479e5";
  let catalogState = "loading";
  const money = n => `GH₵${Number(n).toFixed(2)}`;
  const CART_KEY = "trikonic-cart-v1";
  const supabaseConfig = window.TRikonicSupabaseConfig || {};
  const supabaseClient = window.supabase?.createClient && supabaseConfig.url && supabaseConfig.publishableKey
    ? window.supabase.createClient(supabaseConfig.url, supabaseConfig.publishableKey)
    : null;
  const confirmedAccountKey = "trikonic-confirmed-account";
  let confirmationReturn = new URLSearchParams(location.search).get("confirmation") === "complete";
  let confirmedAccount = null;
  if (confirmationReturn) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(confirmedAccountKey));
      if (typeof saved?.id === "string" && saved.id) confirmedAccount = saved;
    } catch (_) {}
  }

  function matchesConfirmedAccount(session) {
    return !confirmationReturn || Boolean(confirmedAccount && session?.user?.id === confirmedAccount.id);
  }

  function clearConfirmationReturn() {
    if (!confirmationReturn) return;
    confirmationReturn = false;
    confirmedAccount = null;
    try { sessionStorage.removeItem(confirmedAccountKey); } catch (_) {}
    const url = new URL(location.href);
    url.searchParams.delete("confirmation");
    history.replaceState(history.state, "", url);
  }

  let signedInUser = null;
  let passwordRecoveryMode = false;
  let resumeCheckoutAfterAuth = false;
  const paymentReturned = new URLSearchParams(location.search).get("payment") === "return";
  const adminEmail = String(window.TRikonicAdminEmail || "").trim().toLowerCase();
  let manualMaintenance = false;
  let maintenanceLoaded = false;
  let maintenanceStartsAt = 0;
  let maintenanceTimer;
  let maintenanceReadPending = false;
  let maintenanceWriteVersion = 0;
  let cart = new Map();
  try {
    const storedCart = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    if (Array.isArray(storedCart)) cart = new Map(storedCart.filter(row => Array.isArray(row) && row.length === 2 && Number(row[1]) > 0).map(([id, quantity]) => [String(id), Number(quantity)]));
  } catch (_) { cart = new Map(); }
  const excludedCartKey = "trikonic-cart-excluded";
  let excludedCartItems = new Set();
  try {
    excludedCartItems = new Set(JSON.parse(sessionStorage.getItem(excludedCartKey) || "[]"));
  } catch (_) {}
  let category = new URLSearchParams(location.search).get("category") || "All finds";
  let searchTerm = new URLSearchParams(location.search).get("search") || "";
  let maxPriceFilter = Number.POSITIVE_INFINITY;
  const DEFAULT_PRODUCT_SORT = "newest";
  function catalogSortFromParams(params) {
    const sort = params.get("sort");
    return ["price-low", "price-high", "name"].includes(sort) ? sort : DEFAULT_PRODUCT_SORT;
  }
  let productSort = catalogSortFromParams(new URLSearchParams(location.search));
  const PRODUCTS_PER_PAGE = 24;
  let productPage = Math.max(1, Math.floor(Number(new URLSearchParams(location.search).get("page")) || 1));
  let lastProductFilters = "";
  const initialMaxPrice = new URLSearchParams(location.search).get("maxPrice");
  if (initialMaxPrice && Number(initialMaxPrice) > 0) maxPriceFilter = Number(initialMaxPrice);
  const $ = s => document.querySelector(s);
  const grid = $("#product-grid");
  const cartPage = $("#cart-page");
  const homePreorders = $("#home-preorder-grid");
  const collectionControl = $("#collection-filter");
  const isCatalogRefresh = Boolean(homePreorders || collectionControl);
  let collection = new URLSearchParams(location.search).get("collection") || "";
  const collectionLabel = { "in-stock": "In stock", preorder: "Pre-orders", sale: "Flash sale" };
  function parseCartKey(key) {
    try { const parsed = JSON.parse(key); if (Array.isArray(parsed) && (parsed.length === 3 || parsed.length === 4)) return { id: String(parsed[0]), color: String(parsed[1] || ""), size: String(parsed[2] || ""), variant: String(parsed[3] || "") }; } catch (_) {}
    return { id: String(key), color: "", size: "", variant: "" };
  }
  function cartKey(id, color = "", size = "", variant = "") { return color || size || variant ? JSON.stringify([String(id), String(color), String(size), String(variant)]) : String(id); }
  function productForCartKey(key) { const { id } = parseCartKey(key); return products.find(item => item.id === id); }
  function inStockLabel(product) {
    const quantity = product.stockQuantity;
    return Number.isSafeInteger(quantity) && quantity > 0 ? `${quantity} in stock` : "In stock";
  }
  function normalizeVariantOption(value) { return String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase(); }
  function productVariantOptions(product) {
    if (product?.types?.length) return product.types;
    return [...new Set((product?.variantPrices || []).map(option => String(option.label || "").trim()).filter(Boolean))];
  }
  function regularPriceFor(product, selection = {}) {
    const prices = product?.variantPrices || [];
    const color = normalizeVariantOption(selection.color), size = normalizeVariantOption(selection.size);
    const find = (matchColor, matchSize) => prices.find(option => normalizeVariantOption(option.color) === matchColor && normalizeVariantOption(option.size) === matchSize);
    const variant = normalizeVariantOption(selection.variant);
    const match = (color && size && find(color, size)) || (variant && prices.find(option => normalizeVariantOption(option.label) === variant)) || (color && find(color, "")) || (size && find("", size));
    return Number(match?.price) || Number(product?.price) || 0;
  }
  function shippingFeeFor(product) {
    const fee = product?.shippingFee == null ? NaN : Number(product.shippingFee);
    return Number.isFinite(fee) && fee >= 0 ? Math.round(fee * 100) / 100 : null;
  }
  function priceFor(product, selection = {}, includeShipping = false) {
    const regular = regularPriceFor(product, selection);
    const sale = Number(product?.salePrice);
    const onSale = Boolean(product?.flashSale && sale > 0 && sale < regular);
    const current = onSale ? sale : regular;
    if (!includeShipping) return { regular, current, onSale };
    const shippingCents = Math.round((shippingFeeFor(product) || 0) * 100);
    return {
      regular: (Math.round(regular * 100) + shippingCents) / 100,
      current: (Math.round(current * 100) + shippingCents) / 100,
      onSale
    };
  }
  function priceMarkup(product, selection = {}, prefix = "", includeShipping = false) {
    const { regular, current, onSale } = priceFor(product, selection, includeShipping);
    return onSale ? `<span class="sale-prices"><s>${money(regular)}</s><strong>${money(current)}</strong></span>` : `${prefix}<strong>${money(current)}</strong>`;
  }
  function productStartingPrice(product, includeShipping = true) {
    const options = (product?.variantPrices || []).map(option => ({ color: option.color, size: option.size, variant: option.label }));
    const prices = [priceFor(product, {}, includeShipping).current, ...options.map(option => priceFor(product, option, includeShipping).current)].filter(price => price > 0);
    return Math.min(...prices);
  }
  function cartSelectionIsValid(product, selection) {
    const matches = (options, selected) => !options?.length || options.some(option => normalizeVariantOption(option) === normalizeVariantOption(selected));
    const variants = productVariantOptions(product);
    return Boolean(product && matches(product.colors, selection.color) && matches(product.sizes, selection.size) && (!variants.length || variants.some(option => normalizeVariantOption(option) === normalizeVariantOption(selection.variant))));
  }
  function cartItemIsUnavailable(product, selection) {
    return !product || product.availability === "out_of_stock" ||
      (product.types?.length > 0 && !cartSelectionIsValid(product, selection));
  }
  function saveCart() {
    const entries = [...cart].filter(([, quantity]) => quantity > 0);
    try { localStorage.setItem(CART_KEY, JSON.stringify(entries)); } catch (_) {}
    saveCartSelection();
  }
  function saveCartSelection() {
    excludedCartItems = new Set([...excludedCartItems].filter(key => cart.get(key) > 0));
    try { sessionStorage.setItem(excludedCartKey, JSON.stringify([...excludedCartItems])); } catch (_) {}
  }
  function selectedCartKeys() {
    return [...cart.keys()].filter(key => cart.get(key) > 0 && !excludedCartItems.has(key));
  }
  function cartOrderItems(keys) {
    return keys.map(key => {
      const product = productForCartKey(key);
      const selection = parseCartKey(key);
      if (cartItemIsUnavailable(product, selection)) return null;
      const { color, size, variant } = selection;
      const { current, regular, onSale } = priceFor(product, { color, size, variant });
      const quantity = cart.get(key);
      const shippingFee = shippingFeeFor(product);
      return {
        id: product.id, name: product.name, color, size, variant, availability: product.availability,
        fragile: Boolean(product.fragile),
        flashSale: onSale, quantity, unitPrice: current, originalUnitPrice: regular,
        lineTotal: Math.round(current * 100) * quantity / 100,
        shippingTotal: shippingFee == null ? null : Math.round(shippingFee * 100) * quantity / 100
      };
    }).filter(Boolean);
  }
  function orderTotals(items) {
    const subtotal = items.reduce((sum, item) => sum + Math.round(item.lineTotal * 100), 0);
    const shipping = items.reduce((sum, item) => sum + Math.round((item.shippingTotal || 0) * 100), 0);
    return { subtotal: subtotal / 100, shipping: shipping / 100, total: (subtotal + shipping) / 100 };
  }
  function shippingLabel(items, amount) {
    return items.length && items.every(item => item.shippingTotal == null) ? "Included" : money(amount);
  }
  function resolveProductImage(source) {
    const image = String(source || "").trim();
    if (!image) return "";
    if (/^https:\/\/raw\.githubusercontent\.com\/AB-IVtrades\/Trikonic-E-Commerce-Website\/main\/images\//i.test(image)) {
      const url = new URL(image);
      url.searchParams.set("v", catalogImageVersion);
      return url.toString();
    }
    if (/^(https?:\/\/|data:|blob:|\/)/i.test(image)) return image;
    const path = image.replace(/^\.\//, "");
    return path.includes("/") ? path : `images/${path}`;
  }
  let savedReceiptOrder = null;
  function renderCheckoutReceipt(items, target = "#checkout-receipt-items", totalTarget = "#checkout-total") {
    const { subtotal, shipping, total } = orderTotals(items);
    const rows = items.map(item => {
      const options = [item.color && `Colour: ${item.color}`, item.size && `Size: ${item.size}`, item.variant && `Option: ${item.variant}`].filter(Boolean);
      return `<div class="receipt-line"><span>${item.quantity} × ${escapeHtml(item.name)}${options.length ? `<small class="variant-summary">${options.map(escapeHtml).join(" · ")}</small>` : ""}</span><strong>${money(item.lineTotal)}</strong></div>`;
    });
    rows.push(`<div class="receipt-line"><span>Items subtotal</span><strong>${money(subtotal)}</strong></div>`);
    rows.push(`<div class="receipt-line"><span>Shipping</span><strong>${shippingLabel(items, shipping)}</strong></div>`);
    $(target).innerHTML = rows.join("");
    $(totalTarget).textContent = money(total);
  }

  function downloadReceiptPdf(order) {
    const ascii = value => String(value ?? "").normalize("NFKD").replace(/[^\x20-\x7e]/g, "");
    const escapePdf = value => ascii(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const pages = [];
    let operations = [];
    let y = 780;
    const startPage = () => { operations = []; pages.push(operations); y = 780; };
    const write = (text, size = 10, indent = 0) => {
      const clean = ascii(text);
      const maxChars = Math.max(24, Math.floor(88 - indent / 4));
      const words = clean.split(/\s+/);
      const wrapped = [];
      let line = "";
      words.forEach(word => {
        if (line && `${line} ${word}`.length > maxChars) { wrapped.push(line); line = word; }
        else line += `${line ? " " : ""}${word}`;
      });
      if (line) wrapped.push(line);
      wrapped.forEach(part => {
        if (y < 58) startPage();
        operations.push(`BT /F1 ${size} Tf ${50 + indent} ${y} Td (${escapePdf(part)}) Tj ET`);
        y -= Math.max(15, size + 6);
      });
    };
    const rule = () => { if (y < 70) startPage(); operations.push(`0.75 w 50 ${y} m 545 ${y} l S`); y -= 16; };
    startPage();
    write("TRIKONIC IMPORTS", 20);
    write("ORDER REQUEST RECEIPT", 10);
    write(`Order ID: ${order.orderId}`, 10);
    write(`Date: ${new Date(order.createdAt).toLocaleString()}`, 10);
    rule();
    write("CUSTOMER", 10);
    write(`Name: ${order.customer.name}`);
    write(`Contact: ${order.customer.contact}`);
    if (order.customer.location) write(`Delivery area: ${order.customer.location}`);
    rule();
    write("ITEMS", 10);
    order.items.forEach(item => {
      const availability = item.availability === "preorder" ? " (PRE-ORDER)" : item.availability === "out_of_stock" ? " (OUT OF STOCK)" : "";
      const sale = item.flashSale ? " (FLASH SALE)" : "";
      const options = [item.color && `Color: ${item.color}`, item.size && `Size: ${item.size}`, item.variant && `Option: ${item.variant}`].filter(Boolean).join(", ");
      write(`${item.quantity} x ${item.name}${options ? ` (${options})` : ""}${availability}${sale} - GHS ${(Number(item.lineTotal) || 0).toFixed(2)}`, 10, 8);
    });
    rule();
    const { subtotal, shipping } = orderTotals(order.items);
    write(`Items subtotal: GHS ${subtotal.toFixed(2)}`);
    write(order.items.some(item => item.shippingTotal != null) ? `Shipping: GHS ${shipping.toFixed(2)}` : "Shipping: Included");
    write(`Order total: GHS ${Number(order.estimatedTotal).toFixed(2)}`, 12);
    rule();
    write("Order summary. Payment must be confirmed separately by Paystack.", 9);

    const objects = [];
    const setObject = (id, value) => { objects[id] = value; };
    setObject(1, "<< /Type /Catalog /Pages 2 0 R >>");
    const pageIds = pages.map((_, index) => 4 + index * 2);
    setObject(2, `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
    setObject(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    pages.forEach((pageOps, index) => {
      const pageId = pageIds[index];
      const streamId = pageId + 1;
      const stream = pageOps.join("\n");
      setObject(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`);
      setObject(streamId, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    });
    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    for (let id = 1; id < objects.length; id++) {
      offsets[id] = pdf.length;
      pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let id = 1; id < objects.length; id++) pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
    const blob = new Blob([pdf], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Trikonic-Receipt-${ascii(order.orderId).replace(/[^a-zA-Z0-9-]/g, "")}.pdf`;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function catalogProductCount(catalog) {
    return catalog.reduce((total, product) => {
      const types = new Set((product.types || []).map(normalizeVariantOption).filter(Boolean));
      return total + Math.max(1, types.size);
    }, 0);
  }

  function paginatedProducts(items, page, size = PRODUCTS_PER_PAGE) {
    const pages = Math.max(1, Math.ceil(items.length / size));
    const current = Math.min(pages, Math.max(1, Math.floor(Number(page)) || 1));
    return { items: items.slice((current - 1) * size, current * size), current, pages, start: (current - 1) * size };
  }
  function writeCatalogUrl(push = false) {
    if (!grid || homePreorders) return;
    const url = new URL(location.href);
    const values = { page: productPage > 1 ? productPage : "", category: category === "All finds" ? "" : category, search: searchTerm.trim(), sort: productSort === DEFAULT_PRODUCT_SORT ? "" : productSort, maxPrice: Number.isFinite(maxPriceFilter) ? maxPriceFilter : "", collection };
    Object.entries(values).forEach(([key, value]) => value ? url.searchParams.set(key, String(value)) : url.searchParams.delete(key));
    history[push ? "pushState" : "replaceState"](null, "", url.pathname + url.search + url.hash);
  }
  function renderPagination(page) {
    const nav = $("#product-pagination");
    if (!nav) return;
    nav.hidden = page.pages <= 1;
    if (nav.hidden) { nav.innerHTML = ""; return; }
    const button = (number, label, disabled = false) => `<button type="button" data-product-page="${number}" ${disabled ? "disabled" : ""} ${number === page.current && !disabled ? 'aria-current="page"' : ""} aria-label="${escapeAttr(label)}">${escapeHtml(label)}</button>`;
    const numbers = [...new Set([1, page.current - 1, page.current, page.current + 1, page.pages])].filter(number => number > 0 && number <= page.pages).sort((a,b) => a-b);
    nav.innerHTML = button(page.current-1, "Previous", page.current === 1) + numbers.map((number, index) => (index && number - numbers[index-1] > 1 ? '<span aria-hidden="true">…</span>' : "") + button(number, String(number))).join("") + button(page.current+1, "Next", page.current === page.pages);
  }
  function renderProducts() {
    if (!grid) return;
    const pagination = $("#product-pagination");
    const resultCount = $("#product-result-count");
    if (pagination) pagination.hidden = true;
    if (!homePreorders) {
      const filters = JSON.stringify([category, searchTerm, productSort, maxPriceFilter, collection]);
      if (lastProductFilters && lastProductFilters !== filters) {
        productPage = 1;
        writeCatalogUrl();
      }
      lastProductFilters = filters;
    }
    if (catalogState !== "ready") {
      const message = {
        loading: "Loading the latest products…",
        error: "We couldn’t load the catalog. Refresh the page to try again.",
        empty: "No products are published right now."
      }[catalogState];
      const status = `<p class="catalog-message">${message}</p>`;
      grid.innerHTML = status;
      if (homePreorders) homePreorders.innerHTML = status;
      if (resultCount) resultCount.textContent = catalogState === "loading" ? "Loading products…" : catalogState === "error" ? "Catalog unavailable" : "0 products";
      return;
    }
    if (homePreorders) {
      const preview = (availability, empty) => products.filter(product => product.availability === availability)
        .slice(0, 4).map(productCardMarkup).join("") || `<p class="catalog-message">${empty}</p>`;
      grid.innerHTML = preview("in_stock", "No items are currently in stock.");
      homePreorders.innerHTML = preview("preorder", "No items are currently available to pre-order.");
      return;
    }
    const query = searchTerm.trim().toLowerCase();
    const startingPrice = product => productStartingPrice(product, !collectionControl);
    let shown = products.filter(p => (category === "All finds" || p.category === category) && startingPrice(p) <= maxPriceFilter && (!query || `${p.name} ${p.category} ${p.description ?? ""} ${(p.colors || []).join(" ")} ${(p.sizes || []).join(" ")} ${(p.types || []).join(" ")}`.toLowerCase().includes(query)));
    if (collection === "in-stock") shown = shown.filter(p => p.availability === "in_stock");
    if (collection === "preorder") shown = shown.filter(p => p.availability === "preorder");
    if (collection === "sale") shown = shown.filter(p => p.flashSale && p.availability !== "out_of_stock");
    if (productSort === "price-low") shown.sort((a, b) => startingPrice(a) - startingPrice(b));
    else if (productSort === "price-high") shown.sort((a, b) => startingPrice(b) - startingPrice(a));
    else if (productSort === "name") shown.sort((a, b) => a.name.localeCompare(b.name));
    else if (productSort === DEFAULT_PRODUCT_SORT && sortControl) {
      // The catalog sends products in insertion order, oldest first.
      shown.reverse();
    }

    const page = paginatedProducts(shown, productPage);
    productPage = page.current;
    if (resultCount) resultCount.textContent = shown.length ? `Showing ${page.start + 1}–${page.start + page.items.length} of ${shown.length} products` : "0 products";
    grid.innerHTML = page.items.map(productCardMarkup).join("") ||
      '<p class="catalog-message">No products match. Try a different search or reset your filters.</p>';
    renderPagination(page);
  }
  function shippingMarkup(product) {
    const shipping = shippingFeeFor(product);
    return `<p class="product-shipping">${shipping == null ? "Shipping included" : shipping === 0 ? "Free shipping" : `Shipping per unit: ${money(shipping)}`}</p>${product.fragile ? `<p class="product-shipping fragile-notice">Fragile item · extra handling cost applies. <a href="contact.html">Contact us</a> to enquire before ordering.</p>` : ""}`;
  }
  function productCardMarkup(p) {
    const preorder = p.availability === "preorder";
    const outOfStock = p.availability === "out_of_stock";
    const availabilityLabel = preorder ? "PRE-ORDER" : outOfStock ? "OUT OF STOCK" : inStockLabel(p).toUpperCase();
    const optionsLabel = [p.colors?.length && `${p.colors.length} colours`, p.sizes?.length && `${p.sizes.length} sizes`].filter(Boolean).join(" · ");
    const startPrice = productStartingPrice(p, !isCatalogRefresh);
    const regularPrice = priceFor(p, {}, !isCatalogRefresh).regular;
    const price = p.flashSale && startPrice < regularPrice ? `<span class="sale-prices"><s>${money(regularPrice)}</s><strong>${money(startPrice)}</strong></span>` : `<strong>${money(startPrice)}</strong>`;
    return `<article class="product-card"><div class="product-photo" style="--product-bg:${p.color || "#eee"}"><button class="product-image-open" data-detail="${escapeAttr(p.id)}" aria-label="View details for ${escapeAttr(p.name)}"><img src="${escapeAttr(resolveProductImage(p.image))}" alt="${escapeAttr(p.name)}" loading="lazy"></button><span class="product-tag">${escapeHtml(p.tag || p.category)}</span>${p.flashSale ? '<span class="sale-ribbon">FLASH SALE</span>' : ""}<button class="quick-add ${outOfStock ? "unavailable" : ""}" data-detail="${escapeAttr(p.id)}" aria-label="View details for ${escapeAttr(p.name)}">→</button></div><div class="product-meta"><div><div class="product-overline"><span class="product-category">${escapeHtml(p.category)}</span><span class="availability-badge ${preorder ? "preorder" : outOfStock ? "out-of-stock" : "in-stock"}">${availabilityLabel}</span></div><h3><button class="product-title-open" data-detail="${escapeAttr(p.id)}">${escapeHtml(p.name)}</button></h3><div class="product-card-price">${price}</div>${isCatalogRefresh ? shippingMarkup(p) : ""}<p class="card-description">${escapeHtml(p.description)}</p>${optionsLabel ? `<small class="product-options-hint">Available in ${escapeHtml(optionsLabel)}</small>` : ""}</div></div></article>`;
  }
  function renderCategories() {
    const categoryRow = $("#categories");
    const homeCategoryGrid = $("#home-category-grid");
    if (catalogState === "loading" || catalogState === "error" || catalogState === "empty") {
      if (categoryRow) categoryRow.innerHTML = "";
      if (homeCategoryGrid) homeCategoryGrid.innerHTML = "";
      return;
    }
    const categories = [...new Set(products.map(product => product.category).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true }));
    if (categoryRow) {
      const cats = ["All finds", ...categories];
      categoryRow.innerHTML = cats.map(c => `<button class="category-chip ${c === category ? "active" : ""}" data-category="${escapeAttr(c)}" aria-pressed="${c === category}">${escapeHtml(c)}${c === "All finds" ? ` <span>${catalogProductCount(products)}</span>` : ""}</button>`).join("");
    }
    if (homeCategoryGrid) {
      const stockCategories = [...new Set(products.filter(product => product.availability === "in_stock").map(product => product.category))];
      const shortcuts = [...new Set([...stockCategories, ...categories])].filter(Boolean).slice(0, 6);
      homeCategoryGrid.innerHTML = shortcuts.map(name => {
        const image = resolveProductImage(products.find(p => p.category === name && p.image)?.image);
        return `<a class="home-category-card" href="shop.html?category=${encodeURIComponent(name)}"><span class="home-category-photo" aria-hidden="true">${image ? `<img src="${escapeAttr(image)}" alt="" loading="lazy">` : "↗"}</span><strong>${escapeHtml(name)}</strong></a>`;
      }).join("");
    }
  }
  const searchInput = $("#product-search");
  const sortControl = $("#sort-products");
  const priceControl = $("#max-price");
  const filterToggle = $("#shop-filter-toggle");
  const filtersPanel = $("#shop-filters");

  function syncCatalogControls() {
    searchInput.value = searchTerm;
    if (collectionControl) collectionControl.value = Object.hasOwn(collectionLabel, collection) ? collection : "";
    if (sortControl) sortControl.value = productSort;
    if (priceControl?.type === "number") priceControl.value = Number.isFinite(maxPriceFilter) ? maxPriceFilter : "";
    else if (priceControl) {
      priceControl.value = Number.isFinite(maxPriceFilter) ? maxPriceFilter : priceControl.max;
      $("#max-price-label").textContent = `Max Price: GH₵${Number(priceControl.value).toLocaleString()}`;
    }
  }

  syncCatalogControls();
  searchInput.addEventListener("input", event => {
    searchTerm = event.currentTarget.value;
    if (!homePreorders) renderProducts();
  });
  $("#search-form").addEventListener("submit", event => {
    event.preventDefault();
    searchTerm = searchInput.value.trim();
    if (!["shop.html", "categories.html"].includes(location.pathname.split("/").pop())) {
      location.href = `shop.html?search=${encodeURIComponent(searchTerm)}#shop`;
      return;
    }
    renderProducts();
    $("#product-result-count")?.focus({ preventScroll: true });
    $("#shop")?.scrollIntoView({ behavior: "instant" });
  });
  window.addEventListener("popstate", () => {
    const params = new URLSearchParams(location.search);
    productPage = Math.max(1, Math.floor(Number(params.get("page")) || 1));
    category = params.get("category") || "All finds";
    searchTerm = params.get("search") || "";
    collection = params.get("collection") || "";
    productSort = catalogSortFromParams(params);
    maxPriceFilter = Number(params.get("maxPrice")) > 0 ? Number(params.get("maxPrice")) : Infinity;
    lastProductFilters = "";
    syncCatalogControls();
    renderCategories();
    renderProducts();
  });
  collectionControl?.addEventListener("change", event => { collection = event.currentTarget.value; renderProducts(); });
  sortControl?.addEventListener("change", event => { productSort = event.currentTarget.value; renderProducts(); });
  priceControl?.addEventListener("input", event => {
    const limit = Number(event.currentTarget.value);
    maxPriceFilter = limit > 0 ? limit : Infinity;
    if (event.currentTarget.type === "range") $("#max-price-label").textContent = `Max Price: GH₵${limit.toLocaleString()}`;
    renderProducts();
  });
  $("#reset-shop-filters")?.addEventListener("click", event => {
    event.preventDefault();
    category = "All finds";
    collection = "";
    searchTerm = "";
    productSort = DEFAULT_PRODUCT_SORT;
    maxPriceFilter = Infinity;
    productPage = 1;
    writeCatalogUrl();
    syncCatalogControls();
    renderCategories();
    renderProducts();
  });
  if (filterToggle && filtersPanel) {
    const setFiltersOpen = open => {
      filtersPanel.toggleAttribute("data-collapsed", !open);
      filterToggle.setAttribute("aria-expanded", String(open));
    };
    const openLinkedFilters = () => {
      if (["#shop-filters", "#categories"].includes(location.hash)) setFiltersOpen(true);
    };
    setFiltersOpen(false);
    openLinkedFilters();
    window.addEventListener("hashchange", openLinkedFilters);
    filterToggle.hidden = false;
    filterToggle.addEventListener("click", () => setFiltersOpen(filtersPanel.hasAttribute("data-collapsed")));
    filtersPanel.addEventListener("keydown", event => {
      if (event.key !== "Escape" || filterToggle.getClientRects().length === 0) return;
      setFiltersOpen(false);
      filterToggle.focus();
    });
  }
  async function loadProductsFromSheet() {
    const finishCatalogLoad = () => { renderCategories(); renderProducts(); renderCart(); };
    try {
      if (!supabaseConfig.url) throw new Error("Catalog endpoint unavailable");
      const response = await fetch(`${supabaseConfig.url}/functions/v1/public-catalog`, {
        signal: AbortSignal.timeout(20000), credentials: "omit"
      });
      if (!response.ok) throw new Error("Catalog request failed");
      const catalog = await response.json();
      if (!catalog?.ready || !Array.isArray(catalog.products)) throw new Error("Invalid catalog response");
      products = catalog.products;
      catalogState = products.length ? "ready" : "empty";
    } catch (_) {
      catalogState = "error";
      console.warn("Could not load the storefront catalog.");
    }
    finishCatalogLoad();
  }
  const mobileNav = $("#mobile-sidebar");
  const mobileNavBackdrop = $("#mobile-nav-backdrop");
  function setMobileNav(open) {
    if (!mobileNav || !mobileNavBackdrop) return;
    mobileNav.classList.toggle("open", open);
    mobileNav.setAttribute("aria-hidden", String(!open));
    mobileNavBackdrop.hidden = !open;
    $("#mobile-menu-open")?.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("mobile-nav-open", open);
  }
  $("#mobile-menu-open")?.addEventListener("click", () => setMobileNav(true));
  $("#mobile-menu-close")?.addEventListener("click", () => setMobileNav(false));
  mobileNavBackdrop?.addEventListener("click", () => setMobileNav(false));
  mobileNav?.querySelectorAll("a").forEach(link => {
    const currentPage = location.pathname.split("/").pop() || "index.html";
    if (link.getAttribute("href") === currentPage) link.setAttribute("aria-current", "page");
    link.addEventListener("click", () => setMobileNav(false));
  });
  $("#mobile-account-open")?.addEventListener("click", () => { setMobileNav(false); showProfile(); });
  function renderCart() {
    const entries = [...cart].filter(([, quantity]) => quantity > 0);
    const count = entries.reduce((sum, [, quantity]) => sum + quantity, 0);
    $("#cart-count").textContent = count;
    $("#cart-open").setAttribute("aria-label", `Shopping cart, ${count} ${count === 1 ? "item" : "items"}`);
    if (!cartPage) return;

    const ready = catalogState === "ready" || catalogState === "empty";
    const status = $("#cart-status");
    status.textContent = !count ? "Your cart is empty." : catalogState === "loading" ? "Loading your cart…" : !ready ? "We couldn’t load your cart. Refresh to try again." : "";
    $("#cart-layout").hidden = !count || !ready;
    if (!count || !ready) {
      $("#cart-selection-count").textContent = "";
      return;
    }
    const keys = selectedCartKeys();
    const items = cartOrderItems(keys);
    const hasUnavailable = items.length !== keys.length;
    const { subtotal, shipping, total } = orderTotals(items);
    $("#cart-selection-count").textContent = `${keys.length} of ${entries.length} selected for checkout`;
    $("#subtotal").textContent = money(subtotal);
    $("#cart-shipping").textContent = shippingLabel(items, shipping);
    $("#cart-total").textContent = money(total);
    $("#cart-stock-warning").hidden = !hasUnavailable;
    $("#checkout-open").disabled = !items.length || hasUnavailable;

    $("#cart-items").innerHTML = entries.map(([key, quantity]) => {
      const product = productForCartKey(key);
      const selection = parseCartKey(key);
      const name = escapeHtml(product?.name || "Unavailable product");
      const itemKey = escapeAttr(key);
      const unavailable = cartItemIsUnavailable(product, selection);
      const options = [selection.color, selection.size, selection.variant].filter(Boolean).map(escapeHtml).join(" · ");
      const gallery = product && productGallery(product);
      const image = gallery && (gallery.colorPhotos.get(selection.color) ||
        gallery.typePhotos.get(normalizeVariantOption(selection.variant)) || resolveProductImage(product.image));
      return `<article class="cart-page-item">
        <input type="checkbox" data-cart-select="${itemKey}" aria-label="Select ${name}${options ? `, ${options}` : ""} for checkout" ${excludedCartItems.has(key) ? "" : "checked"}>
        ${image ? `<img src="${escapeAttr(image)}" alt="" width="72" height="72">` : ""}
        <div class="cart-page-item-copy"><h3>${name}</h3>${options ? `<small>${options}</small>` : ""}
          ${product ? priceMarkup(product, selection) : ""}${product?.fragile ? `<small class="fragile-notice">Fragile item · extra handling cost applies. <a href="contact.html">Contact us</a> to enquire.</small>` : ""}${unavailable ? "<small>Unavailable</small>" : product.availability === "preorder" ? "<small>Pre-order</small>" : ""}
        </div>
        <div class="cart-page-item-actions"><div class="quantity">
          <button type="button" data-qty="${itemKey}" data-delta="-1" aria-label="Remove one ${name}" ${quantity <= 1 ? "disabled" : ""}>−</button>
          <span>${quantity}</span>
          <button type="button" data-qty="${itemKey}" data-delta="1" aria-label="Add one ${name}" ${unavailable ? "disabled" : ""}>+</button>
        </div><button type="button" class="cart-remove" data-remove="${itemKey}" aria-label="Remove ${name} from cart">×</button></div>
      </article>`;
    }).join("");
  }
  $("#cart-items")?.addEventListener("change", event => {
    const checkbox = event.target.closest("[data-cart-select]");
    if (!checkbox) return;
    const key = checkbox.dataset.cartSelect;
    if (checkbox.checked) excludedCartItems.delete(key);
    else excludedCartItems.add(key);
    saveCartSelection();
    renderCart();
    [...$("#cart-items").querySelectorAll("[data-cart-select]")].find(input => input.dataset.cartSelect === key)?.focus({ preventScroll: true });
  });
  function escapeHtml(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
  function escapeAttr(s) { return escapeHtml(s); }
  const detailBackdrop = $("#product-detail-backdrop");
  let detailPageScrollY = 0;
  let detailProduct = null, detailColor = "", detailSize = "", detailVariant = "";
  let detailColorPhotos = new Map(), detailTypePhotos = new Map();
  const swatchColors = {
    black:"#242424", jet:"#171717", charcoal:"#414141", graphite:"#454545",
    white:"#fffefa", ivory:"#f5f0e5", "off white":"#f5f0e5", "off-white":"#f5f0e5",
    cream:"#eee8d8", beige:"#d8c4a4", oatmeal:"#cbbba3", taupe:"#9b897c", khaki:"#b6a77c",
    tan:"#c49a6c", camel:"#b78354", brown:"#78513b", chocolate:"#54382d",
    red:"#c83b3b", wine:"#781f3b", whine:"#781f3b", burgundy:"#781f3b", maroon:"#742c3b",
    pink:"#e5a3ad", blush:"#e8b2b6", "rose gold":"#b76e79", purple:"#8066a1", lavender:"#b7a3d1",
    blue:"#325c9b", navy:"#162c49", "sky blue":"#9bc8df", teal:"#198b8b", turquoise:"#40b9b3",
    green:"#4f805c", sage:"#a8b899", olive:"#777b43", orange:"#df7c42", yellow:"#e9bf47",
    gold:"#c7a547", silver:"#bfc3c7", grey:"#9b9b98", gray:"#9b9b98"
  };
  const swatchColorNames = Object.keys(swatchColors).sort((a, b) => b.length - a.length);
  function normalizeSwatchName(value) {
    return String(value || "").toLowerCase().replace(/[_-]+/g, " ").replace(/[^a-z0-9#]+/g, " ").trim().replace(/\s+/g, " ");
  }
  const photoColorAliases = [
    ["white", "cream", "ivory", "off white"],
    ["gray", "grey", "charcoal"],
    ["yellow", "mustard"],
    ["burgundy", "wine", "whine", "maroon"]
  ];
  function productGallery(product) {
    const photos = new Set();
    const colorPhotos = new Map();
    const typePhotos = new Map();
    const typeKeys = new Set((product.types || []).map(normalizeVariantOption));
    const unlabeledPhotos = [];
    const colors = (product.colors || []).map(label => ({ label, name: normalizeSwatchName(label) }))
      .filter(color => color.name).sort((a, b) => b.name.length - a.name.length);

    for (const entry of [product.image, ...(product.images || [])]) {
      if (!entry) continue;
      const separator = entry.indexOf("|");
      const label = separator < 0 ? "" : entry.slice(0, separator).trim();
      const image = resolveProductImage(separator < 0 ? entry : entry.slice(separator + 1));
      if (!image) continue;
      photos.add(image);
      if (label) {
        const key = normalizeVariantOption(label);
        const color = colors.find(option => normalizeVariantOption(option.label) === key);
        if (color) colorPhotos.set(color.label, image);
        if (typeKeys.has(key)) typePhotos.set(key, image);
      } else {
        unlabeledPhotos.push(image);
      }
    }

    const labeledImages = new Set(colorPhotos.values());
    const aliasMatches = [];
    for (const image of unlabeledPhotos) {
      if (labeledImages.has(image) || /^(data:|blob:)/i.test(image)) continue;
      const filename = image.split(/[?#]/)[0].split("/").pop().replace(/\.[^.]+$/, "");
      const words = ` ${normalizeSwatchName(filename.replace(/%20/gi, " "))} `;
      const exact = colors.filter(color => words.includes(` ${color.name} `));
      if (exact.length) {
        const best = exact[0];
        const unambiguous = exact.every(color => ` ${best.name} `.includes(` ${color.name} `));
        if (unambiguous && !colorPhotos.has(best.label)) colorPhotos.set(best.label, image);
        continue;
      }
      const aliases = colors.filter(color => photoColorAliases.some(group =>
        group.includes(color.name) && group.some(name => words.includes(` ${name} `))
      ));
      if (aliases.length === 1) aliasMatches.push([aliases[0].label, image]);
    }
    for (const [color, image] of aliasMatches) {
      if (!colorPhotos.has(color)) colorPhotos.set(color, image);
    }
    return { images: [...photos], colorPhotos, typePhotos };
  }
  function showDetailPhoto(image) {
    const currentPhoto = $("#detail-main-image");
    if (currentPhoto.getAttribute("src") !== (image || null)) {
      const photo = document.createElement("img");
      photo.id = currentPhoto.id;
      photo.alt = currentPhoto.alt;
      photo.style.display = "none";

      const status = document.createElement("p");
      status.className = "detail-photo-status";
      status.setAttribute("role", "status");
      status.textContent = image ? "Loading product photo…" : "Product photo unavailable.";

      currentPhoto.parentElement.replaceChildren(photo, status);
      if (image) {
        photo.addEventListener("load", () => {
          status.remove();
          photo.style.removeProperty("display");
        }, { once: true });
        photo.addEventListener("error", () => {
          photo.removeAttribute("src");
          status.textContent = "Product photo unavailable.";
        }, { once: true });
        photo.src = image;
      }
    }
    $("#detail-thumbnails").querySelectorAll("[data-detail-image]").forEach(button => {
      const active = button.dataset.detailImage === image;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }
  function swatchFor(color) {
    const value = String(color || "").trim();
    if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(value)) return value;
    const normalized = normalizeSwatchName(value);
    const padded = ` ${normalized} `;
    const match = swatchColorNames.find(name => padded.includes(` ${normalizeSwatchName(name)} `));
    return match ? swatchColors[match] : "#d8d4ca";
  }
  function swatchMarkFor(color) {
    const hex = swatchFor(color).slice(1);
    const full = hex.length === 3 ? hex.split("").map(value => value + value).join("") : hex;
    const rgb = [0, 2, 4].map(index => parseInt(full.slice(index, index + 2), 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    const luminance = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    return luminance < .38 ? "#ffffff" : "#0b2f4d";
  }
  function renderDetailOptions() {
    if (!detailProduct) return;
    $("#detail-color-group").hidden = !detailProduct.colors?.length;
    $("#detail-size-group").hidden = !detailProduct.sizes?.length;
    const variants = productVariantOptions(detailProduct);
    const hasTypes = detailProduct.types?.length > 0;
    $("#detail-variant-group").hidden = !variants.length;
    $("#detail-variant-group strong").textContent = hasTypes ? "Type" : "Option";
    $("#detail-color-label").textContent = detailColor ? `Selected: ${detailColor}` : "Choose a colour";
    $("#detail-size-label").textContent = detailSize ? `Selected: ${detailSize}` : "Choose a size";
    $("#detail-variant-label").textContent = detailVariant ? `Selected: ${detailVariant}` : hasTypes ? "Choose a type" : "Choose an option";
    $("#detail-colors").innerHTML = (detailProduct.colors || []).map(color => `<button type="button" class="detail-swatch ${color === detailColor ? "selected" : ""}" style="--swatch:${swatchFor(color)};--swatch-mark:${swatchMarkFor(color)}" data-detail-color="${escapeAttr(color)}" aria-label="${escapeAttr(color)}" aria-pressed="${color === detailColor}"><span class="visually-hidden">${escapeHtml(color)}</span></button>`).join("");
    $("#detail-sizes").innerHTML = (detailProduct.sizes || []).map(size => `<button type="button" class="detail-size ${size === detailSize ? "selected" : ""}" data-detail-size="${escapeAttr(size)}" aria-pressed="${size === detailSize}">${escapeHtml(size)}</button>`).join("");
    $("#detail-variants").innerHTML = variants.map(option => `<button type="button" class="detail-size ${option === detailVariant ? "selected" : ""}" data-detail-variant="${escapeAttr(option)}" aria-pressed="${option === detailVariant}">${escapeHtml(option)}</button>`).join("");
    const missingChoice = !cartSelectionIsValid(detailProduct, { color: detailColor, size: detailSize, variant: detailVariant });
    const unavailable = detailProduct.availability === "out_of_stock";
    $("#detail-price").innerHTML = priceMarkup(detailProduct, { color: detailColor, size: detailSize, variant: detailVariant }, "", true);
    $("#detail-add").disabled = unavailable || missingChoice;
    const detailStatus = missingChoice && !unavailable ? "Choose the available options to continue." : $("#detail-availability").textContent;
    $("#detail-purchase-status").innerHTML = `${escapeHtml(detailStatus)}${detailProduct.fragile ? '<br><span class="fragile-notice">Fragile item · extra handling cost applies. <a href="contact.html">Contact us</a> to enquire before ordering.</span>' : ""}`;
  }
  function openProductDetail(product) {
    if (!detailProduct) detailPageScrollY = window.scrollY;
    detailProduct = product;
    detailColor = "";
    detailSize = "";
    detailVariant = "";
    const { images, colorPhotos, typePhotos } = productGallery(product);
    detailColorPhotos = colorPhotos;
    detailTypePhotos = typePhotos;
    $("#detail-main-image").alt = product.name;
    $("#detail-thumbnails").innerHTML = images.map((image, index) => `<button type="button" class="detail-thumbnail" data-detail-image="${escapeAttr(image)}" aria-label="View product image ${index + 1}"><img src="${escapeAttr(image)}" alt=""></button>`).join("");
    showDetailPhoto(images[0] || "");
    $("#detail-category").textContent = product.category || "Trikonic find";
    $("#detail-name").textContent = product.name;
    $("#detail-description").textContent = product.description || "Thoughtfully selected and ready to make yours.";
    const availability = product.availability === "preorder" ? "Available for pre-order" : product.availability === "out_of_stock" ? "Currently out of stock" : inStockLabel(product);
    $("#detail-availability").textContent = availability;
    $("#detail-availability").className = `detail-availability ${product.availability === "preorder" ? "preorder" : product.availability === "out_of_stock" ? "out-of-stock" : "in-stock"}`;
    $("#detail-price").innerHTML = priceMarkup(product, {}, "", true);
    $("#detail-purchase-status").innerHTML = `${escapeHtml(availability)}${product.fragile ? '<br><span class="fragile-notice">Fragile item · extra handling cost applies. <a href="contact.html">Contact us</a> to enquire before ordering.</span>' : ""}`;
    $("#detail-add").disabled = product.availability === "out_of_stock";
    $("#detail-add").innerHTML = product.availability === "out_of_stock" ? "Out of stock" : 'Add to bag <span>↗</span>';
    const specs = Array.isArray(product.specs) ? product.specs : [];
    $("#detail-specs-table").innerHTML = specs.length ? `<dl>${specs.map(spec => `<div><dt>${escapeHtml(spec.name)}</dt><dd>${escapeHtml(spec.value)}</dd></div>`).join("")}</dl>` : '<p class="detail-no-specs">Product specifications will be added soon.</p>';
    renderDetailOptions();
    detailBackdrop.classList.add("show");
    detailBackdrop.setAttribute("aria-hidden", "false");
    document.body.style.setProperty("--detail-page-top", `-${detailPageScrollY}px`);
    document.body.classList.add("product-detail-open");
    document.body.classList.add("no-scroll");
    detailBackdrop.querySelector(".product-detail-modal").scrollTop = 0;
  }
  function closeProductDetail() {
    if (!detailProduct) return;
    detailBackdrop.classList.remove("show");
    detailBackdrop.setAttribute("aria-hidden", "true");
    document.body.classList.remove("no-scroll");
    document.body.classList.remove("product-detail-open");
    document.body.style.removeProperty("--detail-page-top");
    window.scrollTo({ top: detailPageScrollY, behavior: "instant" });
    detailProduct = null;
  }
  $("#detail-close").addEventListener("click", closeProductDetail);
  detailBackdrop.addEventListener("click", event => { if (event.target === detailBackdrop) closeProductDetail(); });
  $("#detail-thumbnails").addEventListener("click", event => {
    const thumbnail = event.target.closest("[data-detail-image]");
    if (thumbnail) showDetailPhoto(thumbnail.dataset.detailImage);
  });
  $("#detail-colors").addEventListener("click", event => {
    const button = event.target.closest("[data-detail-color]");
    if (!button) return;
    detailColor = button.dataset.detailColor;
    showDetailPhoto(detailColorPhotos.get(detailColor) || detailTypePhotos.get(normalizeVariantOption(detailVariant)) || resolveProductImage(detailProduct.image));
    renderDetailOptions();
    [...$("#detail-colors").querySelectorAll("[data-detail-color]")]
      .find(swatch => swatch.dataset.detailColor === detailColor)?.focus({ preventScroll: true });
  });
  $("#detail-sizes").addEventListener("click", event => { const button = event.target.closest("[data-detail-size]"); if (button) { detailSize = button.dataset.detailSize; renderDetailOptions(); } });
  $("#detail-variants").addEventListener("click", event => {
    const button = event.target.closest("[data-detail-variant]");
    if (!button) return;
    detailVariant = button.dataset.detailVariant;
    if (detailProduct.types?.length) {
      showDetailPhoto(detailTypePhotos.get(normalizeVariantOption(detailVariant)) || resolveProductImage(detailProduct.image));
    }
    renderDetailOptions();
    $("#detail-variants [aria-pressed='true']")?.focus({ preventScroll: true });
  });
  $("#detail-add").addEventListener("click", () => {
    if (!detailProduct || detailProduct.availability === "out_of_stock" || !cartSelectionIsValid(detailProduct, { color: detailColor, size: detailSize, variant: detailVariant })) return;
    addProductToCart(detailProduct, detailColor, detailSize, detailVariant);
    closeProductDetail();
  });
  const variantBackdrop = $("#variant-backdrop");
  let pendingVariantProduct = null;
  function fillVariantSelect(select, values, label) {
    select.required = values.length > 0;
    select.innerHTML = `<option value="">Choose ${label.toLowerCase()}</option>${values.map(value => `<option value="${escapeAttr(value)}">${escapeHtml(value)}</option>`).join("")}`;
  }
  function openVariantPicker(product) {
    pendingVariantProduct = product;
    $("#variant-product-name").textContent = product.name;
    $("#variant-color-field").hidden = !product.colors?.length;
    $("#variant-size-field").hidden = !product.sizes?.length;
    $("#variant-option-field").hidden = !productVariantOptions(product).length;
    const hasTypes = product.types?.length > 0;
    $("#variant-option-field").firstChild.textContent = hasTypes ? "Type" : "Option";
    fillVariantSelect($("#variant-color"), product.colors || [], "colour");
    fillVariantSelect($("#variant-size"), product.sizes || [], "size");
    fillVariantSelect($("#variant-option"), productVariantOptions(product), hasTypes ? "type" : "option");
    $("#variant-status").textContent = "";
    updateVariantPickerPrice();
    variantBackdrop.classList.add("show");
    variantBackdrop.setAttribute("aria-hidden", "false");
    document.body.classList.add("no-scroll");
  }
  function updateVariantPickerPrice() {
    if (!pendingVariantProduct) return;
    const selection = { color: $("#variant-color").value, size: $("#variant-size").value, variant: $("#variant-option").value };
    const { regular, current, onSale } = priceFor(pendingVariantProduct, selection, true);
    $("#variant-product-name").textContent = `${pendingVariantProduct.name} · ${money(current)}${onSale ? ` (was ${money(regular)})` : ""}`;
  }
  function closeVariantPicker() {
    variantBackdrop.classList.remove("show");
    variantBackdrop.setAttribute("aria-hidden", "true");
    document.body.classList.remove("no-scroll");
    pendingVariantProduct = null;
  }
  function addProductToCart(product, color = "", size = "", variant = "") {
    const key = cartKey(product.id, color, size, variant);
    cart.set(key, (cart.get(key) || 0) + 1);
    saveCart(); renderCart();
  }
  $("#variant-close").addEventListener("click", closeVariantPicker);
  $("#variant-color").addEventListener("change", updateVariantPickerPrice);
  $("#variant-size").addEventListener("change", updateVariantPickerPrice);
  $("#variant-option").addEventListener("change", updateVariantPickerPrice);
  variantBackdrop.addEventListener("click", event => { if (event.target === variantBackdrop) closeVariantPicker(); });
  $("#variant-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!pendingVariantProduct) return;
    const color = $("#variant-color").value, size = $("#variant-size").value, variant = $("#variant-option").value;
    if (!cartSelectionIsValid(pendingVariantProduct, { color, size, variant })) {
      $("#variant-status").textContent = "Choose the available options to continue.";
      return;
    }
    addProductToCart(pendingVariantProduct, color, size, variant);
    closeVariantPicker();
  });
  document.addEventListener("click", e => {
    const detail = e.target.closest("[data-detail]"); if (detail) { const product = products.find(p => p.id === detail.dataset.detail); if (product) openProductDetail(product); return; }
    const add = e.target.closest("[data-add]"); if (add) { const product = products.find(p => p.id === add.dataset.add); if (!product || product.availability === "out_of_stock") return; if (product.colors?.length || product.sizes?.length || productVariantOptions(product).length) openVariantPicker(product); else addProductToCart(product); }
    const filter = e.target.closest("[data-category]");
    if (filter) {
      category = filter.dataset.category;
      renderCategories();
      renderProducts();
      if (collectionControl) {
        [...document.querySelectorAll("#categories [data-category]")]
          .find(button => button.dataset.category === category)?.focus({ preventScroll: true });
      } else $("#shop")?.scrollIntoView({ behavior: "instant", block: "start" });
    }
    const qty = e.target.closest("[data-qty]"); if (qty) { const product = productForCartKey(qty.dataset.qty); if (Number(qty.dataset.delta) > 0 && product?.availability === "out_of_stock") return; cart.set(qty.dataset.qty, Math.max(0, (cart.get(qty.dataset.qty) || 0) + Number(qty.dataset.delta))); saveCart(); renderCart(); }
    const remove = e.target.closest("[data-remove]"); if (remove) { cart.delete(remove.dataset.remove); saveCart(); renderCart(); }
  });
  function openCheckout() {
    if (storefrontIsClosed() && !isStoreAdmin()) return;
    const keys = selectedCartKeys();
    const items = cartOrderItems(keys);
    if (!items.length || items.length !== keys.length) return;
    const fields = $("#order-form").elements;
    if (!fields.name.value) fields.name.value = signedInUser?.user_metadata?.full_name || "";
    if (!fields.contact.value) fields.contact.value = signedInUser?.user_metadata?.checkout_phone || signedInUser?.email || "";
    $("#form-status").textContent = "";
    $("#checkout-form-view").hidden = false;
    $("#checkout-success-view").hidden = true;
    $("#modal-backdrop").classList.add("show");
    document.body.classList.add("no-scroll");
    renderCheckoutReceipt(items);
  }
  $("#checkout-open")?.addEventListener("click", () => {
    if (storefrontIsClosed() && !isStoreAdmin()) return;
    if (!signedInUser) {
      resumeCheckoutAfterAuth = true;
      openAccount("signup");
      $("#account-status").textContent = "Create an account or sign in to place your order and track its progress.";
      return;
    }
    openCheckout();
  });
  const closeModal = () => { $("#modal-backdrop").classList.remove("show"); document.body.classList.remove("no-scroll"); };
  $("#checkout-close").addEventListener("click", closeModal); $("#modal-backdrop").addEventListener("click", e => { if (e.target.id === "modal-backdrop") closeModal(); });
  $("#receipt-download").addEventListener("click", () => { if (savedReceiptOrder) downloadReceiptPdf(savedReceiptOrder); });
  // Every storefront route uses the payment-enabled checkout. Keep this guard
  // so shared startup remains resilient if a page is intentionally simplified.
  async function startPaystackPayment() {
    if (!savedReceiptOrder || !supabaseClient) return false;
    const button = $("#pay-order-now"), status = $("#payment-start-status");
    if (!button || !status) return false;
    button.disabled = true; button.textContent = "Opening Paystack…"; status.textContent = "Connecting to secure payment…";
    try {
      const { data, error } = await supabaseClient.functions.invoke("initialize-paystack-payment", { body: { orderNumber: savedReceiptOrder.orderId } });
      if (error || !data?.authorizationUrl) throw new Error(data?.error || error?.message || "Payment could not start.");
      window.location.assign(data.authorizationUrl);
      return true;
    } catch (error) {
      button.disabled = false; button.innerHTML = 'Continue to secure payment <span>↗</span>';
      status.textContent = `${error.message || "Payment could not start."} Your order is saved; use the button to retry or pay from your order history.`;
      return false;
    }
  }
  $("#pay-order-now")?.addEventListener("click", () => startPaystackPayment());
  const accountBackdrop = $("#account-backdrop");
  let accountPageScrollY = 0;
  const closeAccount = () => {
    if (!accountBackdrop.classList.contains("show")) return;
    accountBackdrop.classList.remove("show");
    accountBackdrop.setAttribute("aria-hidden", "true");
    document.body.classList.remove("no-scroll", "account-modal-open");
    document.body.style.removeProperty("--account-page-top");
    window.scrollTo({ top: accountPageScrollY, behavior: "instant" });
  };
  function isStoreAdmin() { return Boolean(signedInUser?.email && adminEmail && signedInUser.email.trim().toLowerCase() === adminEmail); }
  function storefrontIsClosed() {
    return manualMaintenance && maintenanceStartsAt <= Date.now();
  }
  const maintenanceControl = $("#admin-maintenance-control");
  const maintenanceStatus = $("#maintenance-status");
  const maintenanceToggle = $("#maintenance-toggle");
  const maintenanceNotice = document.createElement("aside");
  maintenanceNotice.className = "maintenance-notice";
  maintenanceNotice.hidden = true;
  const maintenanceMessage = document.createElement("span");
  maintenanceMessage.setAttribute("role", "status");
  const maintenanceCountdown = document.createElement("span");
  maintenanceCountdown.setAttribute("role", "timer");
  maintenanceCountdown.setAttribute("aria-label", "Time until maintenance");
  maintenanceNotice.append(maintenanceMessage, maintenanceCountdown);
  document.body.prepend(maintenanceNotice);

  function renderMaintenanceCountdown() {
    clearTimeout(maintenanceTimer);
    const remaining = manualMaintenance ? maintenanceStartsAt - Date.now() : 0;
    if (remaining <= 0) {
      maintenanceNotice.hidden = true;
      maintenanceMessage.textContent = "";
      return;
    }
    const seconds = Math.ceil(remaining / 1000);
    const display = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    if (maintenanceCountdown.textContent !== display) maintenanceCountdown.textContent = display;
    maintenanceNotice.hidden = false;
    if (!maintenanceMessage.textContent) {
      maintenanceMessage.textContent = "The site will go offline for brief maintenance in";
    }
    maintenanceTimer = setTimeout(renderMaintenanceMode, remaining % 1000 || 1000);
  }

  function applyMaintenanceSetting(setting) {
    manualMaintenance = Boolean(setting?.maintenance_mode);
    maintenanceStartsAt = Date.parse(setting?.maintenance_starts_at) || 0;
    maintenanceLoaded = true;
    renderMaintenanceMode();
  }

  function renderMaintenanceMode() {
    renderMaintenanceCountdown();
    const isAdmin = isStoreAdmin();
    const showScreen = storefrontIsClosed() && !isAdmin && !profilePage;
    const screen = $("#maintenance-screen");
    if (showScreen && screen.hidden) {
      setMobileNav(false);
      closeProductDetail();
      closeVariantPicker();
      if (!savedReceiptOrder) closeModal();
    }
    screen.hidden = !showScreen;
    screen.querySelector("p").textContent = "We’re updating the collection right now. Please check back soon.";
    document.body.classList.toggle("maintenance-active", showScreen);
    if (!maintenanceControl) return;
    maintenanceControl.hidden = !isAdmin;
    if (!maintenanceToggle.disabled) {
      const message = !maintenanceLoaded ? "Checking storefront status…"
        : storefrontIsClosed() ? "Manual maintenance is on."
        : manualMaintenance ? "Maintenance is scheduled. Turn it off to cancel."
        : "The storefront is open.";
      if (maintenanceStatus.textContent !== message) maintenanceStatus.textContent = message;
    }
    maintenanceToggle.textContent = manualMaintenance ? "Turn off manual maintenance" : "Turn on manual maintenance";
    maintenanceToggle.setAttribute("aria-pressed", String(manualMaintenance));
  }
  async function loadMaintenanceMode() {
    if (!supabaseClient) { maintenanceLoaded = true; renderMaintenanceMode(); return; }
    if (maintenanceReadPending || maintenanceToggle?.disabled) return;
    maintenanceReadPending = true;
    const version = maintenanceWriteVersion;
    try {
      const { data, error } = await supabaseClient.from("site_settings")
        .select("maintenance_mode,maintenance_starts_at").eq("id", 1).single();
      if (version !== maintenanceWriteVersion) return;
      if (error) throw error;
      applyMaintenanceSetting(data);
    } catch (error) {
      console.warn("Could not load storefront maintenance setting.", error);
    } finally {
      maintenanceReadPending = false;
    }
  }
  maintenanceToggle?.addEventListener("click", async () => {
    if (!isStoreAdmin() || !supabaseClient) return;
    maintenanceWriteVersion++;
    maintenanceToggle.disabled = true;
    maintenanceStatus.textContent = "Saving storefront setting…";
    const nextMode = !manualMaintenance;
    const { data, error } = await supabaseClient.from("site_settings").update({ maintenance_mode: nextMode }).eq("id", 1).select("maintenance_mode,maintenance_starts_at").single();
    maintenanceToggle.disabled = false;
    if (error || !data) {
      maintenanceStatus.textContent = "Could not update the storefront. Check admin access and try again.";
      console.error("Could not update maintenance mode.", error);
      return;
    }
    applyMaintenanceSetting(data);
  });
  const profilePage = $("#profile-page");
  let orderView = "tracking";
  let accountOrders = [];
  let orderLoadId = 0;
  let profileUserId = null;
  let avatarVersion = "";
  let avatarUrl = "";
  let authReady = !supabaseClient;

  function openAccount(mode = "signin", view = "tracking") {
    setAuthMode(mode);
    selectOrderView(view);
    if (!accountBackdrop.classList.contains("show")) {
      accountPageScrollY = window.scrollY;
      document.body.style.setProperty("--account-page-top", `-${accountPageScrollY}px`);
    }
    accountBackdrop.classList.add("show");
    accountBackdrop.setAttribute("aria-hidden", "false");
    document.body.classList.add("no-scroll", "account-modal-open");
    if (signedInUser && !passwordRecoveryMode) loadOrderHistory();
  }

  function showProfile() {
    if (authReady && !signedInUser) openAccount("signup");
    else if (profilePage) $("#profile-details-title").scrollIntoView({ block: "nearest" });
    else location.assign("profile.html");
  }

  function paintProfileAvatars() {
    const name = signedInUser?.user_metadata?.full_name?.trim() || signedInUser?.email || "";
    const initial = Array.from(name)[0]?.toUpperCase() || "";
    for (const element of [$("#account-initial"), $("#profile-avatar")].filter(Boolean)) {
      element.textContent = initial;
      if (element.id === "profile-avatar") element.disabled = !avatarUrl;
      if (avatarUrl) {
        const img = document.createElement("img");
        img.src = avatarUrl;
        img.alt = "";
        element.replaceChildren(img);
      }
    }
    $("#account-initial").hidden = !signedInUser;
    $("#account-open .account-icon").hidden = Boolean(signedInUser);
    const removePhoto = $("#profile-photo-remove");
    if (removePhoto) removePhoto.hidden = !signedInUser?.user_metadata?.profile_photo_version;
  }

  async function loadProfileAvatar(userId, version) {
    const previousUrl = avatarUrl;
    const { data, error } = await supabaseClient.storage.from("profile-photos").download(`${userId}/avatar`);
    if (error || signedInUser?.id !== userId || avatarVersion !== version || avatarUrl !== previousUrl) return;
    if (avatarUrl) URL.revokeObjectURL(avatarUrl);
    avatarUrl = URL.createObjectURL(data);
    paintProfileAvatars();
  }

  function renderProfile() {
    const userId = signedInUser?.id || null;
    if (profileUserId !== userId) $("#profile-photo-dialog")?.close();
    const version = userId ? String(signedInUser.user_metadata?.profile_photo_version || "") : "";
    if (profileUserId !== userId || avatarVersion !== version) {
      if (avatarUrl) URL.revokeObjectURL(avatarUrl);
      avatarUrl = "";
      avatarVersion = version;
      if (version) setTimeout(() => {
        if (signedInUser?.id === userId && avatarVersion === version) loadProfileAvatar(userId, version);
      }, 0);
    }
    paintProfileAvatars();
    if (profilePage) {
      $("#profile-page-status").hidden = authReady;
      $("#profile-guest").hidden = !authReady || Boolean(userId);
      $("#profile-layout").hidden = !userId;
      $("#profile-actions").hidden = !userId;
      if (profileUserId !== userId) {
        const fields = $("#profile-details-form").elements;
        fields.fullName.value = signedInUser?.user_metadata?.full_name || "";
        fields.email.value = signedInUser?.email || "";
        fields.phone.value = signedInUser?.user_metadata?.checkout_phone || "";
        $("#profile-password-form").reset();
        profilePage.querySelectorAll(".form-status").forEach(status => { status.textContent = ""; });
      }
    }
    profileUserId = userId;
  }

  async function runProfileAction(button, status, action) {
    const userId = signedInUser?.id;
    if (!userId) return;
    button.disabled = true;
    status.textContent = "";
    status.classList.remove("account-error");
    try {
      const message = await action();
      if (signedInUser?.id === userId) status.textContent = message;
    } catch (error) {
      if (signedInUser?.id === userId) {
        status.textContent = error.message || "Something went wrong. Please try again.";
        status.classList.add("account-error");
      }
    } finally {
      button.disabled = false;
    }
  }

  if (profilePage) {
    $("#profile-signin").addEventListener("click", () => openAccount("signin"));
    $("#profile-orders").addEventListener("click", () => openAccount("signin", "history"));
    $("#profile-signout").addEventListener("click", () => signOut($("#profile-details-status")));
    $("#profile-details-form").addEventListener("submit", event => {
      event.preventDefault();
      const form = event.currentTarget;
      const { fullName, phone } = form.elements;
      runProfileAction(form.querySelector("[type=submit]"), $("#profile-details-status"), async () => {
        const name = fullName.value.trim();
        if (!name) throw new Error("Enter your full name.");
        const { error } = await supabaseClient.auth.updateUser({ data: { full_name: name, checkout_phone: phone.value.trim() } });
        if (error) throw error;
        return "Profile saved.";
      });
    });
    $("#profile-password-form").addEventListener("submit", event => {
      event.preventDefault();
      const form = event.currentTarget;
      const { currentPassword, newPassword, confirmPassword } = form.elements;
      runProfileAction(form.querySelector("[type=submit]"), $("#profile-password-status"), async () => {
        if (newPassword.value !== confirmPassword.value) throw new Error("Your new passwords don’t match.");
        const { error } = await supabaseClient.auth.updateUser({ password: newPassword.value, current_password: currentPassword.value });
        if (error) throw error;
        form.reset();
        return "Password updated.";
      });
    });
    $("#profile-reset").addEventListener("click", event => {
      runProfileAction(event.currentTarget, $("#profile-password-status"), async () => {
        const { error } = await supabaseClient.auth.resetPasswordForEmail(signedInUser.email, { redirectTo: location.origin });
        if (error) throw error;
        return "Check your email for the password reset link.";
      });
    });
    const photoDialog = $("#profile-photo-dialog");
    const photoCanvas = $("#profile-photo-canvas");
    const photoSave = $("#profile-photo-save");
    const photoClose = $("#photo-dialog-close");
    const photoInput = $("#profile-photo");
    const photoStatus = $("#photo-dialog-status");
    const photoControls = [$("#photo-zoom"), $("#photo-horizontal"), $("#photo-vertical")];
    let cropImage = null;
    let photoScrollY = 0;
    let photoOwnerId = null;

    function openPhotoDialog(editing) {
      if (!photoDialog.open) photoScrollY = window.scrollY;
      photoOwnerId = signedInUser?.id;
      photoStatus.textContent = "";
      $("#profile-photo-editor").hidden = !editing;
      $("#profile-photo-preview").hidden = editing;
      $("#profile-photo-edit").hidden = editing;
      $("#profile-photo-delete").hidden = editing;
      $("#photo-dialog-title").textContent = editing ? "Adjust your profile photo" : "Profile photo";
      document.body.style.setProperty("--photo-page-top", `-${photoScrollY}px`);
      document.body.classList.add("profile-photo-open");
      if (!photoDialog.open) photoDialog.showModal();
    }

    function drawProfileCrop() {
      if (!cropImage) return;
      const scale = 512 / Math.min(cropImage.naturalWidth, cropImage.naturalHeight) * Number(photoControls[0].value);
      const width = cropImage.naturalWidth * scale;
      const height = cropImage.naturalHeight * scale;
      const context = photoCanvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, 512, 512);
      context.drawImage(cropImage, (512 - width) * Number(photoControls[1].value) / 100,
        (512 - height) * Number(photoControls[2].value) / 100, width, height);
    }

    $("#profile-avatar").addEventListener("click", () => {
      if (!avatarUrl) return;
      $("#profile-photo-preview").src = avatarUrl;
      openPhotoDialog(false);
    });
    photoControls.forEach(control => control.addEventListener("input", drawProfileCrop));
    let photoDrag = null;
    photoCanvas.addEventListener("pointerdown", event => {
      if (!cropImage || photoSave.disabled) return;
      photoDrag = { x: event.clientX, y: event.clientY };
      photoCanvas.setPointerCapture(event.pointerId);
    });
    photoCanvas.addEventListener("pointermove", event => {
      if (!photoDrag || !cropImage) return;
      const scale = 512 / Math.min(cropImage.naturalWidth, cropImage.naturalHeight) * Number(photoControls[0].value);
      const previewScale = 512 / photoCanvas.getBoundingClientRect().width;
      const offsets = [(event.clientX - photoDrag.x) * previewScale, (event.clientY - photoDrag.y) * previewScale];
      const dimensions = [cropImage.naturalWidth * scale, cropImage.naturalHeight * scale];
      dimensions.forEach((dimension, index) => {
        if (dimension <= 512) return;
        const control = photoControls[index + 1];
        control.value = String(Math.max(0, Math.min(100, Number(control.value) + offsets[index] / (512 - dimension) * 100)));
      });
      photoDrag = { x: event.clientX, y: event.clientY };
      drawProfileCrop();
    });
    photoCanvas.addEventListener("lostpointercapture", () => { photoDrag = null; });
    $("#profile-photo-edit").addEventListener("click", event => {
      runProfileAction(event.currentTarget, photoStatus, async () => {
        const userId = signedInUser.id;
        const image = new Image();
        image.src = avatarUrl;
        await image.decode();
        if (signedInUser?.id !== userId || !photoDialog.open) return "";
        prepareProfileCrop(image);
        return "";
      });
    });
    photoClose.addEventListener("click", () => photoDialog.close());
    photoDialog.addEventListener("cancel", event => {
      if (photoSave.disabled) event.preventDefault();
    });
    photoDialog.addEventListener("close", () => {
      cropImage = null;
      photoDrag = null;
      $("#profile-photo-preview").removeAttribute("src");
      document.body.classList.remove("profile-photo-open");
      document.body.style.removeProperty("--photo-page-top");
      window.scrollTo({ top: photoScrollY, behavior: "instant" });
    });

    function prepareProfileCrop(image) {
      cropImage = image;
      photoControls[0].value = "1";
      photoControls[1].value = photoControls[2].value = "50";
      drawProfileCrop();
      openPhotoDialog(true);
    }

    photoInput.addEventListener("change", async event => {
      const input = event.currentTarget;
      const file = input.files[0];
      if (!file || !signedInUser) return;
      const status = $("#profile-photo-status");
      status.textContent = "";
      status.classList.remove("account-error");
      const userId = signedInUser.id;
      let sourceUrl = "";
      input.disabled = true;
      try {
        if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 2 * 1024 * 1024) throw new Error("Choose a JPG or PNG up to 2 MB.");
        sourceUrl = URL.createObjectURL(file);
        const image = new Image();
        image.src = sourceUrl;
        await image.decode();
        if (signedInUser?.id !== userId) return;
        prepareProfileCrop(image);
      } catch (error) {
        status.textContent = error.message || "This image could not be opened. Choose another photo.";
        status.classList.add("account-error");
      } finally {
        if (sourceUrl) URL.revokeObjectURL(sourceUrl);
        input.disabled = false;
        input.value = "";
      }
    });
    photoSave.addEventListener("click", () => {
      if (!cropImage || signedInUser?.id !== photoOwnerId) return;
      const userId = photoOwnerId;
      photoClose.disabled = photoInput.disabled = true;
      runProfileAction(photoSave, photoStatus, async () => {
        const file = await new Promise(resolve => photoCanvas.toBlob(resolve, "image/png"));
        if (!file) throw new Error("Could not prepare the photo. Please try again.");
        if (signedInUser?.id !== userId) throw new Error("Please sign in again to save your photo.");
        const bucket = supabaseClient.storage.from("profile-photos");
        const { error: uploadError } = await bucket.upload(`${userId}/avatar`, file, { upsert: true, cacheControl: "0" });
        if (uploadError) throw uploadError;
        if (signedInUser?.id !== userId) return "";
        const version = String(Date.now());
        const { data, error } = await supabaseClient.auth.updateUser({ data: { profile_photo_version: version } });
        if (error) throw error;
        if (signedInUser?.id !== userId) return "";
        signedInUser = data.user;
        avatarVersion = version;
        if (avatarUrl) URL.revokeObjectURL(avatarUrl);
        avatarUrl = URL.createObjectURL(file);
        paintProfileAvatars();
        $("#profile-photo-status").textContent = "Profile photo updated.";
        photoDialog.close();
        return "";
      }).finally(() => { photoClose.disabled = photoInput.disabled = false; });
    });
    const photoDeleteButtons = [$("#profile-photo-remove"), $("#profile-photo-delete")];
    photoDeleteButtons.forEach(button => button.addEventListener("click", () => {
      if (!signedInUser || photoInput.disabled || photoSave.disabled) return;
      const userId = signedInUser.id;
      const status = photoDialog.open ? photoStatus : $("#profile-photo-status");
      const controls = [photoInput, photoSave, photoClose, $("#profile-photo-edit"), ...photoDeleteButtons];
      controls.forEach(control => { control.disabled = true; });
      return runProfileAction(button, status, async () => {
        const { error: removeError } = await supabaseClient.storage.from("profile-photos").remove([`${userId}/avatar`]);
        if (removeError) throw removeError;
        if (signedInUser?.id !== userId) return "";
        const { data, error } = await supabaseClient.auth.updateUser({ data: { profile_photo_version: null } });
        if (error) throw error;
        if (signedInUser?.id !== userId) return "";
        signedInUser = data.user;
        avatarVersion = "";
        if (avatarUrl) URL.revokeObjectURL(avatarUrl);
        avatarUrl = "";
        paintProfileAvatars();
        if (photoDialog.open) photoDialog.close();
        $("#profile-photo-status").textContent = "Profile photo deleted.";
        return "Profile photo deleted.";
      }).finally(() => { controls.forEach(control => { control.disabled = false; }); });
    }));
  }

  function renderAccountState() {
    const showAuth = !signedInUser || passwordRecoveryMode;
    const modal = $("#account-backdrop .account-modal");
    modal.classList.toggle("account-auth-mode", showAuth);
    modal.setAttribute("aria-labelledby", showAuth ? "account-title" : "account-title-signed");
    if (profileUserId !== (signedInUser?.id || null)) {
      accountOrders = [];
      orderLoadId++;
      $("#orders-status").textContent = "";
      renderOrders();
    }
    renderProfile();
    $("#account-open").setAttribute("aria-label", signedInUser ? "My account" : "Sign in or create an account");
    $("#account-menu-auth").textContent = signedInUser ? "My profile" : "Sign in or create account";
    $("#account-menu-history").innerHTML = signedInUser ? '<span aria-hidden="true">▤</span> Order history' : '<span aria-hidden="true">▤</span> Purchase history';
    $("#account-auth-view").hidden = !showAuth;
    $("#account-dashboard").hidden = showAuth;
    if (signedInUser) $("#account-email").textContent = signedInUser.email || "Signed in";
    renderMaintenanceMode();
  }
  function selectOrderView(view) {
    orderView = view;
    const tracking = view === "tracking";
    const title = tracking ? "Track your orders" : "Order history";
    for (const [selector, active] of [["#account-side-track", tracking], ["#account-side-history", !tracking]]) {
      const button = $(selector);
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    $(".account-breadcrumb strong").textContent = title;
    $("#account-title-signed").textContent = title;
    $(".account-page-main .modal-copy").textContent = tracking
      ? "Check the latest status of your active orders."
      : "View your delivered and cancelled orders.";
    $(".account-orders-heading h3").textContent = tracking ? "Active orders" : "Past orders";
    renderOrders();
  }

  async function loadOrderHistory() {
    const userId = signedInUser?.id;
    if (!userId || !supabaseClient) return;
    const loadId = ++orderLoadId;
    const status = $("#orders-status");
    status.textContent = "Loading your orders…";
    const orders = [];
    const pageSize = 100;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabaseClient.from("orders")
        .select("id,order_number,items,estimated_total,currency,status,payment_status,created_at,order_status_events(status,created_at)")
        .eq("user_id", userId)
        .order("created_at", { ascending: false }).order("id")
        .range(offset, offset + pageSize - 1);
      if (loadId !== orderLoadId || signedInUser?.id !== userId) return;
      if (error) { status.textContent = "We couldn’t load your orders. Please try again."; return; }
      orders.push(...data);
      if (data.length < pageSize) break;
    }
    accountOrders = orders;
    status.textContent = paymentReturned ? "Paystack has returned you to Trikonic. Payment status updates after secure verification; refresh shortly if it still says pending." : "";
    renderOrders();
  }

  function renderOrders() {
    const history = $("#order-history");
    const stages = ["Order Received", "Payment Made", "Order Placed", "Order Shipped", "Order Arrived in Ghana", "Order Arrived at Warehouse", "Order Ready for Collection", "Order Delivered"];
    const normalized = value => String(value || "Order Received").trim().toLowerCase().replace(/[ _-]+/g, " ");
    const legacyStatusLabels = { new: "Order Received", confirmed: "Payment Made", preparing: "Order Placed", "in transit": "Order Shipped", delivered: "Order Delivered", cancelled: "Order Cancelled", "order cancelled": "Order Cancelled" };
    const displayStatus = value => legacyStatusLabels[normalized(value)] || stages.find(stage => normalized(stage) === normalized(value)) || "Order Received";
    const formatStamp = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
    const isFinished = status => ["Order Delivered", "Order Cancelled"].includes(status);
    const tracking = orderView === "tracking";
    const orders = accountOrders.filter(order => tracking ? !isFinished(displayStatus(order.status)) : isFinished(displayStatus(order.status)));
    if (!orders.length) {
      history.innerHTML = tracking ? '<p class="account-empty">You have no active orders.</p>' : '<p class="account-empty">You have no delivered or cancelled orders yet.</p>';
      return;
    }
    history.innerHTML = orders.map(order => {
      const date = new Date(order.created_at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
      const lineItems = Array.isArray(order.items) ? order.items : [];
      const summary = lineItems.map(item => `${Number(item.quantity) || 0} × ${escapeHtml(item.name || "Item")}${item.color || item.size || item.variant ? ` (${[item.color, item.size, item.variant].filter(Boolean).map(escapeHtml).join(", ")})` : ""}`).join(" · ");
      const current = displayStatus(order.status);
      const canCancel = ["Order Received", "Payment Made", "Order Placed"].includes(current);
      const currentIndex = stages.findIndex(stage => normalized(stage) === normalized(current));
      const events = Array.isArray(order.order_status_events) ? order.order_status_events : [];
      const timeline = normalized(current) === "order cancelled"
        ? `<div class="order-cancelled"><strong>Order Cancelled</strong><span>${escapeHtml(formatStamp(events.find(event => normalized(displayStatus(event.status)) === "order cancelled")?.created_at) || "Contact us if you have questions.")}</span></div>`
        : `<ol class="order-progress" aria-label="Order progress">${stages.map((stage, index) => {
          const event = events.find(entry => normalized(displayStatus(entry.status)) === normalized(stage));
          const done = currentIndex >= 0 && index <= currentIndex;
          const when = event ? formatStamp(event.created_at) : "";
          return `<li class="${done ? "complete" : ""} ${index === currentIndex ? "current" : ""}"><span class="progress-dot" aria-hidden="true"></span><span class="progress-copy"><strong>${escapeHtml(stage)}</strong>${when ? `<time>${escapeHtml(when)}</time>` : ""}</span></li>`;
        }).join("")}</ol>`;
      const latestEvent = events.length ? [...events].sort((a,b) => new Date(b.created_at) - new Date(a.created_at))[0] : null;
      const details = lineItems.map(item => `<li><span>${Number(item.quantity) || 0} × ${escapeHtml(item.name || "Item")}${item.color || item.size || item.variant ? `<small class="cart-variant-summary">${[item.color && `Colour: ${item.color}`, item.size && `Size: ${item.size}`, item.variant && `Option: ${item.variant}`].filter(Boolean).map(escapeHtml).join(" · ")}</small>` : ""}</span><strong>${money(Number(item.lineTotal) || (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0))}</strong></li>`).join("");
      const unpaid = order.payment_status !== "paid" && order.payment_status !== "not_required" && !isFinished(current);
      const paymentLine = order.payment_status === "paid" ? '<p class="order-payment-state paid">Payment confirmed</p>' : unpaid ? `<p class="order-payment-state">Payment pending · Shipping included</p><button class="pay-order-button" type="button" data-pay-order="${escapeAttr(order.order_number)}">Pay securely with Paystack</button>` : "";
      return `<details class="order-card"><summary class="order-card-summary"><div class="order-card-head"><strong>${escapeHtml(order.order_number)}</strong><span class="order-status">${escapeHtml(current)}</span></div><p class="order-card-meta">${date} · ${money(order.estimated_total)}</p><p class="order-card-items">${summary || "Order details"}</p><span class="order-expand-label">${tracking ? "View order tracking" : "View order details"} <span aria-hidden="true">＋</span></span></summary><div class="order-card-details"><div class="tracking-heading"><span class="eyebrow">ORDER TRACKING</span><strong>${escapeHtml(current)}</strong></div>${timeline}<div class="tracking-items"><span class="eyebrow">YOUR ITEMS</span><ul>${details}</ul></div><p class="tracking-updated">${latestEvent ? `Last updated ${escapeHtml(formatStamp(latestEvent.created_at))}` : `Placed ${escapeHtml(date)}`}</p>${paymentLine}${canCancel ? `<button class="cancel-order-button" type="button" data-cancel-order="${escapeAttr(order.order_number)}">Cancel this order</button><p class="cancel-order-note">Orders cannot be cancelled after they have shipped.</p>` : ""}</div></details>`;
    }).join("");
  }
  $("#order-history").addEventListener("click", async event => {
    const payButton = event.target.closest("[data-pay-order]");
    if (payButton) {
      event.preventDefault(); event.stopPropagation(); payButton.disabled = true; payButton.textContent = "Opening Paystack…";
      const { data, error } = await supabaseClient.functions.invoke("initialize-paystack-payment", { body: { orderNumber: payButton.dataset.payOrder } });
      if (error || !data?.authorizationUrl) { payButton.disabled = false; payButton.textContent = "Pay securely with Paystack"; $("#orders-status").textContent = data?.error || error?.message || "Payment could not start. Please try again."; return; }
      window.location.assign(data.authorizationUrl); return;
    }
    const button = event.target.closest("[data-cancel-order]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    const orderNumber = button.dataset.cancelOrder;
    const orderStatus = $("#orders-status");
    if (!window.confirm(`Cancel order ${orderNumber}? This cannot be undone.`)) return;
    button.disabled = true;
    button.textContent = "Cancelling…";
    orderStatus.textContent = "";
    try {
      const { data, error } = await supabaseClient.functions.invoke("customer-cancel-order", {
        body: { orderNumber, appsScriptEndpoint: window.TRikonicOrderEndpoint || "" }
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || "We couldn’t cancel this order. Please try again.");
      await loadOrderHistory();
      orderStatus.textContent = "Your order was cancelled, and the order spreadsheet was updated.";
    } catch (error) {
      orderStatus.textContent = error.message || "We couldn’t cancel this order. Please try again.";
      button.disabled = false;
      button.textContent = "Cancel this order";
    }
  });
  function setAuthMode(mode) {
    const signup = mode === "signup";
    const recovery = mode === "recover";
    const updatePassword = mode === "update-password";
    const signIn = mode === "signin";
    if (!updatePassword) passwordRecoveryMode = false;
    const nameField = $("#account-name-field");
    const passwordField = $("#account-password-field");
    if (nameField) nameField.hidden = !signup;
    if (passwordField) passwordField.hidden = recovery;
    const passwordInput = $("#account-form [name=password]");
    passwordInput.required = !recovery;
    passwordInput.autocomplete = updatePassword ? "new-password" : "current-password";
    if (passwordField?.firstChild) passwordField.firstChild.textContent = updatePassword ? "New password" : "Password";
    $("#account-title").innerHTML = signup ? "Create your <em>account.</em>" : recovery ? "Reset your <em>password.</em>" : updatePassword ? "Choose a <em>new password.</em>" : "Welcome to <em>Trikonic.</em>";
    $("#account-intro").textContent = signup ? "Create an account to place orders, keep your bag on this device, and track requests here. If you’ve registered this email before, sign in or use Forgot password? instead." : recovery ? "We will email you a secure link to reset your password." : updatePassword ? "Choose a new password for your Trikonic account." : "Sign in to place order requests and keep track of them here.";
    $("#account-submit").innerHTML = signup ? "Create account <span>↗</span>" : recovery ? "Send reset link <span>↗</span>" : updatePassword ? "Update password <span>↗</span>" : "Sign in <span>↗</span>";
    const recoveryActions = $("#account-recovery-actions");
    if (recoveryActions) recoveryActions.hidden = !signIn;
    $("#account-switch-copy").innerHTML = signup ? 'Already have an account? <button type="button" id="account-switch">Sign in</button>' : signIn ? 'New here? <button type="button" id="account-switch">Create an account</button>' : '<button type="button" id="account-switch">Back to sign in</button>';
    $("#account-form").dataset.mode = mode;
    $("#account-status").textContent = "";
    $("#account-status").classList.remove("account-error");
  }
  const accountPopover = $("#account-popover");
  function setAccountPopover(open) {
    accountPopover.hidden = !open;
    $("#account-open").setAttribute("aria-expanded", String(open));
  }
  $("#account-open").addEventListener("click", () => setAccountPopover(accountPopover.hidden));
  $("#account-menu-auth").addEventListener("click", event => {
    if (authReady && !signedInUser) {
      event.preventDefault();
      showProfile();
    }
    setAccountPopover(false);
  });
  $("#account-menu-history").addEventListener("click", () => { setAccountPopover(false); openAccount("signin", "history"); });
  $("#account-side-track").addEventListener("click", () => selectOrderView("tracking"));
  $("#account-side-history").addEventListener("click", () => selectOrderView("history"));
  document.addEventListener("click", event => { if (!event.target.closest(".account-menu-wrap")) setAccountPopover(false); });
  $("#maintenance-admin-open").addEventListener("click", () => openAccount("signin"));
  $("#footer-track-order")?.addEventListener("click", () => openAccount("signin"));
  $("#home-track-order")?.addEventListener("click", () => openAccount("signin"));
  $("#account-close").addEventListener("click", closeAccount);
  $("#orders-refresh").addEventListener("click", loadOrderHistory);
  accountBackdrop.addEventListener("click", e => { if (e.target === accountBackdrop) closeAccount(); });
  $("#account-switch-copy").addEventListener("click", e => {
    if (e.target.id !== "account-switch") return;
    const mode = $("#account-form").dataset.mode;
    setAuthMode(mode === "signup" ? "signin" : mode === "signin" ? "signup" : "signin");
  });
  $("#account-forgot-password")?.addEventListener("click", () => setAuthMode("recover"));
  async function sendAccountEmail(kind) {
    const status = $("#account-status");
    const button = kind === "recovery" ? $("#account-submit") : $("#account-resend-confirmation");
    const email = String($("#account-form [name=email]").value || "").trim();
    if (!email) { status.textContent = "Enter your email address first."; status.classList.add("account-error"); $("#account-form [name=email]").focus(); return; }
    if (!supabaseClient) { status.textContent = "Account access isn’t configured yet. Please contact us."; status.classList.add("account-error"); return; }
    button.disabled = true;
    status.classList.remove("account-error");
    try {
      const response = kind === "recovery"
        ? await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin })
        : await supabaseClient.auth.resend({ type: "signup", email, options: { emailRedirectTo: window.location.origin } });
      if (response.error) throw response.error;
      status.textContent = kind === "recovery"
        ? "If an account exists for that address, we’ve sent a password reset link. Check your inbox and spam folder."
        : "If that account still needs confirmation, we’ve sent a fresh confirmation link. Check your inbox and spam folder.";
    } catch (error) {
      status.textContent = error.message || "We couldn’t send that email. Wait a minute and try again.";
      status.classList.add("account-error");
    } finally { button.disabled = false; }
  }
  $("#account-resend-confirmation")?.addEventListener("click", () => sendAccountEmail("confirmation"));
  let confirmationPromptShown = false;
  function promptForConfirmedSignIn() {
    if (confirmationPromptShown) return;
    confirmationPromptShown = true;
    openAccount("signin");
    if (confirmedAccount?.email) $("#account-form [name=email]").value = confirmedAccount.email;
    $("#account-status").textContent = "Your email is confirmed. Sign in with that email to continue.";
  }

  $("#account-form").addEventListener("submit", async e => {
    e.preventDefault();
    const status = $("#account-status");
    const submit = $("#account-submit");
    if (!supabaseClient) { status.textContent = "Account access isn’t configured yet. Please contact us."; status.classList.add("account-error"); return; }
    status.classList.remove("account-error");
    submit.disabled = true;
    const fields = new FormData(e.currentTarget);
    const email = String(fields.get("email") || "").trim();
    const password = String(fields.get("password") || "");
    const mode = e.currentTarget.dataset.mode;
    try {
      if (mode === "recover") {
        await sendAccountEmail("recovery");
      } else if (mode === "update-password") {
        const { error } = await supabaseClient.auth.updateUser({ password });
        if (error) throw error;
        passwordRecoveryMode = false;
        signedInUser = (await supabaseClient.auth.getUser()).data.user || signedInUser;
        renderAccountState();
        status.textContent = "Your password has been updated. You’re signed in.";
      } else if (mode === "signup") {
        const fullName = String(fields.get("fullName") || "").trim();
        const { data, error } = await supabaseClient.auth.signUp({ email, password, options: { data: { full_name: fullName }, emailRedirectTo: window.location.origin } });
        if (error) throw error;
        // Supabase may return a success-shaped response for an existing email to
        // avoid account enumeration. An empty identities array marks that case.
        if (Array.isArray(data.user?.identities) && data.user.identities.length === 0) {
          status.textContent = "An account already exists with this email. Please sign in or use Forgot password? to access it.";
          status.classList.add("account-error");
        } else if (data.session) { status.textContent = "Account created. You’re signed in."; }
        else { status.textContent = "We sent a confirmation link for your Trikonic Imports account. Check your inbox and spam folder to activate it."; }
      } else {
        if (confirmationReturn && confirmedAccount?.email && email.toLowerCase() !== confirmedAccount.email.toLowerCase()) {
          throw new Error("Use the email address you just confirmed.");
        }
        const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) throw error;
        if (confirmationReturn && confirmedAccount && data?.user?.id !== confirmedAccount.id) {
          throw new Error("Use the account you just confirmed.");
        }
        if (confirmationReturn && !confirmedAccount && data?.user?.id) {
          // Without the tab marker, only an explicit password sign-in may restore an account.
          clearConfirmationReturn();
          signedInUser = data.user;
        }
        status.textContent = "Signed in.";
        renderAccountState();
        setTimeout(loadOrderHistory, 0);
      }
    } catch (error) {
      status.textContent = error.message || "We couldn’t complete that. Please check your details and try again.";
      if (mode === "signin" && /invalid login credentials/i.test(status.textContent)) status.textContent = "Email or password didn’t match. Check your details, or use Forgot password? to reset it.";
      if (mode === "signup" && /already (?:been )?registered|already exists|user_exists|user_already_exists/i.test(`${error.code || ""} ${error.message || ""}`)) status.textContent = "This email may already have an account. Sign in or use Forgot password? to get back in.";
      status.classList.add("account-error");
    } finally { submit.disabled = false; }
  });
  async function signOut(status) {
    if (!supabaseClient) return;
    const { error } = await supabaseClient.auth.signOut();
    if (error) status.textContent = "Could not sign out. Please try again.";
    else { clearConfirmationReturn(); signedInUser = null; renderAccountState(); setAuthMode("signin"); }
  }
  $("#account-signout").addEventListener("click", () => signOut($("#orders-status")));
  if (supabaseClient) {
    supabaseClient.auth.onAuthStateChange((event, session) => {
      authReady = true;
      if (!matchesConfirmedAccount(session)) {
        signedInUser = null;
        renderAccountState();
        promptForConfirmedSignIn();
        return;
      }
      signedInUser = session?.user || null;
      if (event === "PASSWORD_RECOVERY") {
        passwordRecoveryMode = true;
        renderAccountState();
        openAccount("update-password");
      }
      renderAccountState();
      renderMaintenanceMode();
      if (signedInUser && (accountBackdrop.classList.contains("show") || paymentReturned)) setTimeout(loadOrderHistory, 0);
      if (signedInUser && resumeCheckoutAfterAuth) {
        resumeCheckoutAfterAuth = false;
        closeAccount();
        openCheckout();
      }
    });
  }
  renderAccountState(); setAuthMode("signup");
  loadMaintenanceMode();
  if (supabaseClient) {
    supabaseClient.channel("storefront-maintenance")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "site_settings" }, loadMaintenanceMode)
      .subscribe(status => { if (status === "SUBSCRIBED") loadMaintenanceMode(); });
    setInterval(() => { if (!document.hidden) loadMaintenanceMode(); }, 15000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        renderMaintenanceMode();
        loadMaintenanceMode();
      }
    });
  }
  document.addEventListener("keydown", e => { if (e.key === "Escape") { setMobileNav(false); closeModal(); closeAccount(); closeVariantPicker(); closeProductDetail(); closeContactForm(); setAccountPopover(false); } });
  $("#year").textContent = new Date().getFullYear();

  const contactBackdrop = $("#contact-form-backdrop");
  function openContactForm() {
    if (!contactBackdrop) return;
    $("#contact-form-view").hidden = false;
    $("#contact-form-success").hidden = true;
    contactBackdrop.classList.add("show");
    contactBackdrop.setAttribute("aria-hidden", "false");
    document.body.classList.add("no-scroll");
    setTimeout(() => $("#contact-inquiry-form [name='name']")?.focus(), 0);
  }
  function closeContactForm() {
    if (!contactBackdrop) return;
    contactBackdrop.classList.remove("show");
    contactBackdrop.setAttribute("aria-hidden", "true");
    document.body.classList.remove("no-scroll");
  }
  if (contactBackdrop) {
    $("#contact-form-open").addEventListener("click", openContactForm);
    $("#contact-form-close").addEventListener("click", closeContactForm);
    $("#contact-form-done").addEventListener("click", closeContactForm);
    contactBackdrop.addEventListener("click", event => { if (event.target === contactBackdrop) closeContactForm(); });
    const contactMessage = $("#contact-inquiry-form [name='message']");
    contactMessage.addEventListener("input", () => { $("#contact-message-count").textContent = `${contactMessage.value.length}/500 characters`; });
    const contactSubjects = new Map([
      ["general", "General enquiry"],
      ["order", "Order help"],
      ["account", "Account support"]
    ]);
    const contactSubject = $("#contact-inquiry-form [name='subject']");
    function openContactTopic(topic) {
      const subject = contactSubjects.get(topic);
      if (subject && !contactBackdrop.classList.contains("show")) contactSubject.value = subject;
      openContactForm();
    }
    document.querySelectorAll("[data-contact-topic]").forEach(link => {
      link.addEventListener("click", event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openContactTopic(link.dataset.contactTopic);
      });
    });
    if (location.hash === "#contact-form") {
      openContactTopic(new URLSearchParams(location.search).get("topic"));
    }
    $("#contact-inquiry-form").addEventListener("submit", async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const status = $("#contact-form-status");
      const submit = $("#contact-form-submit");
      if (!supabaseClient) { status.textContent = "We can’t send your message right now. Please email trikonicimports@gmail.com or contact us on WhatsApp."; status.classList.add("account-error"); return; }
      const values = new FormData(form);
      submit.disabled = true;
      submit.innerHTML = "Sending…";
      status.textContent = "";
      status.classList.remove("account-error");
      try {
        const { error } = await supabaseClient.functions.invoke("contact-message", { body: {
          name: values.get("name"), email: values.get("email"), phone: values.get("phone"),
          subject: values.get("subject"), message: values.get("message"), website: values.get("website")
        } });
        if (error) throw error;
        form.reset();
        $("#contact-message-count").textContent = "0/500 characters";
        $("#contact-form-view").hidden = true;
        $("#contact-form-success").hidden = false;
      } catch (_) {
        status.textContent = "Your message couldn’t be sent just now. Please try again, or email trikonicimports@gmail.com.";
        status.classList.add("account-error");
      } finally {
        submit.disabled = false;
        submit.innerHTML = 'Send Message <span>↗</span>';
      }
    });
  }

  $("#order-form").addEventListener("submit", async e => {
    e.preventDefault();
    const status = $("#form-status"); const submit = $(".submit-order");
    if (storefrontIsClosed() && !isStoreAdmin()) { closeModal(); renderMaintenanceMode(); return; }
    if (!signedInUser) { closeModal(); openAccount("signup"); $("#account-status").textContent = "Create an account or sign in first so you can place and track this order."; return; }
    if (!supabaseClient) { status.textContent = "Order tracking is temporarily unavailable. Please try again later."; return; }
    const form = new FormData(e.currentTarget);
    const keys = selectedCartKeys();
    const items = cartOrderItems(keys);
    if (!items.length || items.length !== keys.length) {
      status.textContent = "Review your cart and select available items before continuing.";
      return;
    }
    const { shipping, total } = orderTotals(items);
    const order = { orderId: `TRK-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`, createdAt: new Date().toISOString(), customer: { name: form.get("name"), contact: form.get("contact"), location: form.get("location"), notes: form.get("notes") }, items, shippingTotal: items.some(item => item.shippingTotal != null) ? shipping : null, estimatedTotal: total, currency: "GHS" };
    const endpoint = window.TRikonicOrderEndpoint || "";
    submit.disabled = true; submit.textContent = "Sending…"; status.textContent = "";
    try {
      const { data: created, error: saveError } = await supabaseClient.functions.invoke("create-order", { body: {
        orderId: order.orderId, customer: order.customer, expectedAmount: Math.round(total * 100),
        items: items.map(item => ({ id: item.id, color: item.color, size: item.size, variant: item.variant, quantity: item.quantity, image: item.image }))
      } });
      if (saveError || !created?.order) {
        let message = created?.error || saveError?.message;
        if (saveError?.context instanceof Response) {
          const details = await saveError.context.json().catch(() => ({})); message = details.error || message;
        }
        throw new Error(message || "Could not save your order. Please try again.");
      }
      Object.assign(order, created.order);
      savedReceiptOrder = order;
      $("#success-order-id").textContent = `Order ID: ${order.orderId}`;
      renderCheckoutReceipt(order.items, "#success-receipt-items", "#success-receipt-total");
      let sheetQueued = true;
      if (endpoint) {
        // Apps Script ContentService redirects its response to googleusercontent.com,
        // which can make a cross-origin fetch look like a failure after the row was
        // written. sendBeacon queues the same JSON POST without needing to read that
        // cross-origin response. Apps Script still receives it as e.postData.contents.
        sheetQueued = navigator.sendBeacon(endpoint, new Blob([JSON.stringify(order)], { type: "text/plain;charset=utf-8" }));
      }
      $("#success-message").textContent = sheetQueued ? "Your order is saved. Opening secure Paystack payment now. We will email your tracking number after payment; SMS is sent when notifications are enabled." : "Your order is saved in your account, but the order sheet could not be reached. Opening secure Paystack payment now; you can still track it in your account.";
      $("#checkout-form-view").hidden = true; $("#checkout-success-view").hidden = false;
      keys.forEach(key => cart.delete(key)); saveCart(); renderCart(); $("#order-form").reset();
      setTimeout(loadOrderHistory, 0);
      await startPaystackPayment();
    } catch (err) { status.textContent = err.message || "We couldn’t save that just now. Please try again."; }
    finally { submit.disabled = false; submit.innerHTML = 'Continue to payment <span>↗</span>'; }
  });
  renderCategories(); renderProducts(); renderCart();
  // Informational pages keep the shared app shell for account/cart controls, but
  // don't need a catalog request. Avoid an Apps Script round trip on those pages.
  if (cartPage || (grid && !grid.closest(".runtime-catalog"))) loadProductsFromSheet();
})();
