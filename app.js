/* Digital closet. Plain JS, no build step.
   closet.json = the committed closet. Everything you tap is saved in this
   browser (localStorage) on top of it; photos added in the app go in IndexedDB. */
"use strict";

const CATEGORIES = ["tops", "sweaters", "bottoms", "outerwear", "shoes", "accessories"];
const COLORS = { black: "#161616", grey: "#8d8d8d", white: "#ffffff", cream: "#ece4d2", brown: "#6f4a35", khaki: "#b5a27c", green: "#4d6b45", blue: "#5b7fa8", navy: "#1e2a4d", red: "#b3202c", pink: "#e3b1b4", purple: "#6d4b8c", yellow: "#e0b83a", orange: "#d9742b", multi: "conic-gradient(#b3202c,#e0b83a,#4d6b45,#5b7fa8,#b3202c)" };
const STATUS = { home: "Home", prague: "Prague", trip: "Trip" };
const SLOTS = [["outerwear", ["outerwear"]], ["top", ["tops", "sweaters"]], ["bottom", ["bottoms"]], ["shoes", ["shoes"]]];
const KEY = "digital-closet-v1";

/* ---------- small helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : "";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const clone = o => JSON.parse(JSON.stringify(o));
const kebab = s => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
const newId = (name, taken) => { const b = kebab(name); let id = b, n = 2; while (taken.has(id)) id = `${b}-${n++}`; return id; };
const fmtDate = d => { const [y, m, day] = d.split("-").map(Number); return new Date(y, m - 1, day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
const dates = t => t.start && t.end ? `${fmtDate(t.start)} – ${fmtDate(t.end)}` : t.start ? `From ${fmtDate(t.start)}` : t.end ? `Until ${fmtDate(t.end)}` : "No dates";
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
  return { v: 1, status: {}, edits: {}, added: [], removed: [], trips: clone(repo.trips || []), outfits: clone(repo.outfits || []) };
}
function loadState() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1) return { ...freshState(), ...s }; } catch (e) { /* unreadable: start from closet.json */ }
  return freshState();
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
    return { notes: "", color: "", ...i, ...(S.edits[i.id] || {}), status: st.status || i.status || "home", laundry: st.laundry ?? !!i.laundry, tripId: st.tripId ?? i.tripId ?? null, from: st.from ?? i.from ?? null };
  });
}
const item = id => items.find(i => i.id === id);
const trip = id => S.trips.find(t => t.id === id);
const setSt = (id, patch) => { const i = item(id); S.status[id] = { status: i.status, laundry: i.laundry, tripId: i.tripId, from: i.from, ...patch }; Object.assign(i, S.status[id]); };
const baseTrip = () => S.trips.find(t => t.type === "base" && !t.returned);
const openSide = () => S.trips.filter(t => t.type !== "base" && !t.returned);
const entry = (t, id) => t && t.list.find(e => e.id === id);

/* One rule for every place you can check something in or out.
   Packing lists and locations can't disagree because both change here. */
function moveTo(id, where, tripId) {
  const i = item(id);
  if (i.status === "trip") { const e = entry(trip(i.tripId), id); if (e) e.packed = false; }
  if (where === "trip") {
    const t = trip(tripId); let e = entry(t, id);
    if (!e) t.list.push(e = { id, packed: false });
    e.packed = true;
    setSt(id, { status: "trip", tripId, from: i.status === "trip" ? i.from : i.status });
    return;
  }
  const b = baseTrip();
  if (b) {
    let e = entry(b, id);
    if (where === "prague") { if (!e) b.list.push(e = { id, packed: true }); e.packed = true; }
    else if (e) e.packed = false;
  }
  setSt(id, { status: where, tripId: null, from: null });
}
function setPacked(t, id, on) {
  if (t.type === "base") moveTo(id, on ? "prague" : "home");
  else if (on) moveTo(id, "trip", t.id);
  else moveTo(id, item(id).from || "home");
}
function returnTrip(t) {
  items.forEach(i => {
    if (t.type === "base" ? i.status === "prague" : i.status === "trip" && i.tripId === t.id)
      setSt(i.id, { status: t.type === "base" ? "home" : i.from || "home", tripId: null, from: null });
  });
  // list keeps its ticks as a record of what went
  t.returned = true;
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
  const label = i.status === "trip" ? (trip(i.tripId)?.name || "On a trip") : STATUS[i.status];
  return `<span class="badges"><span class="badge ${i.status}" data-s="${i.status}">${esc(label)}</span>${i.laundry ? '<span class="badge" data-s="laundry">Wash</span>' : ""}</span>`;
};
const seg = i => `<div class="seg" role="group" aria-label="Where is ${esc(i.name)}?">${[...Object.entries(STATUS), ["laundry", "Wash"]].map(([k, l]) =>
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
  <div class="tools"><div class="search"><input id="q" type="search" placeholder="Search ${items.length} items" aria-label="Search by name" value="${esc(ui.q)}" autocomplete="off"><button class="link" data-act="add-item">Add item</button></div>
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
  const w = ui.prague === "with", list = w ? here : home, b = baseTrip();
  return `<div class="head"><h1>${w ? "With me in Prague" : "Left at home"}</h1><p class="soft">${w ? plural(here.length, "item") + (away.length ? `, plus ${away.length} away on a side trip` : "") : plural(home.length, "item")}${b ? ` · ${dates(b)}` : ""}</p></div>
  <div class="switch" role="group" aria-label="Show"><button data-act="pv" data-v="with" aria-pressed="${w}">With me (${here.length})</button><button data-act="pv" data-v="home" aria-pressed="${!w}">At home (${home.length})</button></div>
  <div style="height:12px"></div>
  ${list.length ? grouped(list) : `<div class="empty"><p>${w ? "Nothing is checked out to Prague yet. Tap Prague on any item, or tick things off your packing list." : "Nothing is left at home."}</p>${w && b ? `<a class="btn" href="#trip/${esc(b.id)}">Open packing list</a>` : ""}</div>`}
  ${w && away.length ? `<div class="group"><h2>Away on a side trip</h2><span class="soft num">${away.length}</span></div>${grid(away)}` : ""}`;
}
const tripItems = t => t.list.filter(e => item(e.id));
function viewTrips() {
  const row = t => { const l = tripItems(t), p = l.filter(e => e.packed).length;
    return `<a class="trip ${t.returned ? "done" : ""}" href="#trip/${esc(t.id)}"><span><h2>${esc(t.name)}</h2><span class="soft">${esc(dates(t))}</span></span><span class="num">${t.returned ? "Returned" : `${p}/${l.length} packed`}</span></a>`; };
  const open = S.trips.filter(t => !t.returned), done = S.trips.filter(t => t.returned);
  return `<div class="narrow"><div class="head"><h1>Trips</h1></div>${open.map(row).join("") || '<div class="empty">No trips yet.</div>'}
  <div class="head"><button class="btn" data-act="new-trip">New trip</button></div>${done.length ? `<div class="head"><h2>Past trips</h2></div>${done.map(row).join("")}` : ""}</div>`;
}
function viewTrip(id) {
  const t = trip(id);
  if (!t) return `<div class="empty"><p>That trip doesn't exist any more.</p><a class="btn" href="#trips">All trips</a></div>`;
  const l = tripItems(t), p = l.filter(e => e.packed).length, its = l.map(e => ({ ...item(e.id), packed: e.packed }));
  const line = i => {
    const other = i.status === "trip" && i.tripId !== t.id ? `On ${trip(i.tripId)?.name || "another trip"}` : t.type !== "base" && !i.packed && i.status === "home" && baseTrip() ? "Left at home" : "";
    return `<div class="line"><label><input type="checkbox" data-act="pack" data-id="${esc(i.id)}" ${i.packed ? "checked" : ""} ${t.returned ? "disabled" : ""}><span class="thumb">${img(i)}</span><span class="what"><span class="nm">${esc(i.name)}</span>${other || i.laundry ? `<small>${esc([other, i.laundry && "Needs washing"].filter(Boolean).join(" · "))}</small>` : ""}</span></label>${t.returned ? "" : `<button class="x" data-act="unlist" data-id="${esc(i.id)}" aria-label="Remove ${esc(i.name)} from list">×</button>`}</div>`; };
  return `<div class="narrow"><div class="head"><a class="soft back" href="#trips">All trips</a><h1>${esc(t.name)}</h1><p class="soft">${esc(dates(t))}${t.returned ? " · Returned" : ""}</p>
    <p class="num"><b>${p} of ${l.length}</b> packed</p><div class="bar"><i style="width:${l.length ? p / l.length * 100 : 0}%"></i></div></div>
  <div class="counts num">${byCat(its).map(([c, x]) => `<span><b>${x.length}</b> ${esc(c)}</span>`).join("")}</div>
  <div class="head actions" style="flex-direction:row;padding-top:0">${t.returned ? `<button class="btn alt" data-act="reopen">Reopen trip</button>` : `<button class="btn" data-act="pick">Add clothes</button><button class="btn alt" data-act="return">Mark returned</button>`}<button class="btn alt" data-act="edit-trip">Edit</button></div>
  ${l.length ? byCat(its).map(([c, x]) => `<div class="group" style="padding-bottom:10px"><h2>${esc(cap(c))}</h2><span class="soft num">${x.filter(i => i.packed).length}/${x.length}</span></div>${x.map(line).join("")}`).join("") : `<div class="empty">Nothing on this list yet. Add clothes to start packing.</div>`}</div>`;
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
  <form class="sb" data-form="look"><label class="field"><span>Outfit name</span><input name="name" maxlength="60" required value="${esc(ui.lookName)}"></label><button class="btn wide" ${any ? "" : "disabled"}>Save outfit</button></form></div>
  ${S.outfits.length ? `<div class="group"><h2>Saved outfits</h2><span class="soft num">${S.outfits.length}</span></div><div class="looks">${S.outfits.map(o => { const l = o.items.map(item).filter(Boolean);
    return `<div><button class="collage" data-act="outfit" data-id="${esc(o.id)}" aria-label="Open ${esc(o.name)}">${l.slice(0, 4).map(i => `<span class="thumb">${img(i)}</span>`).join("")}</button><h3 style="font-size:15px;font-weight:500;margin-top:8px">${esc(o.name)}</h3></div>`; }).join("")}</div>` : ""}`;
}

/* ---------- sheets ---------- */
function itemSheet(id) {
  const i = item(id); if (!i) return closeSheet();
  openSheet(i.name, `<div class="sb"><div class="pic">${img(i)}${badge(i)}</div>${seg(i)}<p class="soft">${esc(cap(i.category))}${i.color ? ` · ${esc(cap(i.color))}` : ""}</p>${i.notes ? `<p>${esc(i.notes)}</p>` : ""}<button class="btn alt wide" data-act="edit-item" data-id="${esc(id)}">Edit details</button></div>`, () => itemSheet(id));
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
function tripForm(id, thenItem) {
  const t = id ? trip(id) : { name: "", start: "", end: "", type: "side" };
  openSheet(id ? "Edit trip" : "New trip", `<form class="sb" data-form="trip" data-id="${esc(id || "")}" data-then="${esc(thenItem || "")}">
    <label class="field"><span>Name</span><input name="name" required maxlength="60" placeholder="Weekend in Vienna" value="${esc(t.name)}"></label>
    <div class="two"><label class="field"><span>Leave</span><input type="date" name="start" value="${esc(t.start)}"></label><label class="field"><span>Back</span><input type="date" name="end" value="${esc(t.end)}"></label></div>
    <button class="btn wide">${id ? "Save" : "Create trip"}</button>${id ? `<button type="button" class="link" data-act="del-trip" data-id="${esc(id)}">Delete trip</button>` : ""}</form>`);
}
function tripPicker(act, id, title) {
  const list = act === "to-trip" ? openSide() : S.trips.filter(t => !t.returned);
  openSheet(title, `<div>${list.map(t => `<button class="trip" style="width:100%;text-align:left" data-act="${act}" data-id="${esc(id)}" data-trip="${esc(t.id)}"><span><h2>${esc(t.name)}</h2><span class="soft">${esc(dates(t))}</span></span></button>`).join("")}</div><div class="sb"><button class="btn wide" data-act="new-trip" data-then="${act === "to-trip" ? esc(id) : ""}">New trip</button></div>`);
}
function pickSheet() {
  const t = trip(route()[1]);
  // on a side trip you pack from Prague, so those come first
  const near = i => t.type === "base" ? 0 : i.status === "home" ? 1 : 0;
  const pool = byCat(items).map(([c, l]) => [c, [...l].sort((a, b) => near(a) - near(b))]);
  const top = sheet.scrollTop;
  openSheet("Add clothes", `${pool.map(([c, l]) => `<div class="group"><h2>${esc(cap(c))}</h2><span class="soft num">${l.filter(i => entry(t, i.id)).length} of ${l.length}</span></div><div class="pick">${l.map(i => `<button data-act="list" data-id="${esc(i.id)}" aria-pressed="${!!entry(t, i.id)}"><span class="pic">${img(i)}</span>${esc(i.name)}${t.type !== "base" && i.status === "home" ? '<br><span class="soft">At home</span>' : ""}</button>`).join("")}</div>`).join("")}<div class="sf"><button class="btn wide" data-act="close">Done, ${plural(tripItems(t).length, "item")} on the list</button></div>`, pickSheet);
  sheet.scrollTop = top;
}
function outfitSheet(id) {
  const o = S.outfits.find(x => x.id === id); if (!o) return closeSheet();
  openSheet(o.name, `<div class="sb">${o.items.map(item).filter(Boolean).map(i => `<div><div class="pic" style="max-width:260px">${img(i)}${badge(i)}</div><p style="text-align:center">${esc(i.name)}</p></div>`).join("")}<button class="btn wide" data-act="outfit-trip" data-id="${esc(id)}">Add to a packing list</button><button class="link" data-act="del-outfit" data-id="${esc(id)}">Delete outfit</button></div>`);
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
  return { items: items.map(({ from, tripId, ...i }) => ({ id: i.id, name: i.name, category: i.category, color: i.color, image: photos[i.id] ? `images/${i.id}.jpg` : i.image, status: i.status, laundry: i.laundry, ...(tripId ? { tripId, from } : {}), notes: i.notes })), trips: S.trips, outfits: S.outfits };
}
function download(name, blob) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
async function importFile(file) {
  let d;
  try { d = JSON.parse(await file.text()); } catch (e) { return toast("That file isn't valid JSON. Nothing was changed."); }
  const okItems = Array.isArray(d.items) && d.items.every(i => i && typeof i.id === "string" && typeof i.name === "string" && typeof i.category === "string");
  const okTrips = !d.trips || Array.isArray(d.trips) && d.trips.every(t => t && typeof t.id === "string" && typeof t.name === "string" && Array.isArray(t.list));
  const okLooks = !d.outfits || Array.isArray(d.outfits) && d.outfits.every(o => o && typeof o.id === "string" && Array.isArray(o.items));
  if (!okItems || !okTrips || !okLooks) return toast("That doesn't look like a closet backup. Nothing was changed.");
  try { for (const [id, url] of Object.entries(d.photos || {})) if (/^data:image\//.test(url)) await db.put(id, url); }
  catch (e) { toast("Couldn't store the photos in that backup."); }
  change("Backup imported", () => {
    const n = freshState(), known = new Map(repo.items.map(i => [i.id, i])), inFile = new Set(d.items.map(i => i.id));
    n.trips = clone(d.trips || []); n.outfits = clone(d.outfits || []);
    n.removed = (d.removed || []).filter(id => !inFile.has(id));
    d.items.forEach(i => {
      n.status[i.id] = { status: STATUS[i.status] ? i.status : "home", laundry: !!i.laundry, tripId: i.tripId || null, from: i.from || null };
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

/* ---------- actions ---------- */
const placeMsg = i => i.status === "trip" ? `Packed for ${trip(i.tripId).name}` : i.status === "prague" ? "Checked out to Prague" : "Checked in at home";
const actions = {
  close: closeSheet,
  item: d => itemSheet(d.id), "edit-item": d => itemForm(d.id), "add-item": () => itemForm(),
  status(d) {
    const i = item(d.id), again = () => sheet.open && sheet.redraw && sheet.redraw();
    if (d.s === "laundry") { change(i.laundry ? "Marked clean" : "Needs washing", () => setSt(d.id, { laundry: !i.laundry })); return again(); }
    if (d.s === i.status && d.s !== "trip") return;
    if (d.s === "trip") {
      const t = openSide();
      if (i.status === "trip" ? t.length < 2 : false) return;
      if (t.length !== 1) return t.length ? tripPicker("to-trip", d.id, "Which trip?") : tripForm("", d.id);
      change("", () => moveTo(d.id, "trip", t[0].id));
    } else change("", () => moveTo(d.id, d.s));
    again();
    undoable(placeMsg(item(d.id)));
  },
  "to-trip"(d) { closeSheet(); change(`Packed for ${trip(d.trip).name}`, () => moveTo(d.id, "trip", d.trip)); },
  "f-status": d => { ui.status = ui.status === d.v ? "" : d.v; render(); },
  "f-cat": d => { ui.cat = d.v; render(); },
  "f-color": d => { ui.color = ui.color === d.v ? "" : d.v; render(); },
  clear: () => { ui.cat = ui.color = ui.status = ui.q = ""; render(); },
  pv: d => { ui.prague = d.v; render(); }, lf: d => { ui.lookFrom = d.v; ui.look = {}; render(); },
  "new-trip": d => tripForm("", d.then), "edit-trip": () => tripForm(route()[1]), pick: pickSheet,
  pack(d, el) { const t = trip(route()[1]), on = el.checked; change("", () => setPacked(t, d.id, on)); },
  list(d) { const t = trip(route()[1]); change("", () => { const e = entry(t, d.id); if (!e) t.list.push({ id: d.id, packed: t.type === "base" ? item(d.id).status !== "home" : false }); else { if (e.packed) setPacked(t, d.id, false); t.list = t.list.filter(x => x.id !== d.id); } }); pickSheet(); },
  unlist(d) { const t = trip(route()[1]); change("Removed from list", () => { if (entry(t, d.id).packed) setPacked(t, d.id, false); t.list = t.list.filter(x => x.id !== d.id); }); },
  return() { const t = trip(route()[1]); change(t.type === "base" ? "Everything is checked back in at home" : "Trip returned, everything is checked back in", () => returnTrip(t)); },
  reopen() { const t = trip(route()[1]); change("Trip reopened", () => { t.returned = false; t.list.forEach(e => { const i = item(e.id); e.packed = t.type === "base" && !!i && i.status !== "home"; }); }); },
  "del-trip"(d) { const t = trip(d.id); closeSheet(); change("Trip deleted", () => { if (!t.returned && t.type !== "base") returnTrip(t); S.trips = S.trips.filter(x => x.id !== d.id); }); location.hash = "trips"; },
  "del-item"(d) { closeSheet(); change("Removed from closet", () => { S.trips.forEach(t => t.list = t.list.filter(e => e.id !== d.id)); S.outfits.forEach(o => o.items = o.items.filter(x => x !== d.id)); if (S.added.some(i => i.id === d.id)) S.added = S.added.filter(i => i.id !== d.id); else S.removed.push(d.id); }); },
  slot(d) { const l = [null, ...slotItems(SLOTS.find(s => s[0] === d.k)[1]).map(i => i.id)]; const at = Math.max(0, l.indexOf(ui.look[d.k] ?? null)); ui.look[d.k] = l[(at + +d.d + l.length) % l.length]; render(); },
  outfit: d => outfitSheet(d.id),
  "del-outfit"(d) { closeSheet(); change("Outfit deleted", () => S.outfits = S.outfits.filter(o => o.id !== d.id)); },
  "outfit-trip": d => tripPicker("outfit-to", d.id, "Which packing list?"),
  "outfit-to"(d) { const t = trip(d.trip), o = S.outfits.find(x => x.id === d.id); closeSheet(); change(`Added to ${t.name}`, () => o.items.filter(item).forEach(id => entry(t, id) || t.list.push({ id, packed: t.type === "base" && item(id).status !== "home" }))); },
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
  prevState = JSON.stringify(S);
  actions[el.dataset.act]?.(el.dataset, el);
});
document.addEventListener("change", e => {
  const el = e.target;
  if (el.dataset.act === "pack") actions.pack(el.dataset, el);
  if (el.dataset.act === "import" && el.files[0]) importFile(el.files[0]);
});
document.addEventListener("input", e => {
  if (e.target.id === "q") { ui.q = e.target.value; $("#results").innerHTML = results(); }
  if (e.target.closest("[data-form=look]")) ui.lookName = e.target.value;
});
document.addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target, v = Object.fromEntries(new FormData(f)), id = f.dataset.id, name = v.name.trim();
  if (!name) return toast("Give it a name first.");
  if (f.dataset.form === "trip") {
    if (v.start && v.end && v.end < v.start) return toast("The return date is before you leave.");
    const then = f.dataset.then, tid = id || newId(name, new Set(S.trips.map(t => t.id)));
    closeSheet();
    change(id ? "Trip saved" : then ? `Packed for ${name}` : "", () => {
      if (id) Object.assign(trip(id), { name, start: v.start, end: v.end });
      else S.trips.push({ id: tid, name, type: "side", start: v.start, end: v.end, returned: false, list: [] });
      if (then) moveTo(then, "trip", tid);
    });
    if (!id && !then) location.hash = `trip/${tid}`;
  }
  if (f.dataset.form === "item") {
    const iid = id || newId(name, new Set([...repo.items, ...S.added].map(i => i.id)));
    if (v.photo?.size) {
      let url;
      try { url = await squarePhoto(v.photo); } catch (err) { return toast("Couldn't read that photo. Try a JPG or PNG."); }
      try { await db.put(iid, url); } catch (err) { return toast("This browser couldn't store the photo."); }
    }
    const fields = { name, category: v.category, color: v.color, notes: v.notes.trim() };
    closeSheet();
    change(id ? "Item saved" : "Added to closet", () => { if (id) S.edits[id] = fields; else S.added.push({ id: iid, ...fields, image: "", status: "home" }); });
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
  const [v, id] = route(), view = $("#view");
  // keep sideways scroll and keyboard focus where they were
  const rows = [...document.querySelectorAll("#view .row")].map(r => r.scrollLeft), a = document.activeElement;
  const back = a && a.dataset?.act && view.contains(a) ? Object.entries(a.dataset).map(([k, x]) => `[data-${k}="${CSS.escape(x)}"]`).join("") : "";
  view.innerHTML = ({ prague: viewPrague, trips: viewTrips, trip: () => viewTrip(id), outfits: viewOutfits }[v] || viewCloset)();
  document.querySelectorAll("#view .row").forEach((r, i) => r.scrollLeft = rows[i] || 0);
  if (back) $(back, view)?.focus({ preventScroll: true });
  const tab = v === "trip" ? "trips" : v;
  document.querySelectorAll("[data-nav]").forEach(n => n.dataset.nav === tab || (n.dataset.nav === "closet" && view.querySelector(".where")) ? n.setAttribute("aria-current", "page") : n.removeAttribute("aria-current"));
}
addEventListener("hashchange", () => { closeSheet(); render(); scrollTo(0, 0); });
// another tab changed something
addEventListener("storage", e => { if (e.key === KEY) { S = loadState(); merge(); render(); } });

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
  S = loadState(); merge(); render();
})();
