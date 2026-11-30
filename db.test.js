/**
 * Runs schema.sql in a real PostgreSQL (PGlite, in-process) and checks the
 * promises the site makes, with Supabase's roles simulated:
 *   anon          = a customer on the website
 *   authenticated = someone signed in (the owner, or a stranger who signed up)
 * Run: npm install && npm run test:db
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { upcomingDays, zonedTime } from "./logic.js";

let db;
const HOURS = [3].map(weekday => ({ weekday }));            // we book on Wednesdays (open 09:00–15:30)
const day = upcomingDays(HOURS, 14).filter(d => d.open)[1].date; // a Wednesday 7–13 days ahead
const at = t => new Date(zonedTime(day, t)).toISOString();

async function as(role, email, fn) {
  await db.exec(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(email ? { email } : {})]);
  try { return await fn(); } finally { await db.exec("reset role"); }
}
const err = async p => { try { await p; return null; } catch (e) { return e.message; } };
const book = (start, name = "נועה", phone = "050-1234567", service = 1) =>
  db.query("select book($1, $2, $3, $4) as id", [service, start, name, phone]).then(r => r.rows[0].id);

before(async () => {
  db = new PGlite({ extensions: { btree_gist } });
  // what Supabase provides out of the box
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.jwt() to anon, authenticated;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
  `);
  await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8")); // running it twice is safe
  await db.query("update services set minutes = 60 where id = 1"); // the stories below use a one-hour treatment
});

test("starting data is there and the schema can be re-run", async () => {
  assert.equal((await db.query("select count(*)::int n from services")).rows[0].n, 5);
  assert.equal((await db.query("select count(*)::int n from hours")).rows[0].n, 5);
});

test("a customer can book a free time", () => as("anon", null, async () => {
  const id = await book(at("10:00"));
  assert.match(id, /^[0-9a-f-]{36}$/);
}));

test("⭐ the same time cannot be booked twice — not even partly", () => as("anon", null, async () => {
  assert.equal(await err(book(at("10:00"), "מיכל", "052-7654321")), "taken");
  assert.equal(await err(book(at("10:30"), "מיכל", "052-7654321")), "taken", "overlaps the 10:00–11:00 lac gel");
  assert.ok(await book(at("11:00"), "מיכל", "052-7654321"), "right after it is fine");
}));

test("⭐ the database itself refuses overlaps, even for direct inserts", async () => {
  const e = await err(db.query(`insert into bookings (service_name, start_at, end_at, customer_name, phone)
                                values ('test', $1, $2, 'בדיקה', '0501111111')`, [at("10:15"), at("10:45")]));
  assert.match(e, /no_double_booking/);
});

test("customers see busy times without anyone's details", () => as("anon", null, async () => {
  const r = await db.query("select * from busy_times($1, $2)", [at("00:00"), at("23:59")]);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(Object.keys(r.rows[0]).sort(), ["end_at", "start_at"]);
}));

test("customers cannot read, change or insert bookings directly", () => as("anon", null, async () => {
  // two locks: no table privileges for anon, and row-level security behind them
  assert.match(await err(db.query("select * from bookings")), /permission denied/);
  assert.match(await err(db.query(`insert into bookings (service_name, start_at, end_at, customer_name, phone)
                                   values ('x', $1, $2, 'האקר', '0501111111')`, [at("17:00"), at("18:00")])), /permission denied/);
  assert.match(await err(db.query("update services set price = 1")), /permission denied/);
  assert.match(await err(db.query("delete from bookings")), /permission denied/);
  assert.equal((await db.query("select count(*)::int n from services")).rows[0].n, 5, "but the price list is public");
}));

test("…and nothing changed after that attempt", async () => {
  assert.equal((await db.query("select min(price)::int p from services")).rows[0].p, 20);
  assert.equal((await db.query("select count(*)::int n from bookings")).rows[0].n, 2);
});

test("server checks every rule again", () => as("anon", null, async () => {
  assert.equal(await err(book(at("16:30"))), "closed", "after closing");
  assert.equal(await err(book(at("19:30"))), "closed", "evenings are by arrangement, not online");
  assert.equal(await err(book(at("15:00"))), "closed", "would end after 15:30");

  assert.equal(await err(book(at("09:00"), "א")), "bad_name");
  assert.equal(await err(book(at("09:00"), "נועה", "12345")), "bad_phone");
  assert.equal(await err(book(new Date(Date.now() + 10 * 60000).toISOString())), "too_soon");
  assert.equal(await err(book(new Date(Date.now() + 90 * 86400000).toISOString())), "too_far");
  assert.equal(await err(book(at("09:00"), "נועה", "0501234567", 999)), "no_service");
}));

test("⭐ approval: a new booking waits for the owner but already holds its time", async () => {
  const id = await as("anon", null, () => book(at("13:00"), "טל", "050-7778888"));
  await as("anon", null, async () => {
    assert.equal((await db.query("select status from my_booking($1)", [id])).rows[0].status, "pending");
    assert.equal(await err(book(at("13:30"), "אחרת", "050-9998888")), "taken", "nobody else can take a pending time");
  });
  await as("authenticated", "owner@example.com", () => db.query("update bookings set status = 'booked' where id = $1", [id]));
  assert.equal((await db.query("select status from my_booking($1)", [id])).rows[0].status, "booked", "approved");
  // with approval turned off, bookings are confirmed straight away
  await db.query("update settings set require_approval = false");
  const direct = await as("anon", null, () => book(at("14:00"), "ליה", "050-1110000"));
  assert.equal((await db.query("select status from my_booking($1)", [direct])).rows[0].status, "booked");
  await db.query("update settings set require_approval = true");
  // keep the rest of the story as before
  await db.query("delete from bookings where id in ($1, $2)", [id, direct]);
});

test("blocked time (vacation) cannot be booked", async () => {
  await db.query("insert into blocks (start_at, end_at, note) values ($1, $2, 'רופא')", [at("13:00"), at("15:30")]);
  await as("anon", null, async () => {
    assert.equal(await err(book(at("14:00"))), "taken");
    assert.ok(await book(at("09:00"), "שירה", "054-1112222"));
  });
});

test("a one-off opening lets customers book on a normally closed day", async () => {
  const fri = (await import("./logic.js")).addDays(day, 2); // Friday: closed every week
  const atFri = t => new Date(zonedTime(fri, t)).toISOString();
  await as("anon", null, async () => assert.equal(await err(book(atFri("19:30"))), "closed"));
  await as("anon", null, async () => {
    assert.match(await err(db.query("insert into openings (start_at, end_at) values ($1, $2)", [atFri("19:15"), atFri("22:30")])), /permission denied/);
  });
  await as("authenticated", "owner@example.com", () =>
    db.query("insert into openings (start_at, end_at, note) values ($1, $2, 'ערב מיוחד')", [atFri("19:15"), atFri("22:30")]));
  await as("anon", null, async () => {
    assert.equal((await db.query("select count(*)::int n from openings")).rows[0].n, 1, "customers can see extra hours");
    assert.ok(await book(atFri("19:30"), "הדר", "052-1231234"));
    assert.equal(await err(book(atFri("22:00"))), "closed", "still must end by 22:30");
  });
});

test("a customer cancels with her phone, and the time is free again", () => as("anon", null, async () => {
  const mine = await book(at("12:00"), "דנה", "053-3334444");
  assert.equal((await db.query("select status from my_booking($1)", [mine])).rows[0].status, "pending", "waits for the owner");
  assert.equal(await err(db.query("select cancel_booking($1, '0500000000')", [mine])), "not_found", "wrong phone");
  await db.query("select cancel_booking($1, '+972 53-333-4444')", [mine]);
  assert.equal((await db.query("select status from my_booking($1)", [mine])).rows[0].status, "cancelled");
  assert.ok(await book(at("12:00"), "רוני", "050-5556666"), "the freed time can be booked");
}));

test("the owner sees everything and can manage it", () => as("authenticated", "owner@example.com", async () => {
  const r = await db.query("select customer_name, phone from bookings where status <> 'cancelled' order by start_at");
  assert.deepEqual(r.rows.map(x => x.customer_name), ["שירה", "נועה", "מיכל", "רוני", "הדר"]);
  // approve everything that is waiting
  await db.query("update bookings set status = 'booked' where status = 'pending'");
  assert.equal((await db.query("select count(*)::int n from bookings where status = 'pending'")).rows[0].n, 0);
  await db.query("update services set price = 130 where id = 1");
  await db.query("insert into hours (weekday, start_time, end_time) values (6, '20:00', '23:00')");
}));

test("add-ons: public can read, only the owner can change", async () => {
  await as("anon", null, async () => {
    const r = await db.query("select name, price from addons order by sort");
    assert.deepEqual(r.rows.map(x => x.name), ["השלמת ציפורן", "פרנץ׳"]);
    assert.match(await err(db.query("update addons set price = 0")), /permission denied/);
  });
  await as("authenticated", "owner@example.com", () => db.query("update addons set price = 15 where name = 'פרנץ׳'"));
  await as("authenticated", "someone@else.com", () => db.query("update addons set price = 0"));
  assert.equal((await db.query("select price from addons where name = 'פרנץ׳'")).rows[0].price, 15);
});

test("the owner can move a booking, but never onto a taken time", () => as("authenticated", "owner@example.com", async () => {
  const id = (await db.query("select id from bookings where customer_name = 'רוני'")).rows[0].id;
  assert.match(await err(db.query("update bookings set start_at = $2, end_at = $3 where id = $1", [id, at("10:30"), at("11:30")])), /no_double_booking/);
  const fri = (await import("./logic.js")).addDays(day, 2);
  const atFri = t => new Date(zonedTime(fri, t)).toISOString();
  await db.query("update bookings set start_at = $2, end_at = $3, note = 'הוזז' where id = $1", [id, atFri("20:30"), atFri("21:30")]);
  assert.equal((await db.query("select note from bookings where id = $1", [id])).rows[0].note, "הוזז");
}));

test("a stranger who signs up is NOT an admin", () => as("authenticated", "someone@else.com", async () => {
  assert.equal((await db.query("select * from bookings")).rows.length, 0);
  await db.query("update services set price = 1");
  await db.query("delete from hours");
}));

test("…and the stranger changed nothing", async () => {
  assert.equal((await db.query("select price from services where id = 1")).rows[0].price, 130);
  assert.equal((await db.query("select count(*)::int n from hours")).rows[0].n, 6);
});
