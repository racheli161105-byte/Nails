/**
 * Pure booking logic: salon time zone, slot generation, validation, links.
 * No DOM and no network, so it is fully unit-tested (logic.test.js).
 * The same rules are enforced again on the server in schema.sql.
 */

export const TZ = "Asia/Jerusalem";
export const DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
export const DAY_SHORT = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
const MIN = 60 * 1000;

/* ---------- time zone helpers (the salon is in Israel, whatever the visitor's clock says) ---------- */

const partsFmt = new Map();
function fmt(tz) {
  if (!partsFmt.has(tz)) {
    partsFmt.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", weekday: "short",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    }));
  }
  return partsFmt.get(tz);
}
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of an instant in the salon's time zone. */
export function zonedParts(ms, tz = TZ) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    weekday: WD[p.weekday],
    seconds: +p.second
  };
}

function offsetAt(ms, tz) {
  const p = zonedParts(ms, tz);
  const [y, m, d] = p.date.split("-").map(Number);
  const [hh, mm] = p.time.split(":").map(Number);
  return Date.UTC(y, m - 1, d, hh, mm, p.seconds) - Math.floor(ms / 1000) * 1000;
}

/** The instant (ms) at which the salon's clock shows dateStr timeStr. Handles daylight saving. */
export function zonedTime(dateStr, timeStr, tz = TZ) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = timeStr.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off = offsetAt(guess, tz);
  let t = guess - off;
  const off2 = offsetAt(t, tz);
  if (off2 !== off) t = guess - off2;
  return t;
}

export const todayIn = (now = Date.now(), tz = TZ) => zonedParts(now, tz).date;

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export const weekdayOf = dateStr => new Date(dateStr + "T12:00:00Z").getUTCDay();

/** Sunday of the week containing dateStr (Israeli weeks start on Sunday). */
export const weekStart = dateStr => addDays(dateStr, -weekdayOf(dateStr));

export const toMinutes = hhmm => { const [h, m] = String(hhmm).split(":").map(Number); return h * 60 + (m || 0); };
export const fromMinutes = mins => `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

/* ---------- slots ---------- */

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;

/**
 * Free start times for one service on one day.
 * hours: [{weekday, start:"09:00", end:"14:00"}] (several ranges per day allowed)
 * busy:  [{start, end}] in ms — booked appointments and blocked time
 */
export function generateSlots({ date, hours, minutes, busy = [], now = Date.now(), step = 15, minNotice = 60, tz = TZ, openings = [], compact = false }) {
  if (!minutes || minutes <= 0) return [];
  if (compact) return compactSlots({ date, hours, minutes, busy, now, minNotice, tz, openings });
  const ranges = rangesForDay(date, hours, openings, tz);
  const earliest = now + minNotice * MIN;
  const out = [];
  const seen = new Set();
  for (const r of ranges) {
    const from = toMinutes(r.start), to = toMinutes(r.end);
    for (let m = from; m + minutes <= to; m += step) {
      const label = fromMinutes(m);
      const start = zonedTime(date, label, tz);
      const end = start + minutes * MIN;
      if (start < earliest) continue;
      if (busy.some(b => overlaps(start, end, b.start, b.end))) continue;
      if (seen.has(start)) continue;
      seen.add(start);
      out.push({ label, start, end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * "No gaps" mode: appointments chain back to back.
 * In every free stretch of the day (between opening, existing appointments and closing)
 * the offered times are the stretch's start, then start + one treatment, and so on;
 * plus a time that ends exactly when the next appointment begins.
 * E.g. a 90-minute treatment on an empty morning from 09:00: 09:00, 10:30, 12:00, 13:30.
 */
export function compactSlots({ date, hours, minutes, busy = [], now = Date.now(), minNotice = 60, tz = TZ, openings = [] }) {
  const earliest = now + minNotice * MIN;
  const dayStart = zonedTime(date, "00:00", tz);
  const toMin = ms => Math.round((ms - dayStart) / MIN);
  const taken = busy.map(b => ({ s: toMin(b.start), e: toMin(b.end) })).sort((a, b) => a.s - b.s);
  const out = new Map();
  const add = m => {
    const start = zonedTime(date, fromMinutes(m), tz);
    if (start >= earliest && !out.has(start)) out.set(start, { label: fromMinutes(m), start, end: start + minutes * MIN });
  };
  for (const r of rangesForDay(date, hours, openings, tz)) {
    const from = toMinutes(r.start), to = toMinutes(r.end);
    // free stretches inside this range
    let cursor = from;
    const stretches = [];
    for (const t of taken) {
      if (t.e <= cursor || t.s >= to) continue;
      if (t.s > cursor) stretches.push({ s: cursor, e: Math.min(t.s, to), beforeBooking: t.s < to });
      cursor = Math.max(cursor, t.e);
    }
    if (cursor < to) stretches.push({ s: cursor, e: to, beforeBooking: false });
    for (const st of stretches) {
      for (let m = st.s; m + minutes <= st.e; m += minutes) add(m);
      if (st.beforeBooking && st.e - minutes >= st.s) add(st.e - minutes); // ends right as the next one starts
    }
  }
  return [...out.values()].sort((a, b) => a.start - b.start);
}

/**
 * Working ranges for one date: the weekly hours for that weekday, plus any one-off
 * openings that fall on that date. openings: [{start, end}] in ms.
 */
export function rangesForDay(date, hours, openings = [], tz = TZ) {
  const wd = weekdayOf(date);
  const weekly = hours.filter(h => +h.weekday === wd).map(h => ({ start: h.start, end: h.end }));
  const extra = openings.filter(o => zonedParts(o.start, tz).date === date).map(o => {
    const e = zonedParts(o.end, tz);
    return { start: zonedParts(o.start, tz).time, end: e.date === date ? e.time : "24:00" };
  });
  return [...weekly, ...extra].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
}

/** Does the day have any working hours at all? (used to grey out closed days) */
export const isOpenDay = (dateStr, hours, openings = [], tz = TZ) =>
  hours.some(h => +h.weekday === weekdayOf(dateStr)) || openings.some(o => zonedParts(o.start, tz).date === dateStr);

/** The next n calendar days from today, with an "open" flag. */
export function upcomingDays(hours, n = 21, now = Date.now(), tz = TZ, openings = []) {
  const first = todayIn(now, tz);
  return Array.from({ length: n }, (_, i) => {
    const date = addDays(first, i);
    return { date, weekday: weekdayOf(date), open: isOpenDay(date, hours, openings, tz), isToday: i === 0 };
  });
}

/* ---------- validation (mirrors the book() function in schema.sql) ---------- */

export function normalizePhone(raw) {
  let d = String(raw ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+972")) d = "0" + d.slice(4);
  else if (d.startsWith("972") && d.length >= 11) d = "0" + d.slice(3);
  return d.replace(/\D/g, "");
}
export const isValidPhone = raw => /^0\d{8,9}$/.test(normalizePhone(raw));

/**
 * Returns null when the booking is allowed, or an error code:
 * no_service · bad_name · bad_phone · too_soon · too_far · closed · taken
 */
export function validateBooking({ service, start, name, phone }, { hours, busy = [], now = Date.now(), minNotice = 60, maxDays = 30, tz = TZ, openings = [] }) {
  if (!service || service.active === false) return "no_service";
  const nm = String(name ?? "").trim();
  if (nm.length < 2 || nm.length > 60) return "bad_name";
  if (!isValidPhone(phone)) return "bad_phone";
  if (start < now + minNotice * MIN) return "too_soon";
  if (start > now + maxDays * 24 * 60 * MIN) return "too_far";
  const end = start + service.minutes * MIN;
  const s = zonedParts(start, tz), e = zonedParts(end - 1, tz);
  if (s.date !== e.date) return "closed";
  const sm = toMinutes(s.time), em = sm + service.minutes;
  const inHours = hours.some(h => +h.weekday === s.weekday && toMinutes(h.start) <= sm && em <= toMinutes(h.end));
  const inOpening = openings.some(o => o.start <= start && end <= o.end);
  if (!inHours && !inOpening) return "closed";
  if (busy.some(b => overlaps(start, end, b.start, b.end))) return "taken";
  return null;
}

export const ERROR_TEXT = {
  no_service: "הטיפול הזה כבר לא זמין. בחרי טיפול אחר.",
  bad_name: "צריך לכתוב שם (לפחות 2 אותיות).",
  bad_phone: "מספר הטלפון לא נראה תקין. למשל: 050-1234567",
  too_soon: "השעה הזו קרובה מדי. בחרי שעה מאוחרת יותר.",
  too_far: "אפשר לקבוע תור עד חודש מראש.",
  closed: "בשעה הזו הסטודיו סגור.",
  taken: "אופס, מישהי תפסה את התור הזה הרגע 😅 בחרי שעה אחרת.",
  network: "אין חיבור לשרת. בודקים את האינטרנט ומנסים שוב.",
  not_found: "התור לא נמצא.",
  too_late: "כבר אי אפשר לבטל את התור הזה דרך האתר. כתבי לנו בוואטסאפ."
};

/* ---------- add-ons ---------- */

/** The add-ons line saved with the booking, e.g. "תוספות: פרנץ׳ (+₪10)". Empty when none. */
export function addonsNote(chosen) {
  if (!chosen?.length) return "";
  return "תוספות: " + chosen.map(a => `${a.name} (+₪${a.price})`).join(", ");
}

/** Service price plus chosen add-ons. */
export const totalPrice = (service, chosen = []) => (service?.price || 0) + chosen.reduce((s, a) => s + (a.price || 0), 0);

/* ---------- labels ---------- */

export function durationLabel(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return `${m} דק׳`;
  const hp = h === 1 ? "שעה" : h === 2 ? "שעתיים" : `${h} שעות`;
  if (!m) return hp;
  if (m === 30) return `${hp} וחצי`;
  if (m === 15) return `${hp} ורבע`;
  return `${hp} ו-${m} דק׳`;
}

export const priceLabel = p => (p > 0 ? `₪${Number(p).toLocaleString("he-IL")}` : "לפי התאמה");

const heDate = new Map();
export function dateLabel(dateStr, { withDay = true } = {}) {
  const key = withDay ? "d" : "n";
  if (!heDate.has(key)) heDate.set(key, new Intl.DateTimeFormat("he-IL", { timeZone: "UTC", day: "numeric", month: "long" }));
  const txt = heDate.get(key).format(new Date(dateStr + "T12:00:00Z"));
  return withDay ? `יום ${DAY_NAMES[weekdayOf(dateStr)]}, ${txt}` : txt;
}

export function whenLabel(ms, tz = TZ) {
  const p = zonedParts(ms, tz);
  return `${dateLabel(p.date)} בשעה ${p.time}`;
}

/** Maps can't find "floor 3, apt 9": keep only street, number and city for the map search. */
export const mapQuery = address => String(address ?? "")
  .replace(/,?\s*(קומה|דירה|כניסה)\s*[^\s,]+/g, "")
  .replace(/\s*,\s*,/g, ",").replace(/^\s*,|,\s*$/g, "").replace(/\s{2,}/g, " ").trim();

/* ---------- WhatsApp & calendar ---------- */

/** wa.me wants the international form without + : 050… → 97250… */
export function waNumber(phone) {
  const d = normalizePhone(phone);
  return d.startsWith("0") ? "972" + d.slice(1) : d;
}
export const waLink = (phone, text) => `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(text)}`;

export function bookingMessage({ business, service, start, name, phone, tz = TZ }) {
  return [
    `היי ${business} 💅`,
    `קבעתי תור דרך האתר:`,
    `✨ ${service}`,
    `📅 ${whenLabel(start, tz)}`,
    `👤 ${name} · ${normalizePhone(phone)}`,
    `תודה!`
  ].join("\n");
}

export function reminderMessage({ business, service, start, name, tz = TZ }) {
  return `היי ${name} 🌸\nתזכורת לתור שלך ב-${business}:\n✨ ${service}\n📅 ${whenLabel(start, tz)}\nמחכה לך!`;
}

export function approvedMessage({ business, service, start, name, address = "", tz = TZ }) {
  return `היי ${name} 🌸\nהתור שלך ב-${business} אושר ✓\n✨ ${service}\n📅 ${whenLabel(start, tz)}${address ? `\n📍 ${address}` : ""}\nמחכה לך!`;
}

export function declinedMessage({ business, service, start, name, tz = TZ }) {
  return `היי ${name},\nמצטערת, לא אוכל לקבל אותך ב${whenLabel(start, tz)} ל${service} 😔\nאשמח לקבוע לך מועד אחר. ${business}`;
}

const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function googleCalendarLink({ title, start, end, details = "", location = "" }) {
  const q = new URLSearchParams({ action: "TEMPLATE", text: title, dates: `${stamp(start)}/${stamp(end)}`, details, location });
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function icsFile({ id, title, start, end, details = "", location = "" }) {
  const esc = s => String(s).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Nails//Booking//HE", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${id}@nails`,
    `DTSTAMP:${stamp(Date.now())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${esc(title)}`,
    `DESCRIPTION:${esc(details)}`,
    `LOCATION:${esc(location)}`,
    "BEGIN:VALARM", "TRIGGER:-PT2H", "ACTION:DISPLAY", `DESCRIPTION:${esc(title)}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"
  ].join("\r\n");
}

/* ---------- admin helpers ---------- */

/** Group bookings by salon date, sorted by time. */
export function groupByDay(items, tz = TZ) {
  const out = {};
  for (const b of [...items].sort((a, b) => a.start - b.start)) {
    (out[zonedParts(b.start, tz).date] ??= []).push(b);
  }
  return out;
}

/** Position of an appointment in a day column: top and height as fractions of [dayStart, dayEnd] minutes. */
export function placeInDay(start, end, dayStartMin, dayEndMin, tz = TZ) {
  const s = toMinutes(zonedParts(start, tz).time);
  const len = Math.round((end - start) / MIN);
  const span = dayEndMin - dayStartMin;
  return { top: Math.max(0, (s - dayStartMin) / span), height: Math.min(len, dayEndMin - s) / span };
}

/** Earliest opening and latest closing over the week, rounded to whole hours (calendar grid bounds). */
export function weekBounds(hours, extra = []) {
  const all = [...hours, ...extra];
  if (!all.length) return { start: 9 * 60, end: 18 * 60 };
  const s = Math.min(...all.map(h => toMinutes(h.start)));
  const e = Math.max(...all.map(h => toMinutes(h.end)));
  return { start: Math.floor(s / 60) * 60, end: Math.ceil(e / 60) * 60 };
}

export function stats(bookings, services, now = Date.now()) {
  const active = bookings.filter(b => b.status !== "cancelled");
  const upcoming = active.filter(b => b.start >= now);
  const price = id => services.find(s => s.id === id)?.price ?? 0;
  return {
    upcoming: upcoming.length,
    today: active.filter(b => zonedParts(b.start).date === todayIn(now)).length,
    revenue: active.reduce((sum, b) => sum + price(b.serviceId), 0)
  };
}
