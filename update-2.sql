-- Nails · update 2 — paste into Supabase → SQL Editor → Run (safe to run more than once)
-- 1) one-off extra openings  2) booking check that accepts them  3) her real weekly hours

create table if not exists openings (
  id bigint generated always as identity primary key,
  start_at timestamptz not null,
  end_at timestamptz not null,
  note text not null default '',
  check (end_at > start_at)
);

alter table openings enable row level security;
drop policy if exists "public read openings" on openings;
drop policy if exists "admin write openings" on openings;
create policy "public read openings" on openings for select using (true);
create policy "admin write openings" on openings for all using (is_admin()) with check (is_admin());
grant select on openings to anon, authenticated;
grant select, insert, update, delete on openings to authenticated;
revoke insert, update, delete on openings from anon;
grant usage, select on all sequences in schema public to authenticated;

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
    insert into bookings (service_id, service_name, start_at, end_at, customer_name, phone, note)
    values (s.id, s.name, p_start, v_end, trim(p_name), v_phone, left(coalesce(p_note, ''), 300))
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'taken';
  end;
  return v_id;
end;
$$;

-- weekly hours: Sunday–Thursday 09:00–15:30, evenings on Sunday and Wednesday 19:15–22:30
delete from hours;
insert into hours (weekday, start_time, end_time) values
  (0, '09:00', '15:30'), (0, '19:15', '22:30'),
  (1, '09:00', '15:30'),
  (2, '09:00', '15:30'),
  (3, '09:00', '15:30'), (3, '19:15', '22:30'),
  (4, '09:00', '15:30');

-- a 30-minute grid fits her hours best
update settings set slot_step = 30 where id = 1;
