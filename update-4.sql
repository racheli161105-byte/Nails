-- Nails · update 4 — paste into Supabase → SQL Editor → Run (safe to run more than once)
-- Terms shown to customers when they open the site, a 24-hour cancellation window to match them,
-- back-to-back times with no gaps, a 90-minute gel treatment, the new name,
-- and evenings by arrangement only (not bookable online).

alter table settings add column if not exists terms text not null default '';
alter table settings add column if not exists compact boolean not null default true;
alter table settings add column if not exists hours_note text not null default '';

update settings set
  name = 'Hodaya',
  tagline = 'Nails & Brows',
  hours_note = '🌙 תורים בערב: בתיאום ישיר עם הודיה בוואטסאפ',
  compact = true,
  cancel_hours = 24,
  terms = 'תקנון קביעת תורים
• התור נשמר עבורך מיד, אבל הוא ממתין לאישור של הודיה. תקבלי הודעה כשהתור יאושר.
• ביטול או שינוי של תור אפשריים עד 24 שעות לפני מועד התור, דרך האתר (“התורים שלי”) או בהודעת וואטסאפ.
• ביטול פחות מ-24 שעות לפני התור, או אי-הגעה, יחויבו במחיר המלא של הטיפול.
• איחור של יותר מ-10 דקות יקוצץ מזמן הטיפול, ככל שהדבר אפשרי.
תודה על ההבנה 💅'
where id = 1;

-- gel takes an hour and a half: 09:00, then 10:30, 12:00 …
update services set minutes = 90 where name = 'לק ג׳ל';

-- evenings are arranged directly with Hodaya, so they are not offered online
delete from hours where start_time >= '17:00';
