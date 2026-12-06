// The photobook editor page. Talks to src/editor/server.ts; every change is one
// POST /api/edit and the answer is the whole new state, so the page never
// guesses what the book looks like.
const $ = (id) => document.getElementById(id);
let state = null;
let selected = null; // file of the clicked photo
let swapping = false;

const money = (minor, currency) =>
  new Intl.NumberFormat("de-CH", { style: "currency", currency }).format(minor / 100);
const photoUrl = (file) => `/photo?f=${encodeURIComponent(file)}`;

function showError(text) {
  const el = $("error");
  el.textContent = text;
  el.hidden = false;
  setTimeout(() => (el.hidden = true), 5000);
}

async function call(url, body) {
  const res = await fetch(url, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The editor answered ${res.status}`);
  return data;
}

async function edit(op) {
  $("saved").textContent = "Saving…";
  try {
    state = await call("/api/edit", op);
    loadOrder().catch(() => {}); // an edit makes the last check stale
    $("saved").textContent = "Saved";
    render(true);
  } catch (error) {
    $("saved").textContent = "";
    showError(error.message);
  }
}

function chapterOf(file) {
  return state.chapters.find((c) => c.photos.some((p) => p.file === file));
}

function renderPrice() {
  const p = state.price;
  const el = $("price");
  el.className = "price";
  if (p.state === "ok") {
    // Gelato's quote has no VAT and no surcharges; the free test's bill (order panel) is the full price.
    el.textContent = `${money(p.totalMinor, p.currency)} + VAT${p.stale ? " (last known)" : ""}`;
    el.title = `Print ${money(p.printMinor, p.currency)} + postage ${money(p.shipMinor, p.currency)} to ${p.country}, without VAT and surcharges` + (p.days ? `, ${p.days[0]}–${p.days[1]} days` : "");
  } else {
    el.classList.add("off");
    el.textContent = { no_key: "Price: Gelato key missing", unavailable: "Price: Gelato not reachable", unknown_country: `Price: unknown country ${p.country}`, unknown_product: "Price: size not printable" }[p.state] || "No price";
    el.title = "";
  }
}

function renderPhotoCard() {
  const card = $("photo-card");
  const chapter = selected && chapterOf(selected);
  if (!chapter) {
    card.hidden = true;
    selected = null;
    return;
  }
  const photo = chapter.photos.find((p) => p.file === selected);
  card.hidden = false;
  $("photo-img").src = photoUrl(selected);
  $("photo-caption").value = photo.caption;
  $("photo-chapter").innerHTML = state.chapters.map((c) => `<option value="${c.key}">${escapeHtml(c.title || c.key)}</option>`).join("");
  $("photo-chapter").value = chapter.key;
  const i = chapter.photos.findIndex((p) => p.file === selected);
  $("photo-earlier").disabled = i <= 0;
  $("photo-later").disabled = i >= chapter.photos.length - 1;
  $("swap-hint").hidden = !swapping;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function render(reloadPages) {
  const sizeName = state.sizes.find((s) => s.id === state.options.size)?.name ?? state.options.size;
  document.title = `${state.book.title} · Photobook`;
  $("title").textContent = state.book.title;
  $("facts").textContent = `${state.pages} pages · ${sizeName} · ${state.options.cover === "hard" ? "hardcover" : "softcover"}`;
  $("pages").textContent = `${state.photos} photos on ${state.pages} pages${state.volumes > 1 ? ` in ${state.volumes} volumes` : ""}.`;
  for (const [id, value] of [["book-title", state.book.title], ["book-subtitle", state.book.subtitle], ["book-country", state.price.country]]) {
    if (document.activeElement !== $(id)) $(id).value = value;
  }
  $("book-size").innerHTML = state.sizes.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("");
  $("book-size").value = state.options.size;
  const covers = state.sizes.find((s) => s.id === state.options.size)?.covers ?? [];
  for (const option of $("book-cover").options) option.disabled = !covers.includes(option.value);
  $("book-cover").value = state.options.cover;
  renderPrice();

  $("chapters").innerHTML = state.chapters
    .map((c) => `<li><input data-key="${c.key}" value="${escapeHtml(c.title)}" aria-label="Chapter title"><div class="place">${escapeHtml(c.place || c.key)} · ${c.photos.length} photos</div></li>`)
    .join("");

  $("left-count").textContent = `(${state.leftOut.length})`;
  $("left").innerHTML = state.leftOut
    .map((p) => `<button type="button" data-file="${escapeHtml(p.file)}" title="${escapeHtml(p.file)} (${escapeHtml(p.why)})"><img loading="lazy" src="${photoUrl(p.file)}" alt=""><span>${escapeHtml(p.why)}</span></button>`)
    .join("");

  $("warnings").innerHTML = state.warnings.slice(0, 8).map((w) => `<li>${escapeHtml(w)}</li>`).join("");
  renderPhotoCard();
  if (reloadPages) reloadBook();
}

function reloadBook() {
  const frame = $("book");
  const y = frame.contentWindow?.scrollY ?? 0;
  frame.onload = () => {
    frame.contentWindow.scrollTo(0, y);
    for (const img of frame.contentDocument.querySelectorAll("img")) {
      const file = new URL(img.src).searchParams.get("f");
      if (!file) continue;
      img.style.cursor = "pointer";
      if (file === selected) img.style.outline = "3px solid #d63a2f";
      img.addEventListener("click", () => {
        selected = file;
        swapping = false;
        renderPhotoCard();
        for (const other of frame.contentDocument.querySelectorAll("img")) other.style.outline = "";
        img.style.outline = "3px solid #d63a2f";
      });
    }
  };
  frame.src = `/preview?v=${Date.now()}`;
}

// --- wiring -----------------------------------------------------------------

const onCommit = (id, make) => $(id).addEventListener("change", () => edit(make($(id).value)));
onCommit("book-title", (title) => ({ op: "title", title }));
onCommit("book-subtitle", (subtitle) => ({ op: "subtitle", subtitle }));
onCommit("book-size", (size) => ({ op: "size", size }));
onCommit("book-cover", (cover) => ({ op: "cover", cover }));
onCommit("book-country", (country) => ({ op: "country", country }));
onCommit("photo-caption", (caption) => ({ op: "caption", file: selected, caption }));
onCommit("photo-chapter", (chapter) => ({ op: "move", file: selected, chapter }));

$("chapters").addEventListener("change", (e) => {
  if (e.target.dataset.key) edit({ op: "chapter-title", key: e.target.dataset.key, title: e.target.value });
});

function shift(by) {
  const chapter = chapterOf(selected);
  const files = chapter.photos.map((p) => p.file);
  const i = files.indexOf(selected);
  const target = i + by;
  if (target < 0 || target >= files.length) return;
  // "before" names the photo it lands in front of; moving later means in front of the one after next.
  const before = by < 0 ? files[target] : files[target + 1];
  edit({ op: "move", file: selected, chapter: chapter.key, ...(before ? { before } : {}) });
}
$("photo-earlier").addEventListener("click", () => shift(-1));
$("photo-later").addEventListener("click", () => shift(1));
$("photo-remove").addEventListener("click", () => {
  const file = selected;
  selected = null;
  edit({ op: "remove", file });
});
$("photo-swap").addEventListener("click", () => {
  swapping = !swapping;
  $("swap-hint").hidden = !swapping;
});

$("left").addEventListener("click", (e) => {
  const button = e.target.closest("button[data-file]");
  if (!button) return;
  const file = button.dataset.file;
  if (swapping && selected) {
    const old = selected;
    selected = file;
    swapping = false;
    edit({ op: "swap", file: old, with: file });
  } else {
    const chapter = selected ? chapterOf(selected)?.key : undefined;
    edit({ op: "bring-back", file, ...(chapter ? { chapter } : {}) });
  }
});

$("ask-send").addEventListener("click", async () => {
  const text = $("ask").value.trim();
  if (!text) return;
  try {
    const answer = await call("/api/ask", { text });
    $("ask").value = "";
    $("ask-done").textContent = answer.sent ? "Sent. Claude picks it up and changes the book." : "Saved for Claude's next run.";
  } catch (error) {
    showError(error.message);
  }
});

$("proof").addEventListener("click", async () => {
  $("proof").disabled = true;
  $("proof").textContent = "Building…";
  try {
    const answer = await call("/api/proof", {});
    window.open(answer.file, "_blank", "noopener");
  } catch (error) {
    showError(error.message);
  } finally {
    $("proof").disabled = false;
    $("proof").textContent = "Proof PDF";
  }
});

call("/api/state")
  .then((s) => {
    state = s;
    render(true);
  })
  .catch((error) => showError(error.message));

// ---------------------------------------------------------------------------
// Ordering: 1 check and price, 2 the free Gelato test, 3 the real order. Only
// the owner's own press on step 3 orders; the server checks every lock again.
// ---------------------------------------------------------------------------
let order = null;

/** Why step 3 is locked, in the owner's words rather than the server's. */
function lockReason(blocked) {
  if (/prepare the order first/.test(blocked)) return "Press Check and price first.";
  if (/no draft order yet/.test(blocked)) return "Send the free test first; the order unlocks when Gelato has taken it.";
  if (/changed since/.test(blocked)) return "The book changed since the check: press Check and price again, then send the free test again.";
  if (/real orders are off/.test(blocked)) return "Real orders are switched off on this Mac. Say on the ticket if they should be switched on, with a price limit.";
  if (/no price limit/.test(blocked)) return "No price limit is set yet. Say on the ticket which limit you want.";
  if (/over the limit/.test(blocked)) return `The ${blocked.replace(/^the /, "")}. Raise the limit on the ticket, or make the book smaller.`;
  if (/already ordered/.test(blocked)) return `This book is ${blocked}.`;
  if (/full price/.test(blocked)) return "Gelato's full price with VAT is not known for this test yet: send the free test again.";
  return blocked;
}

function renderOrder() {
  if (!order) return;
  const c = order.checked;
  const price = c && c.price ? money(c.price.totalMinor, c.price.currency) : null;
  $("o-check").textContent = !c
    ? "not checked yet"
    : c.stale
      ? "the book changed since the check: check again"
      : `${c.ok ? "passed" : "did not pass"} · ${c.pages} pages · ${c.size}, ${c.cover} cover${price ? ` · about ${price} without VAT` : ""}`;
  const bill = order.draft && order.draft.bill;
  const total = bill ? money(bill.totalMinor, bill.currency) : null;
  $("o-draft").textContent = order.draft
    ? `Gelato took the test (${order.draft.at.slice(0, 16).replace("T", " ")})${total ? ` · Gelato's bill: ${total} incl. VAT` : ""}`
    : "not sent yet";
  $("order-draft").disabled = !c || !c.ok || c.stale || Boolean(order.real);
  $("o-to").textContent = order.address ? `Delivered to ${order.address}` : "No delivery address on the Mac yet.";
  $("o-real").textContent = order.real ? `ordered (Gelato ${order.real.ref.slice(0, 8)}…, ${order.real.at.slice(0, 10)})` : "";
  // The price to confirm is Gelato's own bill for the test (VAT and surcharges included).
  const expected = bill ? (bill.totalMinor / 100).toFixed(2) : "";
  $("order-confirm").placeholder = expected;
  $("order-confirm").disabled = Boolean(order.blocked);
  $("order-real").textContent = total ? `Order 1 book for ${total}` : "Order";
  $("order-real").disabled = Boolean(order.blocked) || $("order-confirm").value.trim() !== expected;
  $("order-draft").textContent = order.draft ? "Send the free test again" : "Send the free test";
  $("o-blocked").textContent = order.blocked ? `Locked. ${lockReason(order.blocked)}` : `Type ${expected} above to unlock the button.`;
}

async function loadOrder() {
  order = await call("/api/order");
  renderOrder();
}

async function orderStep(button, url, busy, body) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busy;
  try {
    order = await call(url, body ?? {});
  } catch (error) {
    showError(error.message);
  } finally {
    button.textContent = label;
    renderOrder();
  }
}

$("order-check").addEventListener("click", () => orderStep($("order-check"), "/api/order/check", "Checking… (about a minute)"));
$("order-draft").addEventListener("click", () => orderStep($("order-draft"), "/api/order/draft", "Sending…"));
$("order-confirm").addEventListener("input", renderOrder);
$("order-real").addEventListener("click", () => {
  const price = $("order-real").textContent.replace("Order 1 book for ", "");
  if (!window.confirm(`Order 1 printed book for ${price}, delivered to ${order.address}? This is a real order and costs money.`)) return;
  orderStep($("order-real"), "/api/order/real", "Ordering…", { confirm: $("order-confirm").value.trim() });
});
loadOrder().catch((error) => showError(error.message));

