/**
 * Data layer. Two interchangeable back ends with the same methods:
 *  - live: Supabase (PostgreSQL + Auth + Realtime), when config.js is filled in
 *  - demo: localStorage, so the site works out of the box and in tests.
 *    Open the site and the admin screen in two tabs to watch bookings arrive live.
 */
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { validateBooking, normalizePhone, zonedTime, addDays, todayIn, ERROR_TEXT } from "./logic.js";

const MINUTE_MS = 60000;
const KNOWN = Object.keys(ERROR_TEXT);
const codeOf = e => {
  const msg = String(e?.message || e || "");
  if (e?.code === "23P01" || msg.includes("no_double_booking")) return "taken";
  return KNOWN.find(k => msg === k || msg.includes(k)) || "network";
};
const fail = e => { const err = new Error(codeOf(e)); err.cause = e; throw err; };

// add ?demo to the address to try the site without touching real bookings
const forceDemo = typeof location !== "undefined" && new URLSearchParams(location.search).has("demo");
export const isLive = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY) && !forceDemo;
export const createApi = () => (isLive ? liveApi() : demoApi());

/* =====================================================================
   Supabase
   ===================================================================== */

async function liveApi() {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const ok = ({ data, error }) => { if (error) fail(error); return data; };
  const iso = ms => new Date(ms).toISOString();
  const t = s => s.slice(0, 5);
  const booking = b => ({
    id: b.id, serviceId: b.service_id, serviceName: b.service_name, start: Date.parse(b.start_at), end: Date.parse(b.end_at),
    name: b.customer_name, phone: b.phone, note: b.note, status: b.status, source: b.source, created: Date.parse(b.created_at)
  });

  return {
    mode: "live",
    async loadPublic() {
      const [s, sv, h, ad, op] = await Promise.all([
        sb.from("settings").select("*").eq("id", 1).single(),
        sb.from("services").select("*").order("sort").order("id"),
        sb.from("hours").select("*").order("weekday").order("start_time"),
        sb.from("addons").select("*").order("sort").order("id"),
        sb.from("openings").select("*").gt("end_at", new Date().toISOString()).order("start_at")
      ]);
      const st = ok(s);
      return {
        settings: { name: st.name, tagline: st.tagline, phone: st.phone, address: st.address, instagram: st.instagram,
          step: st.slot_step, minNotice: st.min_notice_minutes, maxDays: st.max_days, cancelHours: st.cancel_hours,
          requireApproval: st.require_approval !== false, terms: st.terms || "", compact: st.compact !== false, hoursNote: st.hours_note || "" },
        services: ok(sv).map(x => ({ id: x.id, name: x.name, description: x.description, minutes: x.minutes, price: x.price, sort: x.sort, active: x.active })),
        hours: ok(h).map(x => ({ id: x.id, weekday: x.weekday, start: t(x.start_time), end: t(x.end_time) })),
        addons: ad.error ? [] : ad.data.map(x => ({ id: x.id, name: x.name, price: x.price, sort: x.sort, active: x.active })),
        openings: op.error ? [] : op.data.map(x => ({ id: x.id, start: Date.parse(x.start_at), end: Date.parse(x.end_at), note: x.note }))
      };
    },
    async busy(from, to) {
      return ok(await sb.rpc("busy_times", { p_from: iso(from), p_to: iso(to) })).map(r => ({ start: Date.parse(r.start_at), end: Date.parse(r.end_at) }));
    },
    async book({ serviceId, start, name, phone, note = "" }) {
      return ok(await sb.rpc("book", { p_service: serviceId, p_start: iso(start), p_name: name, p_phone: phone, p_note: note }));
    },
    async myBooking(id) {
      const r = ok(await sb.rpc("my_booking", { p_id: id }))[0];
      return r ? { id: r.id, serviceName: r.service_name, start: Date.parse(r.start_at), end: Date.parse(r.end_at), status: r.status } : null;
    },
    async cancel(id, phone) { ok(await sb.rpc("cancel_booking", { p_id: id, p_phone: phone })); },

    /* ---- owner ---- */
    async signIn(email, password) {
      ok(await sb.auth.signInWithPassword({ email, password }));
      if (!ok(await sb.rpc("is_admin"))) { await sb.auth.signOut(); throw new Error("not_admin"); }
    },
    async signOut() { await sb.auth.signOut(); },
    async currentUser() {
      const { data } = await sb.auth.getSession();
      if (!data.session) return null;
      return ok(await sb.rpc("is_admin")) ? data.session.user.email : null;
    },
    async adminLoad(from, to) {
      const [b, k] = await Promise.all([
        sb.from("bookings").select("*").lt("start_at", iso(to)).gt("end_at", iso(from)).order("start_at"),
        sb.from("blocks").select("*").lt("start_at", iso(to)).gt("end_at", iso(from)).order("start_at")
      ]);
      return {
        bookings: ok(b).map(booking),
        blocks: ok(k).map(x => ({ id: x.id, start: Date.parse(x.start_at), end: Date.parse(x.end_at), note: x.note }))
      };
    },
    async adminBook({ service, start, name, phone, note = "" }) {
      ok(await sb.from("bookings").insert({
        service_id: service.id, service_name: service.name, start_at: iso(start), end_at: iso(start + service.minutes * MINUTE_MS),
        customer_name: name.trim(), phone: normalizePhone(phone), note, source: "admin"
      }));
    },
    async adminCancel(id) { ok(await sb.from("bookings").update({ status: "cancelled" }).eq("id", id)); },
    async adminApprove(id) { ok(await sb.from("bookings").update({ status: "booked" }).eq("id", id)); },
    async adminPending() {
      return ok(await sb.from("bookings").select("*").eq("status", "pending").gt("end_at", iso(Date.now())).order("start_at")).map(booking);
    },
    async adminUpdate(id, { service, start, name, phone, note = "" }) {
      ok(await sb.from("bookings").update({
        service_id: service.id, service_name: service.name, start_at: iso(start), end_at: iso(start + service.minutes * MINUTE_MS),
        customer_name: name.trim(), phone: normalizePhone(phone), note
      }).eq("id", id));
    },
    async saveSettings(s) {
      ok(await sb.from("settings").update({
        name: s.name, tagline: s.tagline, phone: normalizePhone(s.phone), address: s.address, instagram: s.instagram,
        slot_step: s.step, min_notice_minutes: s.minNotice, max_days: s.maxDays, cancel_hours: s.cancelHours,
        require_approval: s.requireApproval !== false, terms: s.terms ?? "", compact: s.compact !== false, hours_note: s.hoursNote ?? ""
      }).eq("id", 1));
    },
    async saveService(s) {
      const row = { name: s.name, description: s.description, minutes: s.minutes, price: s.price, sort: s.sort ?? 0, active: s.active !== false };
      ok(s.id ? await sb.from("services").update(row).eq("id", s.id) : await sb.from("services").insert(row));
    },
    async deleteService(id) { ok(await sb.from("services").delete().eq("id", id)); },
    async saveAddon(a) {
      const row = { name: a.name, price: a.price, sort: a.sort ?? 0, active: a.active !== false };
      ok(a.id ? await sb.from("addons").update(row).eq("id", a.id) : await sb.from("addons").insert(row));
    },
    async deleteAddon(id) { ok(await sb.from("addons").delete().eq("id", id)); },
    async saveHours(list) {
      ok(await sb.from("hours").delete().gte("weekday", 0));
      if (list.length) ok(await sb.from("hours").insert(list.map(h => ({ weekday: h.weekday, start_time: h.start, end_time: h.end }))));
    },
    async addBlock({ start, end, note }) { ok(await sb.from("blocks").insert({ start_at: iso(start), end_at: iso(end), note })); },
    async deleteBlock(id) { ok(await sb.from("blocks").delete().eq("id", id)); },
    async addOpening({ start, end, note }) { ok(await sb.from("openings").insert({ start_at: iso(start), end_at: iso(end), note })); },
    async deleteOpening(id) { ok(await sb.from("openings").delete().eq("id", id)); },
    onChange(cb) {
      const ch = sb.channel("bookings-live")
        .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, p => cb(p.eventType === "INSERT" ? "new" : "update"))
        .subscribe();
      return () => sb.removeChannel(ch);
    }
  };
}

/* =====================================================================
   Demo (localStorage)
   ===================================================================== */

const KEY = "nails-demo-v12";
const DEMO_TERMS = "תקנון קביעת תורים\n• התור נשמר עבורך מיד, אבל הוא ממתין לאישור של הודיה. תקבלי הודעה כשהתור יאושר.\n• ביטול או שינוי של תור אפשריים עד 24 שעות לפני מועד התור, דרך האתר (“התורים שלי”) או בהודעת וואטסאפ.\n• ביטול פחות מ-24 שעות לפני התור, או אי-הגעה, יחויבו במחיר המלא של הטיפול.\n• איחור של יותר מ-10 דקות יקוצץ מזמן הטיפול, ככל שהדבר אפשרי.\nתודה על ההבנה 💅";
const DEMO_PASSWORD = "1234";

function seed(now = Date.now()) {
  const services = [
    { id: 1, name: "לק ג׳ל", description: "הסרה, טיפוח ציפורן ולק ג׳ל בצבע לבחירה", minutes: 90, price: 140, sort: 1, active: true },
    { id: 2, name: "בנייה בג׳ל", description: "בנייה מלאה בטכניקת ג׳ל, צורה ואורך לבחירה", minutes: 120, price: 280, sort: 2, active: true },
    { id: 3, name: "ג׳ל ברגליים", description: "טיפוח כפות הרגליים ולק ג׳ל", minutes: 60, price: 130, sort: 3, active: true },
    { id: 4, name: "עיצוב גבות", description: "עיצוב וסידור הגבות לפי מבנה הפנים", minutes: 30, price: 70, sort: 4, active: true },
    { id: 5, name: "שעווה לפנים", description: "המחיר לכל אזור: שפם, סנטר, לחיים או מצח", minutes: 15, price: 20, sort: 5, active: true }
  ];
  const hours = [];
  let hid = 1;
  // Sunday–Thursday 09:00–15:30; evenings are arranged directly with Hodaya
  for (const wd of [0, 1, 2, 3, 4]) hours.push({ id: hid++, weekday: wd, start: "09:00", end: "15:30" });
  // a few example appointments (invented names) so the calendar isn't empty
  const today = todayIn(now);
  const ex = [[1, "09:00", 1, "דוגמה · נועה"], [1, "10:30", 2, "דוגמה · מיכל"], [2, "09:00", 3, "דוגמה · שירה"], [3, "09:00", 1, "דוגמה · רוני"], [4, "09:00", 3, "דוגמה · דנה"]];
  const bookings = [];
  for (const [d, time, sid, name] of ex) {
    let date = addDays(today, d);
    while (!hours.some(h => h.weekday === new Date(date + "T12:00Z").getUTCDay())) date = addDays(date, 1);
    const s = services.find(x => x.id === sid), start = zonedTime(date, time);
    if (bookings.some(b => b.start < start + s.minutes * MINUTE_MS && start < b.end)) continue;
    bookings.push({ id: crypto.randomUUID(), serviceId: sid, serviceName: s.name, start, end: start + s.minutes * MINUTE_MS, name, phone: "0500000000", note: "", status: bookings.length === 1 ? "pending" : "booked", source: "web", created: now });
  }
  return {
    settings: { name: "Hodaya", tagline: "Nails & Brows", hoursNote: "🌙 תורים בערב: בתיאום ישיר עם הודיה בוואטסאפ", phone: "0537267418", address: "אסתר המלכה 7, קומה 3 דירה 9, כרמי גת", instagram: "",
      step: 30, minNotice: 60, maxDays: 30, cancelHours: 24, requireApproval: true, terms: DEMO_TERMS, compact: true },
    services, hours, blocks: [], openings: [], bookings, nextId: 100,
    addons: [
      { id: 1, name: "השלמת ציפורן", price: 10, sort: 1, active: true },
      { id: 2, name: "פרנץ׳", price: 10, sort: 2, active: true }
    ]
  };
}

function demoApi() {
  const read = () => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s?.services) return s; } catch { /* fall through */ } const s = seed(); write(s); return s; };
  const write = s => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage full or blocked */ } };
  const change = fn => { const s = read(); fn(s); write(s); listeners.forEach(cb => cb("update")); };
  const listeners = new Set();
  let signedIn = false;
  try { signedIn = sessionStorage.getItem(KEY + "-admin") === "1"; } catch { /* no session storage */ }
  const busyOf = s => [
    ...s.bookings.filter(b => b.status !== "cancelled").map(b => ({ start: b.start, end: b.end })),
    ...s.blocks.map(b => ({ start: b.start, end: b.end }))
  ];
  const needAdmin = () => { if (!signedIn) throw new Error("not_admin"); };
  const later = v => new Promise(r => setTimeout(() => r(v), 120)); // feel like a network call

  return {
    mode: "demo",
    demoPassword: DEMO_PASSWORD,
    async loadPublic() {
      const s = read();
      return later({ settings: s.settings, services: [...s.services].sort((a, b) => a.sort - b.sort), hours: s.hours, addons: s.addons || [],
        openings: (s.openings || []).filter(o => o.end > Date.now()).sort((a, b) => a.start - b.start) });
    },
    async busy(from, to) { return later(busyOf(read()).filter(b => b.start < to && b.end > from)); },
    async book({ serviceId, start, name, phone, note = "" }) {
      await later();
      const s = read();
      const service = s.services.find(x => x.id === serviceId);
      const code = validateBooking({ service, start, name, phone },
        { hours: s.hours, busy: busyOf(s), minNotice: s.settings.minNotice, maxDays: s.settings.maxDays, openings: s.openings || [] });
      if (code) throw new Error(code);
      const b = { id: crypto.randomUUID(), serviceId, serviceName: service.name, start, end: start + service.minutes * MINUTE_MS,
        name: name.trim(), phone: normalizePhone(phone), note, status: s.settings.requireApproval === false ? "booked" : "pending", source: "web", created: Date.now() };
      s.bookings.push(b);
      write(s);
      listeners.forEach(cb => cb("new"));
      return b.id;
    },
    async myBooking(id) {
      const b = read().bookings.find(x => x.id === id);
      return later(b ? { id: b.id, serviceName: b.serviceName, start: b.start, end: b.end, status: b.status } : null);
    },
    async cancel(id, phone) {
      await later();
      const s = read();
      const b = s.bookings.find(x => x.id === id && x.phone === normalizePhone(phone) && x.status !== "cancelled");
      if (!b) throw new Error("not_found");
      if (b.start < Date.now() + s.settings.cancelHours * 60 * MINUTE_MS) throw new Error("too_late");
      change(st => { st.bookings.find(x => x.id === id).status = "cancelled"; });
    },

    async signIn(email, password) {
      await later();
      if (password !== DEMO_PASSWORD) throw new Error("bad_login");
      signedIn = true;
      try { sessionStorage.setItem(KEY + "-admin", "1"); } catch { /* ignore */ }
    },
    async signOut() { signedIn = false; try { sessionStorage.removeItem(KEY + "-admin"); } catch { /* ignore */ } },
    async currentUser() { return signedIn ? "demo@nails" : null; },
    async adminLoad(from, to) {
      needAdmin();
      const s = read();
      return later({
        bookings: s.bookings.filter(b => b.start < to && b.end > from).sort((a, b) => a.start - b.start),
        blocks: s.blocks.filter(b => b.start < to && b.end > from)
      });
    },
    async adminBook({ service, start, name, phone, note = "" }) {
      needAdmin();
      const s = read();
      const end = start + service.minutes * MINUTE_MS;
      if (busyOf(s).some(b => b.start < end && start < b.end)) throw new Error("taken");
      change(st => st.bookings.push({ id: crypto.randomUUID(), serviceId: service.id, serviceName: service.name, start, end,
        name: name.trim(), phone: normalizePhone(phone), note, status: "booked", source: "admin", created: Date.now() }));
    },
    async adminCancel(id) { needAdmin(); change(s => { s.bookings.find(x => x.id === id).status = "cancelled"; }); },
    async adminApprove(id) { needAdmin(); change(s => { s.bookings.find(x => x.id === id).status = "booked"; }); },
    async adminPending() { needAdmin(); return later(read().bookings.filter(b => b.status === "pending" && b.end > Date.now()).sort((a, b) => a.start - b.start)); },
    async adminUpdate(id, { service, start, name, phone, note = "" }) {
      needAdmin();
      const s = read();
      const end = start + service.minutes * MINUTE_MS;
      const others = { ...s, bookings: s.bookings.filter(b => b.id !== id) };
      if (busyOf(others).some(b => b.start < end && start < b.end)) throw new Error("taken");
      change(st => Object.assign(st.bookings.find(x => x.id === id), {
        serviceId: service.id, serviceName: service.name, start, end, name: name.trim(), phone: normalizePhone(phone), note
      }));
    },
    async saveSettings(v) { needAdmin(); change(s => { s.settings = { ...s.settings, ...v, phone: normalizePhone(v.phone) }; }); },
    async saveService(v) {
      needAdmin();
      change(s => {
        if (v.id) Object.assign(s.services.find(x => x.id === v.id), v);
        else s.services.push({ ...v, id: s.nextId++, active: v.active !== false, sort: v.sort ?? s.services.length + 1 });
      });
    },
    async deleteService(id) { needAdmin(); change(s => { s.services = s.services.filter(x => x.id !== id); }); },
    async saveAddon(v) {
      needAdmin();
      change(s => {
        s.addons ||= [];
        if (v.id) Object.assign(s.addons.find(x => x.id === v.id), v);
        else s.addons.push({ ...v, id: s.nextId++, active: v.active !== false, sort: v.sort ?? s.addons.length + 1 });
      });
    },
    async deleteAddon(id) { needAdmin(); change(s => { s.addons = (s.addons || []).filter(x => x.id !== id); }); },
    async saveHours(list) { needAdmin(); change(s => { s.hours = list.map((h, i) => ({ id: i + 1, ...h })); }); },
    async addBlock({ start, end, note }) { needAdmin(); change(s => s.blocks.push({ id: s.nextId++, start, end, note })); },
    async deleteBlock(id) { needAdmin(); change(s => { s.blocks = s.blocks.filter(x => x.id !== id); }); },
    async addOpening({ start, end, note }) { needAdmin(); change(s => (s.openings ||= []).push({ id: s.nextId++, start, end, note })); },
    async deleteOpening(id) { needAdmin(); change(s => { s.openings = (s.openings || []).filter(x => x.id !== id); }); },
    onChange(cb) {
      listeners.add(cb);
      // other tabs (the customer site) write to the same storage
      const onStorage = e => { if (e.key === KEY) cb("update"); };
      addEventListener("storage", onStorage);
      return () => { listeners.delete(cb); removeEventListener("storage", onStorage); };
    },
    resetDemo() { localStorage.removeItem(KEY); }
  };
}

