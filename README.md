<div align="center">

<img src="favicon.svg" width="96" alt="Hodaya Nails monogram" />

# Hodaya · Nails & Brows

### Online booking for a nail & brow studio

Customers pick a treatment, see **only the times that are really free**, and book in under a minute. The owner gets a live calendar, and a time that's taken **can never be booked twice**. The database itself guarantees it.

![Tests](https://img.shields.io/badge/tests-32%20passing-4a1d3f)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-3ecf8e?logo=supabase&logoColor=fff)
![JavaScript](https://img.shields.io/badge/JavaScript-ES%20Modules-f7df1e?logo=javascript&logoColor=000)
![No build](https://img.shields.io/badge/build-none-c86b7c)

![Choosing a time](screenshot-booking.png)

</div>

## ✨ What it does

**For customers** (`index.html`)
- Three steps: **treatment → day & time → details**. Closed days are greyed out, and times are grouped into morning, afternoon and evening.
- Only free slots are shown. The list refreshes every 30 seconds and whenever the tab comes back into view.
- After booking: **send a WhatsApp confirmation** to the studio in one tap, **add the appointment to Google Calendar** or the phone's calendar (.ics with a 2-hour reminder), and see it under **"My bookings"**, with self-cancellation up to a deadline the owner sets.
- **No gaps:** times chain back to back (a 90-minute gel at 09:00, 10:30, 12:00 …) and the next one starts right after whatever is already booked, so the day has no holes. The owner can switch it off.
- **Terms** open on every visit (24-hour cancellation, lateness, approval) and must be accepted to book; the owner edits them in the admin screen.
- **Two installable apps (PWA):** one for customers, one for the owner's admin screen, each with its own icon; works offline for the shell, an iPhone how-to for Safari.
- A live **"next free time"** badge in the hero, so one tap jumps straight to it.
- A **gallery** of the studio's work (nails / brows filter, "more" button, lightbox with next/previous), photos listed in `photos.js`.
- Optional **add-ons** at booking (e.g. French, nail completion) with a live total; the owner edits them like treatments.
- Price list, opening hours (today highlighted), map, WhatsApp and Instagram.

**For the owner** (`admin.html`, signed in)
- **Weekly calendar** with opening hours, breaks, blocked time and a red "now" line. On phones it switches to a list per day.
- **Approval (optional, on by default):** a new booking is *pending* — the time is already held for that customer, but the owner approves or declines it from a "waiting" list, then sends the customer a ready-made WhatsApp message. Customers see ⏳ / ✓ / ✕ under "My bookings".
- **Live:** a new booking pops up with a sound and a highlight, without refreshing (Supabase Realtime).
- Click an appointment for the details, a **WhatsApp reminder** button, call, or cancel.
- **Manual bookings** (for phone calls), protected by the same no-overlap rule.
- **One-off openings**: an extra evening on a different day this week, without touching the weekly hours.
- Edit **treatments and prices** and how long each one takes (durations block the calendar but aren't shown to customers), **opening hours** (several ranges per day), **vacations and blocked time**, and **business details and booking rules**: slot step, minimum notice, how far ahead, cancellation window.
- **Edit any appointment** (treatment, day, time, details, notes); moving it onto a taken time is refused by the database.
- Stats: today's appointments, this week's appointments, and expected revenue for the week.

<p align="center"><img src="screenshot-gallery.png" width="80%" alt="Gallery" /></p>

<p align="center"><img src="screenshot-admin.png" width="66%" alt="Owner calendar" /> <img src="screenshot-mobile.png" width="22%" alt="Mobile" /></p>

## 🔒 How "no double booking" is guaranteed

Checking "is it free?" in JavaScript isn't enough: two customers can press **Book** in the same millisecond. So the rule lives in PostgreSQL:

```sql
constraint no_double_booking
  exclude using gist (tstzrange(start_at, end_at, '[)') with &&)
  where (status <> 'cancelled')   -- a pending request already holds its time
```

The database refuses any active booking whose time range **overlaps** another, including partial overlaps. A cancelled booking stops counting, so its time is free again.

**Privacy & security (row-level security)**
- Customers **can't read the bookings table at all**. They get anonymous busy ranges from `busy_times()` (no names, no phones) and book through `book()`, which **re-checks every rule on the server**: treatment exists, opening hours, breaks, blocks, notice, max days ahead, valid phone.
- Only e-mails listed in `admins` can manage anything. A stranger who signs up gets nothing.
- `db.test.js` runs `schema.sql` in a real PostgreSQL (PGlite) with Supabase's roles simulated, and proves all of the above: 17 tests, including "the same time cannot be booked twice, not even partly" and "a stranger who signs up is NOT an admin".

## 🧱 Architecture

```
index.html · app.js      customer booking wizard
admin.html · admin.js    owner dashboard (calendar, services, hours, blocks, settings)
logic.js                 pure logic: Israel time zone + DST, slot generation, validation, WhatsApp/Google/ICS links ← unit-tested
api.js                   one interface, two back ends: Supabase (live) or localStorage (demo)
config.js                Supabase URL + publishable key (empty = demo mode)
photos.js                the studio's photos for the hero and gallery
schema.sql               full database for a new project: tables, no-overlap constraint, RLS policies, server functions, starter data
update-1/2/3/4.sql       upgrades for an existing project (add-ons; openings + hours; approval; terms + no-gaps + name)
manifest.webmanifest · admin.webmanifest · sw.js · install.js   the two installable apps
font-*.woff2             Frank Ruhl Libre Black + Montserrat (SIL Open Font License), self-hosted for the wordmark
logic.test.js            15 unit tests      ·  db.test.js  17 database tests
styles.css               plum, blush & cream theme, responsive
```

- **Time zones done right:** the studio is in Israel, so slots are computed on the studio's clock (`Asia/Jerusalem`, including daylight saving), whatever the visitor's device says. The server checks against the same zone.
- **Demo mode:** with `config.js` empty, or with `?demo` added to the address, everything runs in the browser. Open the site and `admin.html` (password `1234`) in two tabs and watch bookings arrive live.

## 🚀 Run & deploy

```bash
npm start            # http://localhost:8000  (demo mode)
npm test             # logic tests
npm install && npm run test:db   # database tests (PGlite)
```

**Go live with Supabase (free tier)**
1. Create a project at supabase.com, open **SQL Editor**, paste `schema.sql`, and change the e-mail in the last line to the owner's. Run it.
2. **Authentication → Users → Add user**: the owner's e-mail and a password. Then **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up".
3. **Project Settings → API**: copy the *Project URL* and the *anon public* key into `config.js`.
4. Publish on GitHub Pages (**Settings → Pages → main / root**).

> **Staying awake:** free Supabase projects pause after a week with no activity. `keep-alive.yml` (placed at `.github/workflows/`) reads the price list every 3 days with GitHub Actions.

> WhatsApp messages are sent from the customer's or owner's own WhatsApp with one tap (`wa.me` links). Fully automatic messages would need the paid WhatsApp Business API.

---
<div align="center">Built by <b>Racheli Arzon</b> 💅</div>
