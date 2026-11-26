-- Nails · update 3 — paste into Supabase → SQL Editor → Run (safe to run more than once)
-- New bookings wait for the owner's approval ("pending"). A pending booking already holds its time.

alter table settings add column if not exists require_approval boolean not null default true;

alter table bookings drop constraint if exists bookings_status_check;
alter table bookings add constraint bookings_status_check check (status in ('pending', 'booked', 'cancelled'));

alter table bookings drop constraint if exists no_double_booking;
alter table bookings add constraint no_double_booking
  exclude using gist (tstzrange(start_at, end_at, '[)') with &&) where (status <> 'cancelled');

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
