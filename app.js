/* Digital closet. Plain JS, no build step.
   closet.json = the committed closet. Everything you tap is saved in this
   browser (localStorage) on top of it; photos added in the app go in IndexedDB. */
"use strict";

const CATEGORIES = ["tops", "sweaters", "bottoms", "outerwear", "shoes", "accessories"];
const COLORS = { black: "#161616", grey: "#8d8d8d", white: "#ffffff", cream: "#ece4d2", brown: "#6f4a35", khaki: "#b5a27c", green: "#4d6b45", blue: "#5b7fa8", navy: "#1e2a4d", red: "#b3202c", pink: "#e3b1b4", purple: "#6d4b8c", yellow: "#e0b83a", orange: "#d9742b", multi: "conic-gradient(#b3202c,#e0b83a,#4d6b45,#5b7fa8,#b3202c)" };
const STATUS = { prague: "Prague", trip: "Trip", home: "Home" };
const DEFAULT = "prague";
const SLOTS = [["outerwear", ["outerwear"]], ["top", ["tops", "sweaters"]], ["bottom", ["bottoms"]], ["shoes", ["shoes"]]];
const KEY = "digital-closet-v2", OLD_KEY = "digital-closet-v1";

/* View-only until the owner's password is entered (owner.json holds a salted hash of it,
   made by set_password.py). This hides the editing buttons. It isn't what protects the
   closet: every device only ever changes its own copy. */
const OWNER_KEY = "digital-closet-owner";
const stored = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
let owner = null, editing = false;
const VIEW_ACTIONS = new Set(["close", "item", "f-status", "f-cat", "f-color", "clear", "pv", "lf", "slot", "outfit", "edit-mode"]);

/* ---------- small helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : "";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const clone = o => JSON.parse(JSON.stringify(o));
const kebab = s => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
const newId = (name, taken) => { const b = kebab(name); let id = b, n = 2; while (taken.has(id)) id = `${b}-${n++}`; return id; };
const fmtDate = d => { const [y, m, day] = d.split("-").map(Number); return new Date(y, m - 1, day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
const tripName = t => t.date ? `Trip, ${fmtDate(t.date)}` : "Trip";
const catRank = c => { const i = CATEGORIES.indexOf(c); return i < 0 ? 99 : i; };
const byCat = list => {
  const m = new Map();
  [...list].sort((a, b) => catRank(a.category) - catRank(b.category)).forEach(i => { if (!m.has(i.category)) m.set(i.category, []); m.get(i.category).push(i); });
  return [...m];
};

/* ---------- photos added in the app (IndexedDB) ---------- */
const photos = {};
const db = {
  open() { return this.p ??= new Promise((ok, no) => { const r = indexedDB.open("digital-closet", 1); r.onupgradeneeded = () => r.result.createObjectStore("photos"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); },
  async run(mode, fn) { const d = await this.open(); return new Promise((ok, no) => { const t = d.transaction("photos", mode), r = fn(t.objectStore("photos")); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error); }); },
  async load() { const keys = await this.run("readonly", s => s.getAllKeys()), vals = await this.run("readonly", s => s.getAll()); keys.forEach((k, i) => photos[k] = vals[i]); },
  async put(id, url) { await this.run("readwrite", s => s.put(url, id)); photos[id] = url; }
};

/* ---------- state ---------- */
let repo = { items: [], trips: [], outfits: [] };
let S;                       // saved state
let items = [];              // merged list used by every view
const ui = { cat: "", color: "", status: "", q: "", prague: "with", look: {}, lookFrom: "all", lookName: "" };

function freshState() {
  return { v: 2, status: {}, edits: {}, added: [], removed: [], trips: cleanTrips(repo.trips), outfits: clone(repo.outfits || []) };
}
/* A trip is { id, date, done, list: [{ id, have }] }. At most one is open.
   Reads the older format too: named trips, and the Prague packing list, which is gone now. */
function cleanTrips(trips) {
  let open = false;
  return clone(trips || []).filter(t => t.type !== "base").map(t => {
    const done = !!(t.done ?? t.returned) || open;
    open ||= !done;
    return { id: t.id, date: t.date || t.start || "", done, list: t.list.map(e => ({ id: e.id, have: !!e.have })) };
  });
}
function loadState() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 2) return { ...freshState(), ...s }; } catch (e) { /* unreadable: start from closet.json */ }
  const n = freshState();
  try { // keep what was added in the first version; locations start over in Prague
    const o = JSON.parse(localStorage.getItem(OLD_KEY));
    if (o) for (const k of ["edits", "added", "removed", "outfits"]) if (o[k]) n[k] = o[k];
  } catch (e) { /* nothing to keep */ }
  return n;
}
let saveWarned = false;
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { if (!saveWarned) { saveWarned = true; toast("This browser isn't saving changes. Export a backup before you close."); } }
}
function merge() {
  const committed = new Set(repo.items.map(i => i.id));
  S.added = S.added.filter(i => !committed.has(i.id));   // it has since been committed to the repo
  items = [...repo.items, ...S.added].filter(i => !S.removed.includes(i.id)).map(i => {
    const st = S.status[i.id] || {};
    return { notes: "", color: "", ...i, ...(S.edits[i.id] || {}), status: st.status || i.status || DEFAULT, laundry: st.laundry ?? !!i.laundry, from: st.from ?? i.from ?? null };
  });
  // the open trip's list is the truth about what is on a trip
  const t = cur(), on = new Set(t ? t.list.map(e => e.id) : []);
  items.forEach(i => { if (on.has(i.id) !== (i.status === "trip")) i.status = on.has(i.id) ? "trip" : i.from || DEFAULT; });
}
const item = id => items.find(i => i.id === id);
const cur = () => S.trips.find(t => !t.done);
const entry = id => cur()?.list.find(e => e.id === id);
const setSt = (id, patch) => { const i = item(id); S.status[id] = { status: i.status, laundry: i.laundry, from: i.from, ...patch }; Object.assign(i, S.status[id]); };

/* The one place a location changes, so the trip list always matches. */
function moveTo(id, where) {
  const i = item(id);
  if (where === "trip") {
    if (entry(id)) return;
    if (!cur()) S.trips.push({ id: newId("trip", new Set(S.trips.map(t => t.id))), date: "", done: false, list: [] });
    cur().list.push({ id, have: false });
    return setSt(id, { status: "trip", from: i.status });
  }
  const t = cur();
  if (t) t.list = t.list.filter(e => e.id !== id);
  setSt(id, { status: where, from: null });
}
function endTrip() {
  const t = cur();
  t.list.forEach(e => item(e.id) && setSt(e.id, { status: item(e.id).from || DEFAULT, from: null }));
  t.done = true;   // the list stays as a record of what went
}

/* Every change goes through here: snapshot, change, save, redraw, offer undo. */
function change(msg, fn) {
  const before = JSON.stringify(S);
  fn(); save(); merge(); render();
  if (msg) toast(msg, () => { S = JSON.parse(before); save(); merge(); render(); if (sheet.open && sheet.redraw) sheet.redraw(); });
}

/* ---------- toast + sheet ---------- */
const sheet = $("#sheet"), toastEl = $("#toast");
let toastTimer;
function toast(msg, undo) {
  (sheet.open ? sheet : document.body).append(toastEl);
  toastEl.innerHTML = `<span>${esc(msg)}</span>${undo ? "<button>Undo</button>" : ""}`;
  toastEl.hidden = false;
  if (undo) $("button", toastEl).onclick = e => { e.stopPropagation(); toastEl.hidden = true; undo(); };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.hidden = true, 5000);
}
function openSheet(title, body, redraw) {
  $("#sheet-body").innerHTML = `<div class="sh"><h2 id="sheet-title">${esc(title)}</h2><button class="x" data-act="close" aria-label="Close">×</button></div>${body}`;
  sheet.redraw = redraw || null;
  if (!sheet.open) { sheet.showModal(); sheet.scrollTop = 0; }
}
const closeSheet = () => sheet.open && sheet.close();
sheet.addEventListener("close", () => { document.body.append(toastEl); sheet.redraw = null; });
sheet.addEventListener("click", e => { if (e.target === sheet) closeSheet(); });

/* ---------- shared markup ---------- */
const src = i => photos[i.id] || i.image;
const img = i => i.image || photos[i.id]
  ? `<img src="${esc(src(i))}" alt="${esc(i.name)}" loading="lazy" decoding="async" data-img><span class="noimg" hidden>${esc(i.name)}</span>`
  : `<span class="noimg">${esc(i.name)}</span>`;
document.addEventListener("error", e => { if (e.target.matches?.("[data-img]")) { e.target.hidden = true; e.target.nextElementSibling.hidden = false; } }, true);

const badge = i => {
  return `<span class="badges"><span class="badge ${i.status}" data-s="${i.status}">${STATUS[i.status]}</span>${i.laundry ? '<span class="badge" data-s="laundry">Wash</span>' : ""}</span>`;
};
const seg = i => !editing ? "" : `<div class="seg" role="group" aria-label="Where is ${esc(i.name)}?">${[...Object.entries(STATUS), ["laundry", "Wash"]].map(([k, l]) =>
  `<button data-act="status" data-id="${esc(i.id)}" data-s="${k}" aria-pressed="${k === "laundry" ? i.laundry : i.status === k}">${l}</button>`).join("")}</div>`;
const card = i => `<article class="card">
  <button class="pic" data-act="item" data-id="${esc(i.id)}" aria-label="Open ${esc(i.name)}">${img(i)}${badge(i)}</button>
  <h3>${esc(i.name)}</h3><p>${esc(cap(i.category))}${i.color ? ` · ${esc(cap(i.color))}` : ""}</p>${seg(i)}</article>`;
const grid = list => `<div class="grid">${list.map(card).join("")}</div>`;
const grouped = list => byCat(list).map(([c, l]) => `<div class="group"><h2>${esc(cap(c))}</h2><span class="soft num">${l.length}</span></div>${grid(l)}`).join("");

/* ---------- views ---------- */
function viewCloset() {
  const n = k => items.filter(i => k === "laundry" ? i.laundry : i.status === k).length;
  const cats = [...new Set(items.map(i => i.category))].sort((a, b) => catRank(a) - catRank(b));
  const cols = [...new Set(items.map(i => i.color).filter(Boolean))].sort((a, b) => Object.keys(COLORS).indexOf(a) - Object.keys(COLORS).indexOf(b));
  return `<h1 class="sr">Closet</h1>
  <div class="where" role="group" aria-label="Filter by location">${[...Object.entries(STATUS), ["laundry", "Wash"]].map(([k, l]) =>
    `<button data-act="f-status" data-v="${k}" data-s="${k}" aria-pressed="${ui.status === k}"><b class="num">${n(k)}</b><span>${l}</span></button>`).join("")}</div>
  <div class="tools"><div class="search"><input id="q" type="search" placeholder="Search ${items.length} items" aria-label="Search by name" value="${esc(ui.q)}" autocomplete="off">${editing ? '<button class="link" data-act="add-item">Add item</button>' : ""}</div>
  <div class="row" role="group" aria-label="Category">${["", ...cats].map(c => `<button data-act="f-cat" data-v="${esc(c)}" aria-pressed="${ui.cat === c}">${esc(c ? cap(c) : "All")}</button>`).join("")}</div>
  <div class="row" role="group" aria-label="Color">${cols.map(c => `<button data-act="f-color" data-v="${esc(c)}" aria-pressed="${ui.color === c}"><i class="dot" style="background:${COLORS[c] || "#ddd"}"></i>${esc(cap(c))}</button>`).join("")}</div></div>
  <div id="results">${results()}</div>`;
}
function results() {
  const q = ui.q.trim().toLowerCase();
  const list = items.filter(i => (!ui.cat || i.category === ui.cat) && (!ui.color || i.color === ui.color) && (!ui.status || (ui.status === "laundry" ? i.laundry : i.status === ui.status)) && (!q || i.name.toLowerCase().includes(q)));
  if (list.length) return grid(list);
  if (!items.length) return `<div class="empty"><p>Your closet is empty. Add an item here, or add entries to closet.json.</p></div>`;
  return `<div class="empty"><p>Nothing matches these filters.</p><button class="btn alt" data-act="clear">Clear filters</button></div>`;
}
function viewPrague() {
  const here = items.filter(i => i.status === "prague"), home = items.filter(i => i.status === "home"), away = items.filter(i => i.status === "trip");
  const w = ui.prague === "with", list = w ? here : home;
  return `<div class="head"><h1>${w ? "In Prague" : "Left at home"}</h1><p class="soft">${plural(list.length, "piece")}${w && away.length ? `, plus ${away.length} on a trip` : ""}</p></div>
  <div class="switch" role="group" aria-label="Show"><button data-act="pv" data-v="with" aria-pressed="${w}">In Prague (${here.length})</button><button data-act="pv" data-v="home" aria-pressed="${!w}">At home (${home.length})</button></div>
  <div style="height:12px"></div>
  ${list.length ? grouped(list) : `<div class="empty"><p>${w ? "Nothing is in Prague right now." : `Nothing is marked as left at home.${editing ? " Tap Home on a piece to move it here." : ""}`}</p></div>`}
  ${w && away.length ? `<div class="group"><h2>On a trip</h2><span class="soft num">${away.length}</span></div>${grid(away)}` : ""}`;
}
const known = t => t.list.filter(e => item(e.id));
function viewTrip() {
  const t = cur(), l = t ? known(t) : [], have = l.filter(e => e.have).length, left = l.length - have;
  const past = S.trips.filter(x => x.done && known(x).length).reverse();
  const line = i => `<div class="line"><label><input type="checkbox" data-act="have" data-id="${esc(i.id)}" ${entry(i.id).have ? "checked" : ""}><span class="thumb">${img(i)}</span><span class="what"><span class="nm">${esc(i.name)}</span>${i.laundry ? "<small>Needs washing</small>" : ""}</span></label><button class="x" data-act="off-trip" data-id="${esc(i.id)}" aria-label="Take ${esc(i.name)} off the trip">×</button></div>`;
  const now = !l.length
    ? `<div class="head"><h1>Trip</h1></div><div class="empty" style="padding-top:8px"><p>Tap Trip on each piece you're taking. It all shows up here, ready to check off when you pack up to leave.</p><button class="btn" data-act="pick">Choose clothes</button></div>`
    : `<div class="head"><h1>Trip</h1><label class="when"><span>Leaving</span><input type="date" id="trip-date" value="${esc(t.date)}"></label>
      <p class="num"><b>${have} of ${l.length}</b> checked${left ? "" : ". You have everything."}</p><div class="bar"><i style="width:${have / l.length * 100}%"></i></div></div>
    <div class="counts num">${byCat(l.map(e => item(e.id))).map(([c, x]) => `<span><b>${x.length}</b> ${esc(x.length === 1 ? c.replace(/s$/, "") : c)}</span>`).join("")}</div>
    <div class="head actions" style="flex-direction:row;padding-top:0"><button class="btn" data-act="end">Back in Prague</button><button class="btn alt" data-act="pick">Add clothes</button>${have ? `<button class="link" data-act="uncheck">Uncheck all</button>` : ""}</div>
    ${byCat(l.map(e => item(e.id))).map(([c, x]) => `<div class="group" style="padding-bottom:10px"><h2>${esc(cap(c))}</h2><span class="soft num">${x.filter(i => entry(i.id).have).length}/${x.length}</span></div>${x.map(line).join("")}`).join("")}`;
  return `<div class="narrow">${now}${past.length ? `<div class="head"><h2>Past trips</h2></div>${past.map(p => `<button class="triprow" data-act="past" data-id="${esc(p.id)}"><h2>${esc(tripName(p))}</h2><span class="soft num">${plural(known(p).length, "piece")}</span></button>`).join("")}` : ""}</div>`;
}
const slotItems = cats => items.filter(i => cats.includes(i.category) && (ui.lookFrom === "all" || i.status === "prague"));
function viewOutfits() {
  const slots = SLOTS.map(([k, cats]) => {
    const l = slotItems(cats), i0 = () => l.find(x => x.id === ui.look[k]);
    if (!(k in ui.look) && (k === "top" || k === "bottom") && l.length) ui.look[k] = l[0].id;   // never open on an empty page
    if (!l.length) return `<div class="slot none"><span></span><div class="mid"><div class="pic">No ${k === "shoes" ? k : k + "s"} ${ui.lookFrom === "all" ? "in your closet" : "in Prague"} yet</div></div><span></span></div>`.replace("outerwears", "outerwear");
    const i = i0();
    return `<div class="slot"><button class="arrow" data-act="slot" data-k="${k}" data-d="-1" aria-label="Previous ${k}">‹</button><div class="mid">${i ? `<div class="pic">${img(i)}</div><small class="soft">${esc(i.name)}</small>` : `<div class="soft">No ${k}</div>`}</div><button class="arrow" data-act="slot" data-k="${k}" data-d="1" aria-label="Next ${k}">›</button></div>`;
  }).join("");
  const any = SLOTS.some(([k]) => item(ui.look[k]));
  return `<div class="look"><div class="head"><h1>Outfits</h1></div>
  <div class="switch" role="group" aria-label="Choose from"><button data-act="lf" data-v="all" aria-pressed="${ui.lookFrom === "all"}">Whole closet</button><button data-act="lf" data-v="prague" aria-pressed="${ui.lookFrom !== "all"}">Prague only</button></div>
  ${slots}<div class="slot" style="display:block"></div>
  ${!editing ? "" : `<form class="sb" data-form="look"><label class="field"><span>Outfit name</span><input name="name" maxlength="60" required value="${esc(ui.lookName)}"></label><button class="btn wide" ${any ? "" : "disabled"}>Save outfit</button></form>`}</div>
  ${S.outfits.length ? `<div class="group"><h2>Saved outfits</h2><span class="soft num">${S.outfits.length}</span></div><div class="looks">${S.outfits.map(o => { const l = o.items.map(item).filter(Boolean);
    return `<div><button class="collage" data-act="outfit" data-id="${esc(o.id)}" aria-label="Open ${esc(o.name)}">${l.slice(0, 4).map(i => `<span class="thumb">${img(i)}</span>`).join("")}</button><h3 style="font-size:15px;font-weight:500;margin-top:8px">${esc(o.name)}</h3></div>`; }).join("")}</div>` : ""}`;
}

/* ---------- sheets ---------- */
function itemSheet(id) {
  const i = item(id); if (!i) return closeSheet();
  openSheet(i.name, `<div class="sb"><div class="pic">${img(i)}${badge(i)}</div>${seg(i)}<p class="soft">${esc(cap(i.category))}${i.color ? ` · ${esc(cap(i.color))}` : ""}</p>${i.notes ? `<p>${esc(i.notes)}</p>` : ""}${editing ? `<button class="btn alt wide" data-act="edit-item" data-id="${esc(id)}">Edit details</button>` : ""}</div>`, () => itemSheet(id));
}
function itemForm(id) {
  const i = id ? item(id) : { name: "", category: "tops", color: "black", notes: "" };
  const opt = (l, v) => [...new Set([...l, v].filter(Boolean))].map(c => `<option value="${esc(c)}" ${c === v ? "selected" : ""}>${esc(cap(c))}</option>`).join("");
  openSheet(id ? "Edit item" : "Add item", `<form class="sb" data-form="item" data-id="${esc(id || "")}">
    <label class="field"><span>${id ? "Replace photo (optional)" : "Photo"}</span><input type="file" name="photo" accept="image/*"></label>
    <label class="field"><span>Name</span><input name="name" required maxlength="80" value="${esc(i.name)}"></label>
    <div class="two"><label class="field"><span>Category</span><select name="category">${opt(CATEGORIES, i.category)}</select></label><label class="field"><span>Color</span><select name="color">${opt(Object.keys(COLORS), i.color)}</select></label></div>
    <label class="field"><span>Notes</span><textarea name="notes" rows="2" maxlength="400">${esc(i.notes)}</textarea></label>
    <button class="btn wide">${id ? "Save" : "Add to closet"}</button>${id ? `<button type="button" class="link" data-act="del-item" data-id="${esc(id)}">Remove from closet</button>` : ""}</form>`);
}
function pickSheet() {
  // clothes you have with you come first
  const near = i => i.status === "home" ? 1 : 0, top = sheet.scrollTop, n = items.filter(i => i.status === "trip").length;
  openSheet("Choose clothes", `${byCat(items).map(([c, l]) => `<div class="group"><h2>${esc(cap(c))}</h2><span class="soft num">${l.filter(i => i.status === "trip").length} of ${l.length}</span></div><div class="pick">${[...l].sort((a, b) => near(a) - near(b)).map(i => `<button data-act="list" data-id="${esc(i.id)}" aria-pressed="${i.status === "trip"}"><span class="pic">${img(i)}</span>${esc(i.name)}${i.status === "home" ? '<br><span class="soft">At home</span>' : ""}</button>`).join("")}</div>`).join("")}<div class="sf"><button class="btn wide" data-act="close">Done, ${plural(n, "piece")} on the trip</button></div>`, pickSheet);
  sheet.scrollTop = top;
}
const thumbs = ids => `<div class="pick">${ids.map(item).filter(Boolean).map(i => `<div style="font-size:13px;line-height:1.25"><div class="pic">${img(i)}</div>${esc(i.name)}</div>`).join("")}</div>`;
function missingSheet() {
  const m = known(cur()).filter(e => !e.have).map(e => e.id);
  openSheet(`${plural(m.length, "piece")} not checked`, `${thumbs(m)}<div class="sb"><button class="btn wide" data-act="close">Keep checking</button><button class="btn alt wide" data-act="end-now">I have it all, end trip</button></div>`);
}
function pastSheet(id) {
  const t = S.trips.find(x => x.id === id);
  openSheet(tripName(t), `${thumbs(t.list.map(e => e.id))}<div class="sb"><button class="btn wide" data-act="again" data-id="${esc(id)}">Take these again</button><button class="link" data-act="del-trip" data-id="${esc(id)}">Delete this trip</button></div>`);
}
function outfitSheet(id) {
  const o = S.outfits.find(x => x.id === id); if (!o) return closeSheet();
  openSheet(o.name, `<div class="sb">${o.items.map(item).filter(Boolean).map(i => `<div><div class="pic" style="max-width:260px">${img(i)}${badge(i)}</div><p style="text-align:center">${esc(i.name)}</p></div>`).join("")}${editing ? `<button class="btn wide" data-act="outfit-trip" data-id="${esc(id)}">Take on a trip</button><button class="link" data-act="del-outfit" data-id="${esc(id)}">Delete outfit</button>` : ""}</div>`);
}
function backupSheet() {
  const mine = S.added.filter(i => photos[i.id]).length + Object.keys(S.edits).filter(k => photos[k]).length;
  openSheet("Backup", `<div class="sb"><p class="soft">Your changes are saved in this browser only. Export a file to back them up or move them to another device.</p>
    <button class="btn wide" data-act="export">Export backup</button>
    <label class="btn alt wide" style="cursor:pointer">Import backup<input type="file" accept=".json,application/json" data-act="import" style="position:absolute;opacity:0;width:1px;height:1px"></label>
    <button class="btn alt wide" data-act="copy">Copy state as JSON</button><p class="soft">Paste the copied JSON over closet.json in your repo to make the committed version match this device.</p>
    ${mine ? `<button class="btn alt wide" data-act="dl-photos">Download ${plural(mine, "photo")} added here</button><p class="soft">Put them in images/ when you paste closet.json.</p>` : ""}
    <button class="link" data-act="reset">Discard my changes and use closet.json</button></div>`);
}

/* ---------- export / import ---------- */
function fullState() {
  return { items: items.map(i => ({ id: i.id, name: i.name, category: i.category, color: i.color, image: photos[i.id] ? `images/${i.id}.jpg` : i.image, status: i.status, laundry: i.laundry, ...(i.status === "trip" && i.from ? { from: i.from } : {}), notes: i.notes })), trips: S.trips, outfits: S.outfits };
}
function download(name, blob) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
async function importFile(file) {
  let d;
  try { d = JSON.parse(await file.text()); } catch (e) { return toast("That file isn't valid JSON. Nothing was changed."); }
  const okItems = Array.isArray(d.items) && d.items.every(i => i && typeof i.id === "string" && typeof i.name === "string" && typeof i.category === "string");
  const okTrips = !d.trips || Array.isArray(d.trips) && d.trips.every(t => t && typeof t.id === "string" && Array.isArray(t.list));
  const okLooks = !d.outfits || Array.isArray(d.outfits) && d.outfits.every(o => o && typeof o.id === "string" && Array.isArray(o.items));
  if (!okItems || !okTrips || !okLooks) return toast("That doesn't look like a closet backup. Nothing was changed.");
  try { for (const [id, url] of Object.entries(d.photos || {})) if (/^data:image\//.test(url)) await db.put(id, url); }
  catch (e) { toast("Couldn't store the photos in that backup."); }
  change("Backup imported", () => {
    const n = freshState(), known = new Map(repo.items.map(i => [i.id, i])), inFile = new Set(d.items.map(i => i.id));
    n.trips = cleanTrips(d.trips); n.outfits = clone(d.outfits || []);
    n.removed = (d.removed || []).filter(id => !inFile.has(id));
    d.items.forEach(i => {
      n.status[i.id] = { status: STATUS[i.status] ? i.status : DEFAULT, laundry: !!i.laundry, from: i.from || null };
      const r = known.get(i.id), f = { name: i.name, category: i.category, color: i.color || "", notes: i.notes || "" };
      if (!r) n.added.push({ id: i.id, ...f, image: i.image || "" });
      else if (Object.keys(f).some(k => f[k] !== (r[k] || ""))) n.edits[i.id] = f;
    });
    S = n;
  });
  closeSheet();
}
async function squarePhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const s = Math.min(1, 900 / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas"), g = c.getContext("2d");
  c.width = c.height = Math.round(Math.max(bmp.width, bmp.height) * s);
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, (c.width - bmp.width * s) / 2, (c.height - bmp.height * s) / 2, bmp.width * s, bmp.height * s);
  return c.toDataURL("image/jpeg", .82);
}

/* ---------- edit mode ---------- */
function passwordSheet() {
  if (!owner) return toast("No password has been set for this closet yet.");
  openSheet("Edit closet", `<form class="sb" data-form="password"><label class="field"><span>Password</span><input type="password" name="password" required autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false"></label><p class="wrong" role="alert" hidden>Wrong password. Try again.</p><button class="btn wide">Unlock editing</button><p class="soft">Only the owner of this closet can make changes.</p></form>`);
  $("[name=password]", sheet).focus();
}
async function hashOf(password) {
  const bytes = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  const out = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes(owner.salt), iterations: owner.iterations }, key, 256);
  return [...new Uint8Array(out)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function setEditing(on) {
  editing = on;
  // until a device has been unlocked it shows the published closet, not leftovers from tapping around
  S = on || stored(OWNER_KEY) !== null ? loadState() : freshState();
  document.body.classList.toggle("editing", on);
  merge(); render();
}

/* ---------- actions ---------- */
const placeMsg = i => i.status === "trip" ? `On the trip, ${plural(known(cur()).length, "piece")} so far` : i.status === "prague" ? "In Prague" : "At home";
const actions = {
  close: closeSheet,
  "edit-mode": passwordSheet,
  lock() { try { localStorage.setItem(OWNER_KEY, "locked"); } catch (e) { /* nothing stored */ } setEditing(false); scrollTo(0, 0); toast("Editing is locked"); },
  item: d => itemSheet(d.id), "edit-item": d => itemForm(d.id), "add-item": () => itemForm(),
  status(d) {
    const i = item(d.id), again = () => sheet.open && sheet.redraw && sheet.redraw();
    if (d.s === "laundry") { change(i.laundry ? "Marked clean" : "Needs washing", () => setSt(d.id, { laundry: !i.laundry })); return again(); }
    if (d.s === i.status && d.s !== "trip") return;
    // tapping Trip a second time takes it off again
    change("", () => moveTo(d.id, d.s !== "trip" ? d.s : i.status === "trip" ? i.from || DEFAULT : "trip"));
    again(); undoable(placeMsg(item(d.id)));
  },
  "f-status": d => { ui.status = ui.status === d.v ? "" : d.v; render(); },
  "f-cat": d => { ui.cat = d.v; render(); },
  "f-color": d => { ui.color = ui.color === d.v ? "" : d.v; render(); },
  clear: () => { ui.cat = ui.color = ui.status = ui.q = ""; render(); },
  pv: d => { ui.prague = d.v; render(); }, lf: d => { ui.lookFrom = d.v; ui.look = {}; render(); },
  pick: pickSheet,
  have(d, el) { const on = el.checked; change("", () => entry(d.id).have = on); },
  list(d) { const i = item(d.id); change("", () => moveTo(d.id, i.status === "trip" ? i.from || DEFAULT : "trip")); pickSheet(); },
  "off-trip"(d) { change("Taken off the trip", () => moveTo(d.id, item(d.id).from || DEFAULT)); },
  uncheck() { change("All unchecked", () => cur().list.forEach(e => e.have = false)); },
  end() { known(cur()).some(e => !e.have) ? missingSheet() : actions["end-now"](); },
  "end-now"() { closeSheet(); change("Trip done, everything is back in Prague", endTrip); scrollTo(0, 0); },
  past: d => pastSheet(d.id),
  again(d) { const l = S.trips.find(t => t.id === d.id).list.map(e => e.id).filter(item); closeSheet(); change("Added to your trip", () => l.forEach(id => moveTo(id, "trip"))); scrollTo(0, 0); },
  "del-trip"(d) { closeSheet(); change("Trip deleted", () => S.trips = S.trips.filter(t => t.id !== d.id)); },
  "del-item"(d) { closeSheet(); change("Removed from closet", () => { S.trips.forEach(t => t.list = t.list.filter(e => e.id !== d.id)); S.outfits.forEach(o => o.items = o.items.filter(x => x !== d.id)); if (S.added.some(i => i.id === d.id)) S.added = S.added.filter(i => i.id !== d.id); else S.removed.push(d.id); }); },
  slot(d) { const l = [null, ...slotItems(SLOTS.find(s => s[0] === d.k)[1]).map(i => i.id)]; const at = Math.max(0, l.indexOf(ui.look[d.k] ?? null)); ui.look[d.k] = l[(at + +d.d + l.length) % l.length]; render(); },
  outfit: d => outfitSheet(d.id),
  "del-outfit"(d) { closeSheet(); change("Outfit deleted", () => S.outfits = S.outfits.filter(o => o.id !== d.id)); },
  "outfit-trip"(d) { const o = S.outfits.find(x => x.id === d.id); closeSheet(); change("Added to your trip", () => o.items.filter(item).forEach(id => moveTo(id, "trip"))); },
  "open-backup": backupSheet,
  export() { const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; const ph = {}; items.forEach(i => { if (photos[i.id]) ph[i.id] = photos[i.id]; });
    download(`closet-backup-${day}.json`, new Blob([JSON.stringify({ ...fullState(), removed: S.removed, photos: ph }, null, 2)], { type: "application/json" })); toast("Backup exported"); },
  async copy() {
    const text = JSON.stringify(fullState(), null, 2);
    try { await navigator.clipboard.writeText(text); toast("Copied. Paste it over closet.json."); }
    catch (e) { openSheet("Copy state as JSON", `<div class="sb"><p class="soft">Your browser blocked copying. Select all of this and copy it.</p><label class="field"><span>closet.json</span><textarea rows="14" readonly>${esc(text)}</textarea></label></div>`); $("textarea", sheet).select(); }
  },
  async "dl-photos"() { for (const i of items) if (photos[i.id]) { download(`${i.id}.jpg`, await (await fetch(photos[i.id])).blob()); await new Promise(r => setTimeout(r, 400)); } },
  reset() { closeSheet(); change("Using closet.json", () => S = freshState()); }
};
/* status taps: undo has to restore the state from before the tap */
let prevState;
function undoable(msg) { const snap = prevState; toast(msg, () => { S = JSON.parse(snap); save(); merge(); render(); if (sheet.open && sheet.redraw) sheet.redraw(); }); }

document.addEventListener("click", e => {
  const el = e.target.closest("[data-act]");
  if (!el || el.matches("input")) return;
  if (!editing && !VIEW_ACTIONS.has(el.dataset.act)) return;
  prevState = JSON.stringify(S);
  actions[el.dataset.act]?.(el.dataset, el);
});
document.addEventListener("change", e => {
  const el = e.target;
  if (!editing) return;
  if (el.dataset.act === "have") actions.have(el.dataset, el);
  if (el.id === "trip-date") change("", () => cur().date = el.value);
  if (el.dataset.act === "import" && el.files[0]) importFile(el.files[0]);
});
document.addEventListener("input", e => {
  if (e.target.id === "q") { ui.q = e.target.value; $("#results").innerHTML = results(); }
  if (e.target.closest("[data-form=look]")) ui.lookName = e.target.value;
});
document.addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target;
  if (f.dataset.form === "password") {
    const b = $("button", f), wrong = $(".wrong", f), p = f.elements.password;
    b.disabled = true; wrong.hidden = true;
    const ok = await hashOf(p.value) === owner.hash;
    b.disabled = false;
    if (!ok) { wrong.hidden = false; p.select(); return; }
    try { localStorage.setItem(OWNER_KEY, owner.hash); } catch (err) { /* unlocks for this visit only */ }
    closeSheet(); setEditing(true); return toast("Editing is on for this device");
  }
  if (!editing) return;
  const v = Object.fromEntries(new FormData(f)), id = f.dataset.id, name = v.name.trim();
  if (!name) return toast("Give it a name first.");
  if (f.dataset.form === "item") {
    const iid = id || newId(name, new Set([...repo.items, ...S.added].map(i => i.id)));
    if (v.photo?.size) {
      let url;
      try { url = await squarePhoto(v.photo); } catch (err) { return toast("Couldn't read that photo. Try a JPG or PNG."); }
      try { await db.put(iid, url); } catch (err) { return toast("This browser couldn't store the photo."); }
    }
    const fields = { name, category: v.category, color: v.color, notes: v.notes.trim() };
    closeSheet();
    change(id ? "Item saved" : "Added to closet", () => { if (id) S.edits[id] = fields; else S.added.push({ id: iid, ...fields, image: "", status: DEFAULT }); });
  }
  if (f.dataset.form === "look") {
    const list = SLOTS.map(([k]) => ui.look[k]).filter(x => item(x));
    ui.lookName = "";
    change("Outfit saved", () => S.outfits.push({ id: newId(name, new Set(S.outfits.map(o => o.id))), name, items: list }));
  }
});

/* ---------- routing + start ---------- */
const route = () => decodeURIComponent(location.hash.slice(1) || "closet").split("/");
function render() {
  const [r0] = route(), view = $("#view");
  const v = !editing && /^trips?$/.test(r0) ? "closet" : r0;   // the trip list is the owner's
  // keep sideways scroll and keyboard focus where they were
  const rows = [...document.querySelectorAll("#view .row")].map(r => r.scrollLeft), a = document.activeElement;
  const back = a && a.dataset?.act && view.contains(a) ? Object.entries(a.dataset).map(([k, x]) => `[data-${k}="${CSS.escape(x)}"]`).join("") : "";
  view.innerHTML = ({ prague: viewPrague, trip: viewTrip, trips: viewTrip, outfits: viewOutfits }[v] || viewCloset)();
  document.querySelectorAll("#view .row").forEach((r, i) => r.scrollLeft = rows[i] || 0);
  if (back) $(back, view)?.focus({ preventScroll: true });
  const tab = v === "trips" ? "trip" : v;
  document.querySelectorAll("[data-nav]").forEach(n => n.dataset.nav === tab || (n.dataset.nav === "closet" && view.querySelector(".where")) ? n.setAttribute("aria-current", "page") : n.removeAttribute("aria-current"));
}
addEventListener("hashchange", () => { closeSheet(); render(); scrollTo(0, 0); });
// another tab changed something
addEventListener("storage", e => { if (e.key === KEY && editing) { S = loadState(); merge(); render(); } });

(async function start() {
  try {
    const r = await fetch("closet.json", { cache: "no-cache" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    repo = { trips: [], outfits: [], ...(await r.json()) };
  } catch (err) {
    $("#view").innerHTML = `<div class="empty"><p>${location.protocol === "file:" ? "Browsers block data files when you open index.html directly. In this folder run <b>python3 -m http.server</b>, then open localhost:8000." : `Couldn't read closet.json (${esc(err.message)}). A missing comma is the usual cause.`}</p></div>`;
    return;
  }
  try { await db.load(); } catch (e) { /* no IndexedDB: only in-app photos are affected */ }
  try { const o = await fetch("owner.json", { cache: "no-cache" }); if (o.ok) owner = await o.json(); } catch (e) { /* no password file: stays view-only */ }
  setEditing(!!owner && stored(OWNER_KEY) === owner.hash);
})();
