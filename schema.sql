-- =====================================================================
--  Nails · ציפורניים וגבות — database for Supabase (PostgreSQL)
--  Paste this whole file into Supabase → SQL Editor → Run.
--
--  The guarantee: two customers can never hold the same time.
--  An EXCLUDE constraint makes the database itself reject any booking
--  whose time range overlaps another active booking, even if two people
--  press "book" in the same millisecond.
--
--  Privacy: customers never read the bookings table. They only get the
--  busy time ranges (no names, no phones) through busy_times(), and they
--  book through book(), which re-checks every rule on the server.
-- =====================================================================

create extension if not exists btree_gist;

-- ---------- tables ----------

create table if not exists settings (
  id int primary key default 1 check (id = 1),
  name text not null default 'Hodaya',
  tagline text not null default 'Nails & Brows',
  phone text not null default '0537267418',
  address text not null default 'אסתר המלכה 7, קומה 3 דירה 9, כרמי גת',
  instagram text not null default '',
  slot_step int not null default 30 check (slot_step in (5, 10, 15, 20, 30, 60)),
  min_notice_minutes int not null default 60 check (min_notice_minutes >= 0),
  max_days int not null default 30 check (max_days between 1 and 180),
  cancel_hours int not null default 24 check (cancel_hours >= 0),
  require_approval boolean not null default true,  -- new bookings wait for the owner's OK
  terms text not null default '',                   -- shown to customers when they open the site
  compact boolean not null default true,            -- offer back-to-back times only (no gaps between appointments)
  hours_note text not null default ''               -- shown under the opening hours (e.g. evenings by arrangement)
);
alter table settings add column if not exists require_approval boolean not null default true;
alter table settings add column if not exists terms text not null default '';
alter table settings add column if not exists compact boolean not null default true;
alter table settings add column if not exists hours_note text not null default '';

-- who may open the admin screen (the e-mail she signs in with)
create table if not exists admins (
  email text primary key
);

create table if not exists services (
  id bigint generated always as identity primary key,
  name text not null check (length(name) between 2 and 60),
  description text not null default '',
  minutes int not null check (minutes between 5 and 480),   -- set by the owner; not shown to customers
  price int not null default 0 check (price >= 0),
  sort int not null default 0,
  active boolean not null default true
);

create table if not exists hours (
  id bigint generated always as identity primary key,
  weekday int not null check (weekday between 0 and 6),   -- 0 = Sunday
  start_time time not null,
  end_time time not null,
  check (end_time > start_time)
);

create table if not exists blocks (
  id bigint generated always as identity primary key,
  start_at timestamptz not null,
  end_at timestamptz not null,
  note text not null default '',
  check (end_at > start_at)
);

-- one-off extra opening hours (e.g. an evening on a different day this week)
create table if not exists openings (
  id bigint generated always as identity primary key,
  start_at timestamptz not null,
  end_at timestamptz not null,
  note text not null default '',
  check (end_at > start_at)
);

create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  service_id bigint references services(id) on delete set null,
  service_name text not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  customer_name text not null check (length(customer_name) between 2 and 60),
  phone text not null check (phone ~ '^0[0-9]{8,9}$'),
  note text not null default '' check (length(note) <= 300),
  status text not null default 'booked' check (status in ('pending', 'booked', 'cancelled')),   -- pending = waiting for the owner
  source text not null default 'web' check (source in ('web', 'admin')),
  created_at timestamptz not null default now(),
  check (end_at > start_at),
  -- ⭐ the heart of the system: no two active bookings may overlap (a pending one already holds its time)
  constraint no_double_booking exclude using gist (tstzrange(start_at, end_at, '[)') with &&) where (status <> 'cancelled')
);

create index if not exists bookings_start_idx on bookings (start_at);

-- ---------- helpers ----------

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;

create or replace function clean_phone(p text) returns text
language sql immutable as $$
  select case
    when regexp_replace(p, '[^0-9]', '', 'g') like '972%' and length(regexp_replace(p, '[^0-9]', '', 'g')) >= 11
      then '0' || substr(regexp_replace(p, '[^0-9]', '', 'g'), 4)
    else regexp_replace(p, '[^0-9]', '', 'g')
  end;
$$;

-- ---------- what customers may call ----------

-- busy ranges only: no names, no phones
create or replace function busy_times(p_from timestamptz, p_to timestamptz)
returns table (start_at timestamptz, end_at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.start_at, b.end_at from bookings b
   where b.status <> 'cancelled' and b.start_at < p_to and b.end_at > p_from
  union all
  select k.start_at, k.end_at from blocks k
   where k.start_at < p_to and k.end_at > p_from;
$$;

create or replace function book(p_service bigint, p_start timestamptz, p_name text, p_phone text, p_note text default '')
returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  s services;
  cfg settings;
  v_end timestamptz;
  v_local timestamp;
  v_local_end timestamp;
  v_phone text := clean_phone(p_phone);
  v_id uuid;
begin
  select * into cfg from settings where id = 1;
  select * into s from services where id = p_service and active;
  if not found then raise exception 'no_service'; end if;
  if length(trim(coalesce(p_name, ''))) not between 2 and 60 then raise exception 'bad_name'; end if;
  if v_phone !~ '^0[0-9]{8,9}$' then raise exception 'bad_phone'; end if;
  if p_start < now() + make_interval(mins => cfg.min_notice_minutes) then raise exception 'too_soon'; end if;
  if p_start > now() + make_interval(days => cfg.max_days) then raise exception 'too_far'; end if;

  v_end := p_start + make_interval(mins => s.minutes);
  v_local := p_start at time zone 'Asia/Jerusalem';
  v_local_end := v_end at time zone 'Asia/Jerusalem';
  if v_local_end::date <> v_local::date and v_local_end::time <> '00:00' then raise exception 'closed'; end if;
  if not exists (
    select 1 from hours h
     where h.weekday = extract(dow from v_local)::int
       and h.start_time <= v_local::time
       and v_local::time + make_interval(mins => s.minutes) <= h.end_time
       and v_local::time + make_interval(mins => s.minutes) > v_local::time
  ) and not exists (
    select 1 from openings o where o.start_at <= p_start and v_end <= o.end_at
  ) then raise exception 'closed'; end if;
  if exists (select 1 from blocks k where k.start_at < v_end and k.end_at > p_start) then raise exception 'taken'; end if;

  begin
    insert into bookings (service_id, service_name, start_at, end_at, customer_name, phone, note, status)
    values (s.id, s.name, p_start, v_end, trim(p_name), v_phone, left(coalesce(p_note, ''), 300),
            case when cfg.require_approval then 'pending' else 'booked' end)
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'taken';
  end;
  return v_id;
end;
$$;

-- the customer keeps the booking id (a long random secret) in her browser
create or replace function my_booking(p_id uuid)
returns table (id uuid, service_name text, start_at timestamptz, end_at timestamptz, status text)
language sql stable security definer set search_path = public as $$
  select b.id, b.service_name, b.start_at, b.end_at, b.status from bookings b where b.id = p_id;
$$;

create or replace function cancel_booking(p_id uuid, p_phone text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare b bookings; cfg settings;
begin
  select * into cfg from settings where id = 1;
  select * into b from bookings where id = p_id and phone = clean_phone(p_phone) and status <> 'cancelled';
  if not found then raise exception 'not_found'; end if;
  if b.start_at < now() + make_interval(hours => cfg.cancel_hours) then raise exception 'too_late'; end if;
  update bookings set status = 'cancelled' where id = p_id;
end;
$$;

-- ---------- row level security ----------

alter table settings enable row level security;
alter table admins   enable row level security;
alter table services enable row level security;
alter table hours    enable row level security;
alter table blocks   enable row level security;
alter table openings enable row level security;
alter table bookings enable row level security;

drop policy if exists "public read settings" on settings;
drop policy if exists "admin write settings" on settings;
create policy "public read settings" on settings for select using (true);
create policy "admin write settings" on settings for all using (is_admin()) with check (is_admin());

drop policy if exists "public read services" on services;
drop policy if exists "admin write services" on services;
create policy "public read services" on services for select using (true);
create policy "admin write services" on services for all using (is_admin()) with check (is_admin());

drop policy if exists "public read hours" on hours;
drop policy if exists "admin write hours" on hours;
create policy "public read hours" on hours for select using (true);
create policy "admin write hours" on hours for all using (is_admin()) with check (is_admin());

drop policy if exists "public read openings" on openings;
drop policy if exists "admin write openings" on openings;
create policy "public read openings" on openings for select using (true);
create policy "admin write openings" on openings for all using (is_admin()) with check (is_admin());

drop policy if exists "admin blocks" on blocks;
create policy "admin blocks" on blocks for all using (is_admin()) with check (is_admin());

drop policy if exists "admin bookings" on bookings;
create policy "admin bookings" on bookings for all using (is_admin()) with check (is_admin());

drop policy if exists "admin sees admins" on admins;
create policy "admin sees admins" on admins for select using (is_admin());

-- table access for the API (row-level security above still decides which rows)
-- explicit, so it works whether or not "grant API access to new tables automatically" was ticked
grant usage on schema public to anon, authenticated;
grant select on settings, services, hours, openings to anon, authenticated;
grant select, insert, update, delete on settings, services, hours, openings, blocks, bookings, admins to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke insert, update, delete on settings, services, hours, openings, blocks, bookings, admins from anon;
revoke select on blocks, bookings, admins from anon;
grant execute on function is_admin() to anon, authenticated;

-- customers may only call these
revoke all on function book(bigint, timestamptz, text, text, text) from public;
grant execute on function busy_times(timestamptz, timestamptz) to anon, authenticated;
grant execute on function book(bigint, timestamptz, text, text, text) to anon, authenticated;
grant execute on function my_booking(uuid) to anon, authenticated;
grant execute on function cancel_booking(uuid, text) to anon, authenticated;

-- live updates for the admin screen (Supabase Realtime)
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'bookings') then
    alter publication supabase_realtime add table bookings;
  end if;
end $$;

-- ---------- starting data (edit freely from the admin screen) ----------

insert into settings (id, hours_note, terms) values (1, '🌙 תורים בערב: בתיאום ישיר עם הודיה בוואטסאפ', 'תקנון קביעת תורים
• התור נשמר עבורך מיד, אבל הוא ממתין לאישור של הודיה. תקבלי הודעה כשהתור יאושר.
• ביטול או שינוי של תור אפשריים עד 24 שעות לפני מועד התור, דרך האתר (“התורים שלי”) או בהודעת וואטסאפ.
• ביטול פחות מ-24 שעות לפני התור, או אי-הגעה, יחויבו במחיר המלא של הטיפול.
• איחור של יותר מ-10 דקות יקוצץ מזמן הטיפול, ככל שהדבר אפשרי.
תודה על ההבנה 💅') on conflict (id) do nothing;

insert into services (name, description, minutes, price, sort)
select * from (values
  ('לק ג׳ל', 'הסרה, טיפוח ציפורן ולק ג׳ל בצבע לבחירה', 90, 140, 1),
  ('בנייה בג׳ל', 'בנייה מלאה בטכניקת ג׳ל, צורה ואורך לבחירה', 120, 280, 2),
  ('ג׳ל ברגליים', 'טיפוח כפות הרגליים ולק ג׳ל', 60, 130, 3),
  ('עיצוב גבות', 'עיצוב וסידור הגבות לפי מבנה הפנים', 30, 70, 4),
  ('שעווה לפנים', 'המחיר לכל אזור: שפם, סנטר, לחיים או מצח', 15, 20, 5)
) v(name, description, minutes, price, sort)
where not exists (select 1 from services);

insert into hours (weekday, start_time, end_time)
select * from (values
  (0, time '09:00', time '15:30'),
  (1, time '09:00', time '15:30'),
  (2, time '09:00', time '15:30'),
  (3, time '09:00', time '15:30'),
  (4, time '09:00', time '15:30')
) v(weekday, start_time, end_time)
where not exists (select 1 from hours);

-- ---------- add-ons (e.g. French, nail completion) ----------
create table if not exists addons (
  id bigint generated always as identity primary key,
  name text not null check (length(name) between 2 and 60),
  price int not null default 0 check (price >= 0),
  sort int not null default 0,
  active boolean not null default true
);
alter table addons enable row level security;
drop policy if exists "public read addons" on addons;
drop policy if exists "admin write addons" on addons;
create policy "public read addons" on addons for select using (true);
create policy "admin write addons" on addons for all using (is_admin()) with check (is_admin());
grant select on addons to anon, authenticated;
grant select, insert, update, delete on addons to authenticated;
revoke insert, update, delete on addons from anon;
grant usage, select on all sequences in schema public to authenticated;
insert into addons (name, price, sort)
select * from (values ('השלמת ציפורן', 10, 1), ('פרנץ׳', 10, 2)) v(name, price, sort)
where not exists (select 1 from addons);

-- ⚠️ CHANGE THIS to the e-mail she will sign in with, then run this line again:
insert into admins (email) values ('owner@example.com') on conflict do nothing;
