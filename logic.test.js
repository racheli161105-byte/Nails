import { test } from "node:test";
import assert from "node:assert/strict";
import {
  zonedTime, zonedParts, addDays, weekStart, weekdayOf, generateSlots, upcomingDays, validateBooking,
  normalizePhone, isValidPhone, waLink, durationLabel, googleCalendarLink, icsFile, placeInDay, weekBounds,
  groupByDay, priceLabel, bookingMessage, dateLabel, mapQuery, addonsNote, totalPrice, rangesForDay
} from "./logic.js";
import { compactSlots } from "./logic.js";

const HOURS = [
  { weekday: 0, start: "09:00", end: "13:00" },
  { weekday: 0, start: "16:00", end: "19:00" },
  { weekday: 3, start: "10:00", end: "18:00" }
];
// Sunday 2026-11-29 08:00 in Israel (winter, UTC+2)
const NOW = zonedTime("2026-11-29", "08:00");

test("salon time zone: winter and summer offsets", () => {
  assert.equal(new Date(zonedTime("2026-11-29", "09:00")).toISOString(), "2026-11-29T07:00:00.000Z");
  assert.equal(new Date(zonedTime("2026-07-01", "09:00")).toISOString(), "2026-07-01T06:00:00.000Z");
  assert.deepEqual(zonedParts(zonedTime("2026-07-01", "23:45")), { date: "2026-07-01", time: "23:45", weekday: 3, seconds: 0 });
});

test("dates: add days across months, weekday, week start on Sunday", () => {
  assert.equal(addDays("2026-11-29", 3), "2026-12-02");
  assert.equal(weekdayOf("2026-11-29"), 0);
  assert.equal(weekStart("2026-12-02"), "2026-11-29");
});

test("slots respect several ranges per day and the service length", () => {
  const slots = generateSlots({ date: "2026-11-29", hours: HOURS, minutes: 60, step: 30, now: NOW, minNotice: 0 });
  const labels = slots.map(s => s.label);
  assert.deepEqual(labels, ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "16:00", "16:30", "17:00", "17:30", "18:00"]);
});

test("slots skip busy times and the minimum notice", () => {
  const busy = [{ start: zonedTime("2026-11-29", "10:00"), end: zonedTime("2026-11-29", "11:00") }];
  const labels = generateSlots({ date: "2026-11-29", hours: HOURS, minutes: 60, step: 30, now: NOW, minNotice: 90, busy }).map(s => s.label);
  assert.ok(!labels.includes("09:00"), "09:00 is less than 90 minutes from 08:00");
  assert.ok(labels.includes("09:30") === false, "09:30–10:30 overlaps the 10:00 appointment");
  assert.ok(!labels.includes("10:30"));
  assert.ok(labels.includes("11:00"), "an appointment may start exactly when the previous one ends");
});

test("closed days have no slots and are flagged", () => {
  assert.deepEqual(generateSlots({ date: "2026-11-30", hours: HOURS, minutes: 30, now: NOW }), []);
  const days = upcomingDays(HOURS, 7, NOW);
  assert.equal(days.length, 7);
  assert.deepEqual(days.filter(d => d.open).map(d => d.date), ["2026-11-29", "2026-12-02"]);
  assert.ok(days[0].isToday);
});

test("validation mirrors the server rules", () => {
  const service = { id: 1, minutes: 60, active: true };
  const ok = { service, start: zonedTime("2026-12-02", "11:00"), name: "נועה", phone: "050-1234567" };
  const ctx = { hours: HOURS, now: NOW };
  assert.equal(validateBooking(ok, ctx), null);
  assert.equal(validateBooking({ ...ok, name: "א" }, ctx), "bad_name");
  assert.equal(validateBooking({ ...ok, phone: "123" }, ctx), "bad_phone");
  assert.equal(validateBooking({ ...ok, start: zonedTime("2026-11-29", "08:30") }, ctx), "too_soon");
  assert.equal(validateBooking({ ...ok, start: zonedTime("2027-02-01", "11:00") }, ctx), "too_far");
  assert.equal(validateBooking({ ...ok, start: zonedTime("2026-12-02", "17:30") }, ctx), "closed", "ends after closing");
  assert.equal(validateBooking({ ...ok, start: zonedTime("2026-11-29", "12:30") }, ctx), "closed", "runs into the lunch break");
  assert.equal(validateBooking({ ...ok, service: { ...service, active: false } }, ctx), "no_service");
  const busy = [{ start: zonedTime("2026-12-02", "11:30"), end: zonedTime("2026-12-02", "12:00") }];
  assert.equal(validateBooking(ok, { ...ctx, busy }), "taken");
});

test("phones: normalize Israeli formats, validate, WhatsApp link", () => {
  assert.equal(normalizePhone("+972 50-123-4567"), "0501234567");
  assert.equal(normalizePhone("972501234567"), "0501234567");
  assert.ok(isValidPhone("050 123 4567"));
  assert.ok(isValidPhone("03-1234567"));
  assert.ok(!isValidPhone("12345"));
  assert.equal(waLink("050-1234567", "היי"), "https://wa.me/972501234567?text=%D7%94%D7%99%D7%99");
});

test("labels in Hebrew", () => {
  assert.equal(durationLabel(45), "45 דק׳");
  assert.equal(durationLabel(60), "שעה");
  assert.equal(durationLabel(90), "שעה וחצי");
  assert.equal(durationLabel(75), "שעה ורבע");
  assert.equal(durationLabel(120), "שעתיים");
  assert.equal(durationLabel(140), "שעתיים ו-20 דק׳");
  assert.equal(priceLabel(150), "₪150");
  assert.equal(dateLabel("2026-12-02"), "יום רביעי, 2 בדצמבר");
  const msg = bookingMessage({ business: "Nails", service: "לק ג׳ל", start: zonedTime("2026-12-02", "11:00"), name: "נועה", phone: "0501234567" });
  assert.match(msg, /יום רביעי, 2 בדצמבר בשעה 11:00/);
});

test("no-gaps mode: appointments chain back to back", () => {
  const H = [{ weekday: 3, start: "09:00", end: "15:30" }, { weekday: 3, start: "19:15", end: "22:30" }];
  const day = "2026-12-02", at = t => zonedTime(day, t);
  const opts = { date: day, hours: H, now: NOW, minNotice: 0 };
  // empty day, 90-minute gel: 09:00, 10:30, 12:00, 13:30 — and the evening from 19:15
  assert.deepEqual(compactSlots({ ...opts, minutes: 90 }).map(s => s.label), ["09:00", "10:30", "12:00", "13:30", "19:15", "20:45"]);
  // after gel 09:00–10:30 and brows 10:30–11:00, the next gel starts at 11:00, not 12:00 with an hour's hole
  const busy = [{ start: at("09:00"), end: at("10:30") }, { start: at("10:30"), end: at("11:00") }];
  assert.deepEqual(compactSlots({ ...opts, minutes: 90, busy }).map(s => s.label).slice(0, 3), ["11:00", "12:30", "14:00"]);
  // a booking in the middle: offered times touch it from both sides
  const mid = [{ start: at("12:00"), end: at("13:00") }];
  const labels = compactSlots({ ...opts, minutes: 60, busy: mid }).map(s => s.label);
  assert.deepEqual(labels.filter(l => l < "15:30"), ["09:00", "10:00", "11:00", "13:00", "14:00"]);
  // the switch in generateSlots
  assert.deepEqual(generateSlots({ ...opts, minutes: 90, compact: true }).map(s => s.label).slice(0, 2), ["09:00", "10:30"]);
});

test("one-off openings add hours to that date only", () => {
  // Tuesday 2026-12-01 is normally closed in HOURS; open it 19:15–22:30 once
  const openings = [{ start: zonedTime("2026-12-01", "19:15"), end: zonedTime("2026-12-01", "22:30") }];
  assert.deepEqual(rangesForDay("2026-12-01", HOURS, openings), [{ start: "19:15", end: "22:30" }]);
  const labels = generateSlots({ date: "2026-12-01", hours: HOURS, minutes: 60, step: 15, now: NOW, openings }).map(s => s.label);
  assert.equal(labels[0], "19:15");
  assert.equal(labels.at(-1), "21:30", "an hour-long treatment must end by 22:30");
  assert.deepEqual(generateSlots({ date: "2026-12-08", hours: HOURS, minutes: 60, now: NOW, openings }), [], "the next Tuesday stays closed");
  const days = upcomingDays(HOURS, 7, NOW, undefined, openings);
  assert.ok(days.find(d => d.date === "2026-12-01").open);
  const service = { id: 1, minutes: 60, active: true };
  const ctx = { hours: HOURS, now: NOW, openings };
  assert.equal(validateBooking({ service, start: zonedTime("2026-12-01", "20:00"), name: "נועה", phone: "0501234567" }, ctx), null);
  assert.equal(validateBooking({ service, start: zonedTime("2026-12-01", "22:00"), name: "נועה", phone: "0501234567" }, ctx), "closed");
  assert.deepEqual(weekBounds(HOURS, [{ start: "19:15", end: "22:30" }]), { start: 540, end: 1380 });
});

test("add-ons: note text and total price", () => {
  const extras = [{ name: "השלמת ציפורן", price: 10 }, { name: "פרנץ׳", price: 10 }];
  assert.equal(addonsNote(extras), "תוספות: השלמת ציפורן (+₪10), פרנץ׳ (+₪10)");
  assert.equal(addonsNote([]), "");
  assert.equal(totalPrice({ price: 140 }, extras), 160);
  assert.equal(totalPrice({ price: 140 }), 140);
});

test("map search drops floor and apartment", () => {
  assert.equal(mapQuery("אסתר המלכה 7, קומה 3 דירה 9, כרמי גת"), "אסתר המלכה 7, כרמי גת");
  assert.equal(mapQuery("הרצל 10, כניסה ב׳, תל אביב"), "הרצל 10, תל אביב");
  assert.equal(mapQuery("הרצל 10"), "הרצל 10");
});

test("approval messages for the customer", async () => {
  const { approvedMessage, declinedMessage } = await import("./logic.js");
  const start = zonedTime("2026-12-02", "11:00");
  assert.match(approvedMessage({ business: "Nails", service: "לק ג׳ל", start, name: "נועה", address: "אסתר המלכה 7" }), /אושר ✓[\s\S]*יום רביעי, 2 בדצמבר בשעה 11:00[\s\S]*אסתר המלכה 7/);
  assert.match(declinedMessage({ business: "Nails", service: "לק ג׳ל", start, name: "נועה" }), /לא אוכל/);
});

test("calendar exports: Google link and .ics in UTC", () => {
  const start = zonedTime("2026-12-02", "11:00"), end = start + 3600000;
  const g = new URL(googleCalendarLink({ title: "לק ג׳ל", start, end }));
  assert.equal(g.searchParams.get("dates"), "20261202T090000Z/20261202T100000Z");
  const ics = icsFile({ id: "abc", title: "לק ג׳ל, Nails", start, end });
  assert.match(ics, /DTSTART:20261202T090000Z/);
  assert.match(ics, /SUMMARY:לק ג׳ל\\, Nails/);
  assert.ok(ics.includes("\r\n"));
});

test("admin calendar geometry", () => {
  assert.deepEqual(weekBounds(HOURS), { start: 540, end: 1140 });
  const start = zonedTime("2026-12-02", "12:00");
  const pos = placeInDay(start, start + 90 * 60000, 540, 1140);
  assert.equal(pos.top, 0.3);
  assert.equal(pos.height, 0.15);
  const g = groupByDay([{ start: zonedTime("2026-12-02", "15:00") }, { start }, { start: zonedTime("2026-11-29", "09:00") }]);
  assert.deepEqual(Object.keys(g), ["2026-11-29", "2026-12-02"]);
  assert.equal(g["2026-12-02"][0].start, start, "sorted by time");
});
