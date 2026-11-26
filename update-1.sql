-- Nails · update 1 — paste into Supabase → SQL Editor → Run (safe to run more than once)
-- adds the add-ons price list and the full address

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

update settings set address = 'אסתר המלכה 7, קומה 3 דירה 9, כרמי גת' where id = 1;
