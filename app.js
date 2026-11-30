/**
 * Customer booking site: service → day & time (only free slots) → details → confirmed.
 */
import { createApi } from "./api.js";
import { PHOTOS } from "./photos.js";
import { setupInstall, registerSW } from "./install.js";
import {
  generateSlots, upcomingDays, zonedTime, addDays, validateBooking, ERROR_TEXT, DAY_SHORT, DAY_NAMES,
  priceLabel, dateLabel, whenLabel, waLink, bookingMessage, googleCalendarLink, icsFile,
  toMinutes, isValidPhone, normalizePhone, todayIn, mapQuery, addonsNote, totalPrice, zonedParts
} from "./logic.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MINE_KEY = "nails-mine";

let api, data;
const ui = { service: null, date: null, slot: null, busy: [], refresh: null, last: null, pick: 0 };

/* ---------- helpers ---------- */

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3800);
}

function ask(text) {
  const d = $("#confirmDialog");
  $("#confirmText").textContent = text;
  if (typeof d.showModal !== "function") return Promise.resolve(true);
  d.showModal();
  return new Promise(res => d.addEventListener("close", () => res(d.returnValue === "yes"), { once: true }));
}

const errText = e => ERROR_TEXT[e?.message] || ERROR_TEXT.network;

function readMine() { try { return JSON.parse(localStorage.getItem(MINE_KEY)) || []; } catch { return []; } }
function writeMine(list) { try { localStorage.setItem(MINE_KEY, JSON.stringify(list)); } catch { /* ignore */ } }

/* ---------- steps ---------- */

function go(step) {
  for (const p of $$(".step-panel")) p.hidden = p.dataset.panel !== String(step);
  const n = step === "done" ? 4 : +step;
  for (const li of $$("#steps li")) {
    li.classList.toggle("on", +li.dataset.step === n);
    li.classList.toggle("past", +li.dataset.step < n);
  }
  clearInterval(ui.refresh);
  if (step === 2) ui.refresh = setInterval(() => loadSlots(true), 30000);
  $("#book").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------- step 1: services ---------- */

function renderServices() {
  const list = data.services.filter(s => s.active);
  $("#services").innerHTML = list.length ? list.map(s => `
    <button class="service" type="button" data-id="${s.id}">
      <b>${esc(s.name)}</b>
      <span class="service-desc">${esc(s.description)}</span>
      <span class="service-meta"><strong>${priceLabel(s.price)}</strong></span>
    </button>`).join("") : `<p class="empty">כרגע אין טיפולים זמינים להזמנה.</p>`;
  $("#priceList").innerHTML = list.map(s => `
    <li><span><b>${esc(s.name)}</b>${s.description ? `<small>${esc(s.description)}</small>` : ""}</span><i></i><strong>${priceLabel(s.price)}</strong></li>`).join("");
  const extras = activeAddons();
  $("#addonsTitle").hidden = !extras.length;
  $("#addonPriceList").innerHTML = extras.map(a => `<li><span><b>${esc(a.name)}</b></span><i></i><strong>+ ${priceLabel(a.price)}</strong></li>`).join("");
}

$("#services").addEventListener("click", e => {
  const b = e.target.closest(".service");
  if (!b) return;
  ui.service = data.services.find(s => s.id === +b.dataset.id);
  ui.slot = null;
  renderChosen();
  renderDays();
  go(2);
});

function renderChosen() {
  const s = ui.service;
  $("#chosenService").innerHTML = `
    <span>💅 <b>${esc(s.name)}</b> · ${priceLabel(s.price)}</span>
    <button type="button" class="link" data-back="1">החלפת טיפול</button>`;
}

/* ---------- step 2: day & time ---------- */

function renderDays() {
  const days = upcomingDays(data.hours, data.settings.maxDays, undefined, undefined, data.openings || []);
  if (!ui.date || !days.some(d => d.date === ui.date && d.open)) ui.date = days.find(d => d.open)?.date ?? null;
  $("#days").innerHTML = days.map(d => {
    const [, m, dd] = d.date.split("-");
    return `<button type="button" class="day ${d.date === ui.date ? "on" : ""}" data-date="${d.date}" ${d.open ? "" : "disabled"}
      role="option" aria-selected="${d.date === ui.date}" aria-label="${esc(dateLabel(d.date))}${d.open ? "" : " (סגור)"}">
      <small>${d.isToday ? "היום" : DAY_SHORT[d.weekday]}</small><b>${+dd}</b><small>${+m}/</small>
    </button>`;
  }).join("");
  autoPickDay(days);
}

/** Start on the first day that still has a free time (today may already be full or over). */
async function autoPickDay(days) {
  const open = days.filter(d => d.open).map(d => d.date);
  const token = ++ui.pick; // a click by the customer (or a new search) stops this scan
  for (let i = open.indexOf(ui.date); i >= 0 && i < Math.min(open.length, 14); i++) {
    if (token !== ui.pick) return;
    ui.date = open[i];
    $$("#days .day").forEach(x => { const on = x.dataset.date === ui.date; x.classList.toggle("on", on); x.setAttribute("aria-selected", on); });
    if (await loadSlots() !== 0) break;
  }
  $("#days .day.on")?.scrollIntoView({ block: "nearest", inline: "center" });
}

$("#days").addEventListener("click", e => {
  const b = e.target.closest(".day:not([disabled])");
  if (!b) return;
  ui.pick++;
  ui.date = b.dataset.date;
  $$("#days .day").forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", x === b); });
  loadSlots();
});

async function loadSlots(quiet = false) {
  if (!ui.date || !ui.service) {
    $("#slots").innerHTML = `<p class="empty">אין ימים פתוחים בקרוב.</p>`;
    return 0;
  }
  const date = ui.date;
  if (!quiet) $("#slots").innerHTML = `<div class="slots-loading">${'<span class="skeleton chip"></span>'.repeat(8)}</div>`;
  try {
    const from = zonedTime(date, "00:00"), to = zonedTime(addDays(date, 1), "00:00");
    ui.busy = await api.busy(from, to);
  } catch {
    if (!quiet) $("#slots").innerHTML = `<p class="empty">${ERROR_TEXT.network}</p>`;
    return null;
  }
  if (date !== ui.date) return null; // the user already picked another day
  const slots = generateSlots({
    date, hours: data.hours, openings: data.openings || [], minutes: ui.service.minutes, busy: ui.busy, compact: data.settings.compact !== false,
    step: data.settings.step, minNotice: data.settings.minNotice
  });
  $("#slotsTitle").textContent = `שעות פנויות ב${dateLabel(date)}:`;
  if (!slots.length) {
    $("#slots").innerHTML = `<p class="empty">😔 אין שעות פנויות ביום הזה ל${esc(ui.service.name)}. נסי יום אחר.</p>`;
    return 0;
  }
  const groups = [["בוקר", 0, 12 * 60], ["צהריים", 12 * 60, 17 * 60], ["ערב", 17 * 60, 24 * 60]];
  $("#slots").innerHTML = groups.map(([title, a, b]) => {
    const g = slots.filter(s => toMinutes(s.label) >= a && toMinutes(s.label) < b);
    return g.length ? `<div class="slot-group"><h4>${title}</h4><div class="slot-grid">${g.map(s =>
      `<button type="button" class="slot" data-start="${s.start}">${s.label}</button>`).join("")}</div></div>` : "";
  }).join("");
  return slots.length;
}

$("#slots").addEventListener("click", e => {
  const b = e.target.closest(".slot");
  if (!b) return;
  ui.slot = +b.dataset.start;
  renderSummary();
  go(3);
  setTimeout(() => $("#bookForm [name=name]").focus({ preventScroll: true }), 350);
});

document.addEventListener("visibilitychange", () => { if (!document.hidden && !$('[data-panel="2"]').hidden) loadSlots(true); });

/* ---------- step 3: details ---------- */

const activeAddons = () => (data.addons || []).filter(a => a.active !== false).sort((a, b) => a.sort - b.sort);
const chosenAddons = () => activeAddons().filter(a => $(`#addonList input[value="${a.id}"]`)?.checked);

function renderAddons() {
  const list = activeAddons();
  $("#addonsBox").hidden = !list.length;
  $("#addonList").innerHTML = list.map(a => `
    <label class="addon"><input type="checkbox" value="${a.id}" /><span>${esc(a.name)}</span><b>+ ${priceLabel(a.price)}</b></label>`).join("");
}
$("#addonList").addEventListener("change", () => renderTotal());
function renderTotal() {
  const el = $("#summaryPrice");
  if (el) el.textContent = priceLabel(totalPrice(ui.service, chosenAddons()));
}

function renderSummary() {
  const s = ui.service;
  $("#summary").innerHTML = `
    <div><small>טיפול</small><b>${esc(s.name)}</b></div>
    <div><small>מתי</small><b>${esc(whenLabel(ui.slot))}</b></div>
    <div><small>מחיר</small><b id="summaryPrice">${priceLabel(s.price)}</b></div>
    <button type="button" class="link" data-back="2">שינוי</button>`;
  $("#formError").hidden = true;
}

function showError(msg) { const e = $("#formError"); e.textContent = msg; e.hidden = false; }

$("#bookForm").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target.elements;
  const extras = chosenAddons();
  const name = f.name.value.trim(), phone = f.phone.value;
  const note = [addonsNote(extras), f.note.value.trim()].filter(Boolean).join(" · ").slice(0, 300);
  const code = validateBooking({ service: ui.service, start: ui.slot, name, phone },
    { hours: data.hours, openings: data.openings || [], busy: [], minNotice: data.settings.minNotice, maxDays: data.settings.maxDays });
  if (code) { showError(ERROR_TEXT[code]); (code === "bad_phone" ? f.phone : f.name).focus(); return; }
  if (!$("#termsCheckRow").hidden && !f.terms.checked) { showError("צריך לאשר את התקנון כדי לקבוע תור."); return; }
  const btn = $("#submitBtn");
  btn.disabled = true; btn.textContent = "קובעת…";
  try {
    const id = await api.book({ serviceId: ui.service.id, start: ui.slot, name, phone, note });
    const serviceName = extras.length ? `${ui.service.name} + ${extras.map(a => a.name).join(" + ")}` : ui.service.name;
    const b = { id, phone: normalizePhone(phone), name, serviceName, start: ui.slot, end: ui.slot + ui.service.minutes * 60000 };
    writeMine([...readMine().filter(x => x.start > Date.now() - 86400000), b]);
    try { localStorage.setItem("nails-me", JSON.stringify({ name, phone })); } catch { /* ignore */ }
    ui.last = b;
    renderDone(b);
    renderNextSlot();
    renderMine();
  } catch (err) {
    if (err.message === "taken" || err.message === "too_soon") {
      toast(ERROR_TEXT[err.message]);
      go(2);
      loadSlots();
    } else {
      showError(errText(err));
    }
  } finally {
    btn.disabled = false; btn.textContent = "קביעת התור ✓";
  }
});

/* ---------- done ---------- */

function renderDone(b) {
  const st = data.settings;
  const pending = st.requireApproval !== false;
  $("#doneIcon").textContent = pending ? "⏳" : "✓";
  $("#doneIcon").classList.toggle("pending", pending);
  $("#doneTitle").textContent = pending ? "הבקשה נשלחה!" : "התור נקבע!";
  $("#doneHint").textContent = pending
    ? `השעה שמורה עבורך ואף אחת אחרת לא יכולה לקבוע אותה. ${st.name} תאשר את התור בהקדם ותשלח לך הודעה. כדי שהיא תראה מיד:`
    : "התור נשמר ואף אחת אחרת לא יכולה לקבוע אותו. רק עוד צעד קטן:";
  $("#doneWaText").textContent = pending ? "שליחת הבקשה בוואטסאפ" : "שליחת אישור בוואטסאפ";
  const msg = bookingMessage({ business: st.name, service: b.serviceName, start: b.start, name: b.name, phone: b.phone });
  $("#doneWa").href = waLink(st.phone, pending ? msg.replace("קבעתי תור דרך האתר:", "ביקשתי תור דרך האתר (ממתין לאישור שלך):") : msg);
  const title = `${b.serviceName} · ${st.name}`;
  $("#doneGcal").href = googleCalendarLink({ title, start: b.start, end: b.end, details: `תור ל${b.serviceName}`, location: st.address });
  go("done");
}

$("#doneIcs").addEventListener("click", () => {
  const b = ui.last, st = data.settings;
  const blob = new Blob([icsFile({ id: b.id, title: `${b.serviceName} · ${st.name}`, start: b.start, end: b.end, location: st.address })], { type: "text/calendar" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "tor.ics" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

$("#again").addEventListener("click", () => { ui.service = null; ui.slot = null; $("#bookForm").reset(); prefill(); go(1); });

document.addEventListener("click", e => {
  const back = e.target.closest("[data-back]");
  if (back) go(+back.dataset.back);
});

/* ---------- my bookings ---------- */

async function renderMine() {
  const fresh = await Promise.all(readMine().map(b => api.myBooking(b.id).catch(() => undefined)));
  // forget appointments that are over or no longer exist; ones the studio cancelled stay, so she sees it
  const mine = readMine();
  const statusOf = new Map(mine.map((b, i) => [b.id, fresh[i]?.status]));
  const keep = mine.filter((b, i) => b.end > Date.now() && fresh[i] !== null);
  writeMine(keep);
  const list = keep.sort((a, b) => a.start - b.start);
  $("#mine").hidden = !list.length;
  if (!list.length) return;
  const st = data.settings, limit = st.cancelHours * 3600000;
  $("#mineList").innerHTML = list.map(b => {
    const canCancel = b.start - Date.now() > limit;
    const wa = waLink(st.phone, `היי ${st.name}, אני צריכה לבטל את התור שלי:\n✨ ${b.serviceName}\n📅 ${whenLabel(b.start)}\n👤 ${b.name || ""}\nמצטערת 🙏`);
    const status = statusOf.get(b.id);
    if (status === "cancelled") {
      return `<li class="cancelled">
      <span><b>${esc(b.serviceName)}</b><small>${esc(whenLabel(b.start))}</small></span>
      <span class="status-tag no">✕ התור לא אושר / בוטל</span>
      <a class="btn btn-wa btn-sm" href="${waLink(st.phone, `היי ${st.name}, אשמח לקבוע מועד אחר ל${b.serviceName} 🙂`)}" target="_blank" rel="noopener">💬 מועד אחר</a>
    </li>`;
    }
    const tag = status === "pending" ? `<span class="status-tag wait">⏳ ממתין לאישור</span>` : status === "booked" ? `<span class="status-tag ok">✓ מאושר</span>` : "";
    return `<li>
      <span><b>${esc(b.serviceName)}</b><small>${esc(whenLabel(b.start))}</small></span>
      ${tag}
      ${canCancel
        ? `<button type="button" class="btn btn-ghost btn-sm" data-cancel="${b.id}">ביטול התור</button>`
        : `<a class="btn btn-wa btn-sm" href="${wa}" target="_blank" rel="noopener" title="פחות מ-${st.cancelHours} שעות לפני התור">💬 ביטול בוואטסאפ</a>`}
    </li>`;
  }).join("") + (st.cancelHours ? `<li class="mine-note">אפשר לבטל כאן עד ${st.cancelHours} שעות לפני התור. אחרי זה, בהודעה בוואטסאפ.</li>` : "");
}

$("#mineList").addEventListener("click", async e => {
  const b = e.target.closest("[data-cancel]");
  if (!b) return;
  const mine = readMine().find(x => x.id === b.dataset.cancel);
  if (!mine || !(await ask(`לבטל את התור ל${mine.serviceName}, ${whenLabel(mine.start)}?`))) return;
  try {
    await api.cancel(mine.id, mine.phone);
    writeMine(readMine().filter(x => x.id !== mine.id));
    toast("התור בוטל ✓ השעה התפנתה לאחרות 🌸");
    renderMine();
    renderNextSlot();
    if (!$('[data-panel="2"]').hidden) loadSlots(true);
  } catch (err) {
    toast(errText(err));
  }
});

/* ---------- info ---------- */

function renderInfo() {
  const st = data.settings;
  document.title = `${st.name} ${st.tagline} · ציפורניים וגבות · קביעת תור`;
  for (const el of $$("[data-bind]")) el.textContent = st[el.dataset.bind] ?? "";
  const wa = waLink(st.phone, `היי ${st.name}, יש לי שאלה 🙂`);
  $("#heroWa").href = wa; $("#waLink").href = wa;
  $("#brandPhone").textContent = st.phone.replace(/^(\d{3})(\d+)$/, "$1-$2");
  $("#brandPhone").href = `tel:${st.phone}`;
  $("#mapLink").href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery(st.address))}`;
  $("#mapLink").hidden = !st.address;
  $("#igLink").hidden = !st.instagram;
  if (st.instagram) $("#igLink").href = st.instagram.startsWith("http") ? st.instagram : `https://instagram.com/${st.instagram.replace(/^@/, "")}`;
  $("#hoursTable").innerHTML = DAY_NAMES.map((d, wd) => {
    const r = data.hours.filter(h => +h.weekday === wd).sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
    const today = new Date().getDay() === wd;
    return `<tr class="${today ? "today" : ""}"><th>${d}</th><td>${r.length ? r.map(h => `${h.start}–${h.end}`).join(" · ") : "סגור"}</td></tr>`;
  }).join("");
  const note = (st.hoursNote || "").trim();
  $("#hoursNote").hidden = !note;
  $("#hoursNote").textContent = note;
  $("#hoursNote").href = waLink(st.phone, `היי ${st.name}, אשמח לקבוע תור בערב 🌙`);
  const extra = (data.openings || []).slice(0, 4);
  $("#extraHours").hidden = !extra.length;
  $("#extraHours").innerHTML = extra.length ? `<b>✨ שעות נוספות בקרוב</b>` + extra.map(o =>
    `<span>${esc(dateLabel(zonedParts(o.start).date))} · ${zonedParts(o.start).time}–${zonedParts(o.end).time}</span>`).join("") : "";
}

function prefill() {
  if (data?.settings) $("#bookForm [name=terms]").checked = termsAgreed(); // a reset form keeps her earlier agreement
  try {
    const me = JSON.parse(localStorage.getItem("nails-me"));
    if (me) { $("#bookForm [name=name]").value = me.name || ""; $("#bookForm [name=phone]").value = me.phone || ""; }
  } catch { /* ignore */ }
}

$("#bookForm [name=phone]").addEventListener("blur", e => {
  if (e.target.value && !isValidPhone(e.target.value)) showError(ERROR_TEXT.bad_phone);
});

/* ---------- terms ---------- */

// the terms open every time the site is opened; agreeing once is enough for this visit
let agreedThisVisit = false;
const termsAgreed = () => agreedThisVisit;

function renderTerms() {
  const t = (data.settings.terms || "").trim();
  $("#termsCheckRow").hidden = !t;
  $$("[data-open-terms]").forEach(b => { b.closest("p")?.toggleAttribute("hidden", !t); });
  if (!t) return;
  const [title, ...lines] = t.split("\n");
  $("#termsTitle").textContent = title.trim() || "תקנון";
  $("#termsText").innerHTML = lines.filter(l => l.trim()).map(l => `<p>${esc(l.trim())}</p>`).join("");
  $("#bookForm [name=terms]").checked = termsAgreed();
}
function openTerms() {
  const d = $("#termsDialog");
  if (typeof d.showModal === "function" && !d.open) d.showModal();
}
$("#termsDialog").addEventListener("close", () => {
  if ($("#termsDialog").returnValue !== "ok") return; // closed with Esc: not an agreement
  agreedThisVisit = true;
  $("#bookForm [name=terms]").checked = true;
});
document.addEventListener("click", e => { if (e.target.closest("[data-open-terms]")) { e.preventDefault(); openTerms(); } });

/* ---------- photos ---------- */

const PAGE = 12;
const gallery = { cat: "all", shown: PAGE };
const galleryPhotos = () => PHOTOS.filter(p => p && p.src && p.gallery !== false && (gallery.cat === "all" || p.cat === gallery.cat));

function renderPhotos() {
  const hero = PHOTOS.filter(p => p && p.src && p.hero);
  $$(".arch[data-photo]").forEach(fig => {
    const p = hero[+fig.dataset.photo];
    if (!p) return;
    fig.classList.add("has-photo");
    fig.innerHTML = `<img src="${esc(p.src)}" alt="${esc(p.alt || "")}" loading="eager" />`;
  });
  const all = PHOTOS.filter(p => p && p.src && p.gallery !== false);
  $("#gallery").hidden = all.length < 3; // a gallery of one or two looks empty
  const cats = new Set(all.map(p => p.cat).filter(Boolean));
  $("#galleryTabs").hidden = cats.size < 2;
  renderGallery();
}

function renderGallery() {
  const list = galleryPhotos();
  $("#galleryGrid").innerHTML = list.slice(0, gallery.shown).map((p, i) =>
    `<button type="button" class="shot ${p.wide ? "wide" : ""}" data-shot="${i}" aria-label="${esc(p.alt || "תמונה")}"><img src="${esc(p.src)}" alt="${esc(p.alt || "")}" loading="lazy" /></button>`).join("");
  $("#galleryMore").hidden = list.length <= gallery.shown;
  $$("#galleryTabs button").forEach(b => b.classList.toggle("on", b.dataset.cat === gallery.cat));
}

$("#galleryTabs").addEventListener("click", e => {
  const b = e.target.closest("[data-cat]");
  if (!b) return;
  gallery.cat = b.dataset.cat;
  gallery.shown = PAGE;
  renderGallery();
});
$("#galleryMore").addEventListener("click", () => { gallery.shown += PAGE; renderGallery(); });

let lightboxAt = 0;
function showLightbox(i) {
  const list = galleryPhotos();
  lightboxAt = (i + list.length) % list.length;
  $("#lightboxImg").src = list[lightboxAt].src;
  $("#lightboxImg").alt = list[lightboxAt].alt || "";
}
$("#galleryGrid").addEventListener("click", e => {
  const b = e.target.closest(".shot");
  if (!b) return;
  showLightbox(+b.dataset.shot);
  $("#lightbox").showModal();
});
$("#lightbox").addEventListener("click", e => {
  if (e.target.id === "lightbox") return e.target.close();
  const nav = e.target.closest("[data-nav]");
  if (nav) { e.preventDefault(); showLightbox(lightboxAt + +nav.dataset.nav); }
});
$("#lightbox").addEventListener("keydown", e => {
  if (e.key === "ArrowLeft") showLightbox(lightboxAt + 1);   // RTL: left = next
  if (e.key === "ArrowRight") showLightbox(lightboxAt - 1);
});

/* ---------- the next free time, live, in the hero ---------- */

let next = null;
async function renderNextSlot() {
  const service = data.services.find(s => s.active);
  if (!service) return;
  const days = upcomingDays(data.hours, Math.min(14, data.settings.maxDays), undefined, undefined, data.openings || []).filter(d => d.open);
  if (!days.length) return;
  let busy;
  try { busy = await api.busy(zonedTime(days[0].date, "00:00"), zonedTime(addDays(days[days.length - 1].date, 1), "00:00")); } catch { return; }
  for (const d of days) {
    const slot = generateSlots({ date: d.date, hours: data.hours, openings: data.openings || [], compact: data.settings.compact !== false, minutes: service.minutes, busy, step: data.settings.step, minNotice: data.settings.minNotice })[0];
    if (!slot) continue;
    const today = todayIn();
    const when = d.date === today ? "היום" : d.date === addDays(today, 1) ? "מחר" : `יום ${DAY_NAMES[d.weekday]}`;
    next = { service, date: d.date };
    $("#nextSlotWhen").textContent = `${when} · ${slot.label}`;
    $("#nextSlotWhat").textContent = service.name;
    $("#nextSlot").hidden = false;
    return;
  }
  $("#nextSlot").hidden = true;
}

$("#nextSlot").addEventListener("click", () => {
  if (!next) return;
  ui.service = next.service;
  ui.date = next.date;
  ui.slot = null;
  renderChosen();
  renderDays();
  go(2);
});

/* ---------- start ---------- */

registerSW();

(async function init() {
  try {
    api = await createApi();
    data = await api.loadPublic();
  } catch {
    $("#services").innerHTML = `<p class="empty">${ERROR_TEXT.network}</p>`;
    return;
  }
  if (api.mode === "demo") $("#demoBanner").hidden = false;
  setupInstall($("#installBtn"), $("#iosInstall"));
  renderInfo();
  renderTerms();
  if ((data.settings.terms || "").trim()) openTerms();
  renderPhotos();
  renderServices();
  renderAddons();
  renderNextSlot();
  renderMine();
  prefill();
})();
