/**
 * Owner dashboard: live weekly calendar, manual bookings, services, opening hours, blocked time, settings.
 */
import { createApi } from "./api.js";
import { setupInstall, registerSW } from "./install.js";
import {
  weekStart, addDays, todayIn, zonedTime, zonedParts, weekBounds, placeInDay, groupByDay, toMinutes, fromMinutes,
  DAY_NAMES, DAY_SHORT, dateLabel, whenLabel, durationLabel, priceLabel, waLink, reminderMessage, ERROR_TEXT, isValidPhone,
  approvedMessage, declinedMessage
} from "./logic.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let api, pub;
const ui = { week: weekStart(todayIn()), bookings: [], blocks: [], pending: [], answered: [], known: null, fresh: new Set(), unsub: null, timer: null };

/* ---------- helpers ---------- */

let toastTimer;
function toast(msg, ms = 4000) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}
function ask(text) {
  const d = $("#confirmDialog");
  $("#confirmText").textContent = text;
  d.showModal();
  return new Promise(res => d.addEventListener("close", () => res(d.returnValue === "yes"), { once: true }));
}
const errText = e => ERROR_TEXT[e?.message] || "משהו השתבש. נסי שוב.";

function ding() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.frequency.setValueAtTime(880, ctx.currentTime);
    o.frequency.setValueAtTime(1320, ctx.currentTime + .12);
    g.gain.setValueAtTime(.12, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .5);
    o.start(); o.stop(ctx.currentTime + .5);
  } catch { /* no audio */ }
}

/* ---------- login ---------- */

async function showApp() {
  $("#loginView").hidden = true;
  $("#appView").hidden = false;
  pub = await api.loadPublic();
  $("#bizName").textContent = pub.settings.name;
  await loadWeek();
  ui.unsub?.();
  ui.unsub = api.onChange(() => { clearTimeout(ui.timer); ui.timer = setTimeout(loadWeek, 250); });
}

$("#loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target.elements;
  $("#loginError").hidden = true;
  try {
    await api.signIn(f.email.value.trim(), f.password.value);
    await showApp();
  } catch (err) {
    $("#loginError").textContent = err.message === "not_admin"
      ? "המשתמש הזה לא מוגדר כבעלת העסק."
      : "אימייל או סיסמה לא נכונים.";
    $("#loginError").hidden = false;
  }
});

$("#logout").addEventListener("click", async () => {
  ui.unsub?.();
  await api.signOut();
  location.reload();
});

/* ---------- tabs ---------- */

$$(".tab").forEach(t => t.addEventListener("click", () => {
  $$(".tab").forEach(x => x.classList.toggle("on", x === t));
  $$(".tab-panel").forEach(p => { p.hidden = p.dataset.panel !== t.dataset.tab; });
  ({ services: renderServices, hours: renderHours, blocks: () => { renderBlocks(); renderOpenings(); }, settings: renderSettings })[t.dataset.tab]?.();
}));

/* ---------- calendar ---------- */

async function loadWeek() {
  const from = zonedTime(ui.week, "00:00"), to = zonedTime(addDays(ui.week, 7), "00:00");
  let res;
  try { [res, ui.pending] = await Promise.all([api.adminLoad(from, to), api.adminPending()]); } catch { toast("אין חיבור לשרת"); return; }
  // spot brand-new bookings to highlight them (not on the first load)
  const ids = new Set(res.bookings.map(b => b.id));
  if (ui.known) {
    const added = [...res.bookings, ...ui.pending].filter((b, i, all) => !ui.known.has(b.id) && b.status !== "cancelled" && all.findIndex(x => x.id === b.id) === i);
    for (const b of added) ui.fresh.add(b.id);
    if (added.length) {
      const b = added[added.length - 1];
      toast(`💅 ${b.status === "pending" ? "בקשה חדשה מחכה לאישור" : "תור חדש"}! ${b.name} · ${b.serviceName} · ${whenLabel(b.start)}`, 7000);
      ding();
      if (document.hidden) document.title = `(${added.length}) תור חדש · ניהול`;
    }
  }
  ui.known = new Set([...(ui.known || []), ...ids, ...ui.pending.map(b => b.id)]);
  ui.bookings = res.bookings;
  ui.blocks = res.blocks;
  renderWeek();
  renderStats();
  renderPending();
}

/* ---------- waiting for approval ---------- */

function renderPending() {
  const items = [...ui.pending.map(b => ({ b, state: "wait" })), ...ui.answered];
  $("#pendingBox").hidden = !items.length;
  $("#pendingCount").textContent = ui.pending.length || "";
  document.title = ui.pending.length ? `(${ui.pending.length}) ממתינים · ניהול` : "ניהול תורים · Hodaya";
  const st = pub.settings;
  $("#pendingList").innerHTML = items.map(({ b, state }) => {
    const who = `<span class="who"><b>${esc(b.name)} · ${esc(b.serviceName)}</b><small>${esc(whenLabel(b.start))} · <span dir="ltr">${esc(b.phone)}</span>${b.note ? ` · ${esc(b.note)}` : ""}</small></span>`;
    if (state === "approved") return `<li class="answered">${who}<span class="status-tag ok">✓ אושר</span>
      <a class="btn btn-wa btn-sm" target="_blank" rel="noopener" data-done="${b.id}" href="${waLink(b.phone, approvedMessage({ business: st.name, service: b.serviceName, start: b.start, name: b.name, address: st.address }))}">💬 לשלוח לה אישור</a></li>`;
    if (state === "declined") return `<li class="answered">${who}<span class="status-tag no">✕ נדחה</span>
      <a class="btn btn-wa btn-sm" target="_blank" rel="noopener" data-done="${b.id}" href="${waLink(b.phone, declinedMessage({ business: st.name, service: b.serviceName, start: b.start, name: b.name }))}">💬 לשלוח לה הודעה</a></li>`;
    return `<li>${who}
      <button class="btn btn-primary btn-sm" data-approve="${b.id}">✓ אישור</button>
      <button class="btn btn-ghost btn-sm" data-decline="${b.id}">✕ דחייה</button></li>`;
  }).join("");
}

async function approve(id) {
  const b = ui.pending.find(x => x.id === id) || ui.bookings.find(x => x.id === id);
  try {
    await api.adminApprove(id);
    ui.answered = [{ b, state: "approved" }, ...ui.answered.filter(x => x.b.id !== id)];
    toast("אושר ✓ עכשיו שלחי לה הודעה בוואטסאפ");
    await loadWeek();
  } catch (err) { toast(errText(err)); }
}
async function decline(id) {
  const b = ui.pending.find(x => x.id === id) || ui.bookings.find(x => x.id === id);
  if (!(await ask(`לדחות את הבקשה של ${b.name} (${whenLabel(b.start)})? השעה תתפנה לאחרות.`))) return;
  try {
    await api.adminCancel(id);
    ui.answered = [{ b, state: "declined" }, ...ui.answered.filter(x => x.b.id !== id)];
    await loadWeek();
  } catch (err) { toast(errText(err)); }
}

$("#pendingList").addEventListener("click", e => {
  const a = e.target.closest("[data-approve]"), d = e.target.closest("[data-decline]"), done = e.target.closest("[data-done]");
  if (a) approve(a.dataset.approve);
  if (d) decline(d.dataset.decline);
  if (done) setTimeout(() => { ui.answered = ui.answered.filter(x => x.b.id !== done.dataset.done); renderPending(); }, 400);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) document.title = "ניהול תורים · Hodaya"; });

function renderStats() {
  const now = Date.now(), today = todayIn(now);
  const active = ui.bookings.filter(b => b.status !== "cancelled");
  const price = b => pub.services.find(s => s.id === b.serviceId)?.price ?? 0;
  $("#statToday").textContent = active.filter(b => zonedParts(b.start).date === today).length;
  $("#statWeek").textContent = active.length;
  $("#statRevenue").textContent = priceLabel(active.reduce((s, b) => s + price(b), 0)).replace("לפי התאמה", "₪0");
}

function renderWeek() {
  const days = Array.from({ length: 7 }, (_, i) => addDays(ui.week, i));
  const today = todayIn();
  $("#weekTitle").textContent = `${dateLabel(days[0], { withDay: false })} – ${dateLabel(days[6], { withDay: false })}`;
  const weekOpenings = (pub.openings || []).filter(o => days.includes(zonedParts(o.start).date));
  const { start: ds, end: de } = weekBounds(pub.hours, weekOpenings.map(o => ({ start: zonedParts(o.start).time, end: zonedParts(o.end).time })));
  const pxPerMin = 1.1, height = (de - ds) * pxPerMin;
  const active = ui.bookings.filter(b => b.status !== "cancelled");

  let html = `<div class="cal-head"></div>` + days.map((d, i) =>
    `<div class="cal-head ${d === today ? "today" : ""}">${DAY_SHORT[i]}<small>${+d.slice(8)}/${+d.slice(5, 7)}</small></div>`).join("");
  html += `<div class="cal-times" style="height:${height}px">` +
    Array.from({ length: (de - ds) / 60 + 1 }, (_, i) => `<span style="top:${i * 60 * pxPerMin}px">${fromMinutes(ds + i * 60)}</span>`).join("") + `</div>`;
  for (const d of days) {
    const wd = new Date(d + "T12:00Z").getUTCDay();
    const open = pub.hours.filter(h => +h.weekday === wd).map(h =>
      `<div class="cal-open" style="top:${(toMinutes(h.start) - ds) * pxPerMin}px;height:${(toMinutes(h.end) - toMinutes(h.start)) * pxPerMin}px"></div>`).join("");
    const extraOpen = weekOpenings.filter(o => zonedParts(o.start).date === d).map(o => {
      const a = toMinutes(zonedParts(o.start).time), b = toMinutes(zonedParts(o.end).time) || 1440;
      return `<div class="cal-open extra" style="top:${(a - ds) * pxPerMin}px;height:${(b - a) * pxPerMin}px" title="פתיחה חד-פעמית"></div>`;
    }).join("");
    const lines = Array.from({ length: (de - ds) / 60 - 1 }, (_, i) => `<div class="cal-line" style="top:${(i + 1) * 60 * pxPerMin}px"></div>`).join("");
    const inDay = x => zonedParts(x.start).date === d;
    const blocks = ui.blocks.filter(b => zonedParts(b.start).date <= d && zonedParts(b.end - 1).date >= d).map(b => {
      const s = Math.max(zonedParts(b.start).date === d ? toMinutes(zonedParts(b.start).time) : 0, ds);
      const e = Math.min(zonedParts(b.end - 1).date === d ? toMinutes(zonedParts(b.end).time) || 1440 : 1440, de);
      return e > s ? `<div class="blocked" style="top:${(s - ds) * pxPerMin}px;height:${(e - s) * pxPerMin}px">⛔ ${esc(b.note || "חסום")}</div>` : "";
    }).join("");
    const appts = active.filter(inDay).map(b => {
      const p = placeInDay(b.start, b.end, ds, de);
      return `<button class="appt ${b.source === "admin" ? "admin-made" : ""} ${b.status === "pending" ? "pending" : ""} ${ui.fresh.has(b.id) ? "new" : ""}" data-id="${b.id}"
        style="top:${p.top * height}px;height:${Math.max(p.height * height, 22)}px">
        <b>${b.status === "pending" ? "⏳ " : ""}${zonedParts(b.start).time} · ${esc(b.serviceName)}</b>${esc(b.name)}</button>`;
    }).join("");
    let now = "";
    if (d === today) {
      const m = toMinutes(zonedParts(Date.now()).time);
      if (m > ds && m < de) now = `<div class="cal-now" style="top:${(m - ds) * pxPerMin}px"></div>`;
    }
    html += `<div class="cal-col" style="height:${height}px">${open}${extraOpen}${lines}${blocks}${appts}${now}</div>`;
  }
  $("#cal").innerHTML = html;

  // phone layout: a simple list per day
  const g = groupByDay(ui.bookings);
  $("#agenda").innerHTML = days.map(d => {
    const list = g[d] || [];
    return `<div class="agenda-day"><h4>${esc(dateLabel(d))}${d === today ? " · היום" : ""}</h4>${list.length ? list.map(b => `
      <button class="agenda-item ${b.status === "cancelled" ? "cancelled" : ""} ${b.status === "pending" ? "pending" : ""}" data-id="${b.id}">
        <time>${b.status === "pending" ? "⏳ " : ""}${zonedParts(b.start).time}</time><span><b>${esc(b.name)}</b> · ${esc(b.serviceName)}</span>
      </button>`).join("") : `<p class="hint">אין תורים</p>`}</div>`;
  }).join("");
}

$("#prevWeek").addEventListener("click", () => { ui.week = addDays(ui.week, -7); loadWeek(); });
$("#nextWeek").addEventListener("click", () => { ui.week = addDays(ui.week, 7); loadWeek(); });
$("#thisWeek").addEventListener("click", () => { ui.week = weekStart(todayIn()); loadWeek(); });

/* ---------- booking details ---------- */

function openBooking(id) {
  const b = ui.bookings.find(x => x.id === id);
  if (!b) return;
  ui.fresh.delete(id);
  const service = pub.services.find(s => s.id === b.serviceId);
  $("#bookingDetail").innerHTML = `
    <h3>${esc(b.name)}</h3>
    <div class="detail">
      <div><small>טיפול</small><b>${esc(b.serviceName)}</b></div>
      <div><small>מתי</small><b>${esc(whenLabel(b.start))}</b></div>
      <div><small>משך</small><b>${durationLabel(Math.round((b.end - b.start) / 60000))}</b></div>
      ${service ? `<div><small>מחיר</small><b>${priceLabel(service.price)}</b></div>` : ""}
      <div><small>טלפון</small><b dir="ltr">${esc(b.phone)}</b></div>
      ${b.note ? `<div><small>הערה</small><b>${esc(b.note)}</b></div>` : ""}
      <div><small>נקבע</small><b>${b.source === "admin" ? "ידנית" : "דרך האתר"}${b.status === "cancelled" ? " · בוטל" : b.status === "pending" ? " · ⏳ ממתין לאישור" : " · ✓ מאושר"}</b></div>
    </div>
    <div class="row-actions">
      ${b.status === "pending" ? `<button class="btn btn-primary btn-sm" data-approve-detail="${b.id}">✓ אישור התור</button>` : ""}
      <a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="${waLink(b.phone, reminderMessage({ business: pub.settings.name, service: b.serviceName, start: b.start, name: b.name }))}">💬 תזכורת בוואטסאפ</a>
      <a class="btn btn-ghost btn-sm" href="tel:${esc(b.phone)}">📞 חיוג</a>
      <button class="btn btn-primary btn-sm" data-edit="${b.id}">✏️ עריכה</button>
      ${b.status !== "cancelled" ? `<button class="btn btn-danger btn-sm" data-cancel="${b.id}">${b.status === "pending" ? "דחייה" : "ביטול התור"}</button>` : ""}
      <button class="btn btn-ghost btn-sm" data-close>סגירה</button>
    </div>`;
  $("#bookingDialog").showModal();
  renderWeek();
}

document.addEventListener("click", async e => {
  const appt = e.target.closest("[data-id]");
  if (appt && !e.target.closest("dialog")) return openBooking(appt.dataset.id);
  const ap = e.target.closest("[data-approve-detail]");
  if (ap) { $("#bookingDialog").close(); return approve(ap.dataset.approveDetail); }
  const edit = e.target.closest("[data-edit]");
  if (edit) {
    $("#bookingDialog").close();
    return openBookingForm(ui.bookings.find(x => x.id === edit.dataset.edit));
  }
  const close = e.target.closest("[data-close]");
  if (close) return close.closest("dialog").close();
  const cancel = e.target.closest("[data-cancel]");
  if (cancel) {
    $("#bookingDialog").close();
    const b = ui.bookings.find(x => x.id === cancel.dataset.cancel);
    if (!(await ask(`לבטל את התור של ${b.name} (${whenLabel(b.start)})? השעה תתפנה לאחרות.`))) return;
    try { await api.adminCancel(b.id); toast("התור בוטל"); loadWeek(); } catch (err) { toast(errText(err)); }
  }
});

/* ---------- manual booking ---------- */

function openBookingForm(b = null) {
  const f = $("#manualForm");
  f.reset();
  const services = pub.services.filter(s => s.active || s.id === b?.serviceId);
  f.elements.service.innerHTML = services.map(s => `<option value="${s.id}">${esc(s.name)} · ${durationLabel(s.minutes)}</option>`).join("");
  f.elements.id.value = b?.id || "";
  if (b) {
    const p = zonedParts(b.start);
    if (b.serviceId) f.elements.service.value = b.serviceId;
    f.elements.date.value = p.date;
    f.elements.time.value = p.time;
    f.elements.name.value = b.name;
    f.elements.phone.value = b.phone;
    f.elements.note.value = b.note || "";
  } else {
    f.elements.date.value = todayIn();
  }
  $("#manualTitle").textContent = b ? `עריכת התור של ${b.name}` : "תור ידני (למשל מטלפון)";
  $("#manualError").hidden = true;
  $("#manualDialog").showModal();
}

$("#addBookingBtn").addEventListener("click", () => openBookingForm());

$("#manualForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target.elements;
  const service = pub.services.find(s => s.id === +f.service.value);
  const showErr = m => { $("#manualError").textContent = m; $("#manualError").hidden = false; };
  if (f.name.value.trim().length < 2) return showErr(ERROR_TEXT.bad_name);
  if (!isValidPhone(f.phone.value)) return showErr(ERROR_TEXT.bad_phone);
  const v = { service, start: zonedTime(f.date.value, f.time.value), name: f.name.value, phone: f.phone.value, note: f.note.value.trim() };
  try {
    if (f.id.value) await api.adminUpdate(f.id.value, v);
    else await api.adminBook(v);
    $("#manualDialog").close();
    toast(f.id.value ? "התור עודכן ✓" : "התור נשמר ✓");
    ui.week = weekStart(f.date.value);
    loadWeek();
  } catch (err) {
    showErr(err.message === "taken" ? "השעה הזו כבר תפוסה או חסומה. בחרי שעה אחרת." : errText(err));
  }
});

/* ---------- services ---------- */

function renderServices() {
  $("#servicesBody").innerHTML = pub.services.map(s => row(s)).join("");
  renderAddonsAdmin();
}
const row = s => `
  <tr data-sid="${s.id ?? ""}">
    <td class="wide-cell"><input name="name" value="${esc(s.name)}" placeholder="שם הטיפול" /></td>
    <td class="wide-cell"><input name="description" value="${esc(s.description)}" placeholder="תיאור קצר" /></td>
    <td><input class="num" name="minutes" type="number" min="5" max="480" step="5" value="${s.minutes}" aria-label="דקות" /></td>
    <td><input class="num" name="price" type="number" min="0" step="5" value="${s.price}" aria-label="מחיר" /></td>
    <td><label><input type="checkbox" name="active" ${s.active !== false ? "checked" : ""} /> פעיל</label></td>
    <td><button class="btn btn-primary btn-sm" data-save>שמירה</button> <button class="x" data-del title="מחיקה">✕</button></td>
  </tr>`;

$("#addService").addEventListener("click", () => {
  $("#servicesBody").insertAdjacentHTML("beforeend", row({ name: "", description: "", minutes: 60, price: 100, active: true }));
  $("#servicesBody tr:last-child input").focus();
});

$("#servicesBody").addEventListener("click", async e => {
  const tr = e.target.closest("tr");
  if (!tr) return;
  const id = tr.dataset.sid ? +tr.dataset.sid : null;
  if (e.target.closest("[data-save]")) {
    const v = n => tr.querySelector(`[name=${n}]`);
    const s = { id, name: v("name").value.trim(), description: v("description").value.trim(), minutes: +v("minutes").value, price: +v("price").value, active: v("active").checked };
    if (s.name.length < 2 || !(s.minutes >= 5)) return toast("צריך שם ומשך של לפחות 5 דקות");
    try { await api.saveService(s); pub = await api.loadPublic(); renderServices(); toast("נשמר ✓"); } catch (err) { toast(errText(err)); }
  }
  if (e.target.closest("[data-del]")) {
    if (!id) return tr.remove();
    if (!(await ask("למחוק את הטיפול? תורים קיימים יישארו ביומן."))) return;
    try { await api.deleteService(id); pub = await api.loadPublic(); renderServices(); toast("נמחק"); } catch (err) { toast(errText(err)); }
  }
});

/* ---------- add-ons ---------- */

const addonRow = a => `
  <tr data-aid="${a.id ?? ""}">
    <td class="wide-cell"><input name="name" value="${esc(a.name)}" placeholder="שם התוספת" /></td>
    <td><input class="num" name="price" type="number" min="0" step="5" value="${a.price}" aria-label="מחיר" /></td>
    <td><label><input type="checkbox" name="active" ${a.active !== false ? "checked" : ""} /> פעיל</label></td>
    <td><button class="btn btn-primary btn-sm" data-save>שמירה</button> <button class="x" data-del title="מחיקה">✕</button></td>
  </tr>`;
function renderAddonsAdmin() { $("#addonsBody").innerHTML = (pub.addons || []).map(addonRow).join(""); }
$("#addAddon").addEventListener("click", () => {
  $("#addonsBody").insertAdjacentHTML("beforeend", addonRow({ name: "", price: 10, active: true }));
  $("#addonsBody tr:last-child input").focus();
});
$("#addonsBody").addEventListener("click", async e => {
  const tr = e.target.closest("tr");
  if (!tr) return;
  const id = tr.dataset.aid ? +tr.dataset.aid : null;
  if (e.target.closest("[data-save]")) {
    const v = n => tr.querySelector(`[name=${n}]`);
    const a = { id, name: v("name").value.trim(), price: +v("price").value, active: v("active").checked };
    if (a.name.length < 2) return toast("צריך שם לתוספת");
    try { await api.saveAddon(a); pub = await api.loadPublic(); renderAddonsAdmin(); toast("נשמר ✓"); } catch (err) { toast(errText(err)); }
  }
  if (e.target.closest("[data-del]")) {
    if (!id) return tr.remove();
    if (!(await ask("למחוק את התוספת?"))) return;
    try { await api.deleteAddon(id); pub = await api.loadPublic(); renderAddonsAdmin(); toast("נמחק"); } catch (err) { toast(errText(err)); }
  }
});

/* ---------- opening hours ---------- */

let draftHours = [];
function renderHours() {
  if (!draftHours.length) draftHours = pub.hours.map(h => ({ weekday: +h.weekday, start: h.start, end: h.end }));
  $("#hoursEdit").innerHTML = DAY_NAMES.map((d, wd) => {
    const r = draftHours.map((h, i) => ({ ...h, i })).filter(h => h.weekday === wd).sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
    return `<div class="hours-day"><b>${d}</b><div class="ranges">${r.length ? r.map(h => `
      <span class="range"><input type="time" value="${h.start}" data-i="${h.i}" data-k="start" aria-label="משעה" />–<input type="time" value="${h.end}" data-i="${h.i}" data-k="end" aria-label="עד שעה" /><button class="x" data-rm="${h.i}" aria-label="הסרה">✕</button></span>`).join("")
      : `<span class="closed-tag">סגור</span>`}</div><button class="btn btn-ghost btn-sm" data-add="${wd}">+ טווח</button></div>`;
  }).join("");
}
$("#hoursEdit").addEventListener("input", e => { const i = e.target.dataset.i; if (i !== undefined) draftHours[+i][e.target.dataset.k] = e.target.value; });
$("#hoursEdit").addEventListener("click", e => {
  const add = e.target.closest("[data-add]"), rm = e.target.closest("[data-rm]");
  if (add) {
    const wd = +add.dataset.add;
    const last = draftHours.filter(h => h.weekday === wd).map(h => toMinutes(h.end)).sort((a, b) => b - a)[0];
    const start = last ? Math.min(last + 60, 22 * 60) : 9 * 60;
    draftHours.push({ weekday: wd, start: fromMinutes(start), end: fromMinutes(Math.min(start + 4 * 60, 23 * 60 + 30)) });
    renderHours();
  }
  if (rm) { draftHours.splice(+rm.dataset.rm, 1); renderHours(); }
});
$("#saveHours").addEventListener("click", async () => {
  const bad = draftHours.find(h => toMinutes(h.end) <= toMinutes(h.start));
  if (bad) return toast(`ביום ${DAY_NAMES[bad.weekday]} שעת הסיום מוקדמת משעת ההתחלה`);
  try { await api.saveHours(draftHours); pub = await api.loadPublic(); draftHours = []; renderHours(); renderWeek(); toast("השעות נשמרו ✓"); } catch (err) { toast(errText(err)); }
});

/* ---------- blocked time ---------- */

function renderBlocks() {
  $("#blockForm").elements.date.value ||= todayIn();
  const list = ui.blocksAll ?? ui.blocks;
  $("#blockList").innerHTML = list.length ? list.sort((a, b) => a.start - b.start).map(b => `
    <li><span>⛔ <b>${esc(whenLabel(b.start))}</b> עד ${zonedParts(b.end).date === zonedParts(b.start).date ? zonedParts(b.end).time : esc(whenLabel(b.end))} · ${esc(b.note || "חסום")}</span>
      <button class="x" data-block="${b.id}" aria-label="ביטול החסימה">✕</button></li>`).join("") : `<li class="hint">אין חסימות בשבוע המוצג.</li>`;
}
$("#blockForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target.elements;
  const start = zonedTime(f.date.value, f.from.value || "00:00");
  const end = f.to.value === "23:59" ? zonedTime(addDays(f.date.value, 1), "00:00") : zonedTime(f.date.value, f.to.value);
  if (end <= start) return toast("שעת הסיום צריכה להיות אחרי שעת ההתחלה");
  try {
    await api.addBlock({ start, end, note: f.note.value.trim() });
    toast("נחסם ✓ לקוחות לא יוכלו לקבוע בזמן הזה");
    ui.week = weekStart(f.date.value);
    await loadWeek();
    renderBlocks();
  } catch (err) { toast(errText(err)); }
});
$("#blockList").addEventListener("click", async e => {
  const b = e.target.closest("[data-block]");
  if (!b) return;
  try { await api.deleteBlock(+b.dataset.block); await loadWeek(); renderBlocks(); toast("החסימה בוטלה"); } catch (err) { toast(errText(err)); }
});

/* ---------- one-off openings ---------- */

function renderOpenings() {
  $("#openingForm").elements.date.value ||= todayIn();
  const list = pub.openings || [];
  $("#openingList").innerHTML = list.length ? list.map(o => `
    <li><span>✨ <b>${esc(dateLabel(zonedParts(o.start).date))}</b> · ${zonedParts(o.start).time}–${zonedParts(o.end).time}${o.note ? ` · ${esc(o.note)}` : ""}</span>
      <button class="x" data-opening="${o.id}" aria-label="ביטול הפתיחה">✕</button></li>`).join("") : `<li class="hint">אין פתיחות מיוחדות קרובות.</li>`;
}
$("#openingForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target.elements;
  const start = zonedTime(f.date.value, f.from.value), end = zonedTime(f.date.value, f.to.value);
  if (end <= start) return toast("שעת הסיום צריכה להיות אחרי שעת ההתחלה");
  if (end < Date.now()) return toast("התאריך הזה כבר עבר");
  try {
    await api.addOpening({ start, end, note: f.note.value.trim() });
    pub = await api.loadPublic();
    renderOpenings();
    ui.week = weekStart(f.date.value);
    await loadWeek();
    toast("נפתח ✓ לקוחות יכולות לקבוע בשעות האלה");
  } catch (err) { toast(errText(err)); }
});
$("#openingList").addEventListener("click", async e => {
  const b = e.target.closest("[data-opening]");
  if (!b) return;
  if (!(await ask("לבטל את הפתיחה? תורים שכבר נקבעו בה יישארו ביומן."))) return;
  try { await api.deleteOpening(+b.dataset.opening); pub = await api.loadPublic(); renderOpenings(); renderWeek(); toast("הפתיחה בוטלה"); } catch (err) { toast(errText(err)); }
});

/* ---------- settings ---------- */

function renderSettings() {
  const f = $("#settingsForm").elements, s = pub.settings;
  for (const k of ["name", "tagline", "phone", "instagram", "address", "step", "minNotice", "maxDays", "cancelHours"]) f[k].value = s[k] ?? "";
  f.requireApproval.checked = s.requireApproval !== false;
  f.terms.value = s.terms || "";
  f.compact.checked = s.compact !== false;
  f.hoursNote.value = s.hoursNote || "";
}
$("#settingsForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target.elements;
  if (!isValidPhone(f.phone.value)) return toast(ERROR_TEXT.bad_phone);
  const v = { name: f.name.value.trim(), tagline: f.tagline.value.trim(), phone: f.phone.value, instagram: f.instagram.value.trim(), address: f.address.value.trim(),
    step: +f.step.value, minNotice: +f.minNotice.value, maxDays: +f.maxDays.value, cancelHours: +f.cancelHours.value, requireApproval: f.requireApproval.checked, terms: f.terms.value.trim(), compact: f.compact.checked, hoursNote: f.hoursNote.value.trim() };
  try { await api.saveSettings(v); pub = await api.loadPublic(); $("#bizName").textContent = pub.settings.name; toast("נשמר ✓"); } catch (err) { toast(errText(err)); }
});

/* ---------- start ---------- */

registerSW();
setupInstall($("#installBtn"), $("#iosInstall"));

(async function init() {
  try { api = await createApi(); } catch { toast("אין חיבור לשרת"); return; }
  if (api.mode === "demo") $("#demoHint").hidden = false;
  if (await api.currentUser().catch(() => null)) await showApp();
  else $("#loginView").hidden = false;
  setInterval(() => { if (!$("#appView").hidden) renderWeek(); }, 60000); // keep the "now" line moving
})();
