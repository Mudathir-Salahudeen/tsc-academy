-- Course content, waitlist and staff-added students.
-- 1. Courses can be open for enrollment or on a waitlist, and carry a length and class times.
-- 2. Sessions (lessons) for each course and cohort. Students on the course see the outline at once,
--    the session content from its class day, and the answers from the day after (Lagos time).
-- 3. Files for sessions live in a private storage bucket and follow the same rules.
-- 4. A waitlist anyone can join for courses that are not open yet.

alter table public.courses
  add column enroll_status text not null default 'open' check (enroll_status in ('open', 'waitlist')),
  add column length_label text,
  add column schedule text;

update public.courses set enroll_status = 'waitlist' where id <> 'da';
update public.courses set length_label = '8 weeks', schedule = 'Mondays to Wednesdays, 11am to 1pm' where id = 'da';

-- The Data Analysis class that started on Monday 7 December 2026.
insert into public.cohorts (id, name, starts_on, is_open) values ('2026-12', 'December 2026', '2026-12-07', true)
  on conflict (id) do update set name = excluded.name, starts_on = excluded.starts_on, is_open = true;
update public.cohorts set is_open = false where id <> '2026-12';
-- Move any Data Analysis test enrollments from January 2027 into this class.
update public.payments set cohort_id = '2026-12' where course_id = 'da' and cohort_id = '2027-01';
update public.enrollments set cohort_id = '2026-12' where course_id = 'da' and cohort_id = '2027-01'
  and not exists (select 1 from public.enrollments e2 where e2.user_id = enrollments.user_id and e2.course_id = 'da' and e2.cohort_id = '2026-12');

create or replace function private.lagos_today()
returns date language sql stable set search_path = ''
as $$ select (now() at time zone 'Africa/Lagos')::date; $$;

create or replace function private.is_enrolled(p_course text, p_cohort text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.enrollments e
    where e.user_id = auth.uid() and e.course_id = p_course and e.cohort_id = p_cohort and e.status = 'active'
  );
$$;

create table public.lessons (
  id         uuid primary key default gen_random_uuid(),
  course_id  text not null references public.courses (id) on delete cascade,
  cohort_id  text not null references public.cohorts (id) on delete cascade,
  num        integer not null check (num between 0 and 200),
  week       integer,
  module     text not null default '',
  title      text not null,
  class_date date not null,
  class_time text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint lessons_once unique (course_id, cohort_id, num)
);
create trigger lessons_touch before update on public.lessons for each row execute function public.touch_updated_at();

create table public.lesson_content (
  lesson_id uuid primary key references public.lessons (id) on delete cascade,
  body      jsonb not null default '{}'::jsonb
);

create table public.lesson_answers (
  lesson_id uuid primary key references public.lessons (id) on delete cascade,
  body      jsonb not null default '{}'::jsonb
);

create table public.lesson_files (
  id         uuid primary key default gen_random_uuid(),
  course_id  text not null references public.courses (id) on delete cascade,
  cohort_id  text not null references public.cohorts (id) on delete cascade,
  lesson_id  uuid references public.lessons (id) on delete cascade,
  kind       text not null default 'file' check (kind in ('slides', 'guide', 'dataset', 'notebook', 'solution', 'handout', 'staff', 'file')),
  title      text not null,
  path       text not null unique,
  size_bytes bigint,
  audience   text not null default 'student' check (audience in ('student', 'after', 'staff')),
  sort       integer not null default 0,
  created_at timestamptz not null default now()
);
create index lesson_files_lesson_idx on public.lesson_files (lesson_id);

create table public.waitlist (
  id         uuid primary key default gen_random_uuid(),
  course_id  text not null references public.courses (id) on delete cascade,
  full_name  text not null check (char_length(full_name) between 2 and 120),
  email      text not null check (char_length(email) between 5 and 200 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  phone      text not null check (char_length(phone) between 7 and 30),
  note       text check (note is null or char_length(note) <= 1000),
  created_at timestamptz not null default now()
);
create unique index waitlist_once on public.waitlist (course_id, lower(email));

-- Access helpers for sessions and files.
create or replace function private.lesson_state(p_lesson uuid)
returns text language sql stable security definer set search_path = ''
as $$
  -- 'staff' for course admins, 'after' once the class day has passed, 'open' on the class day, otherwise 'locked'.
  select case
    when private.is_course_admin(l.course_id) then 'staff'
    when not private.is_enrolled(l.course_id, l.cohort_id) then 'none'
    when l.class_date < private.lagos_today() then 'after'
    when l.class_date = private.lagos_today() then 'open'
    else 'locked' end
  from public.lessons l where l.id = p_lesson;
$$;

create or replace function private.can_read_file(p_file public.lesson_files)
returns boolean language sql stable security definer set search_path = ''
as $$
  select case
    when private.is_course_admin(p_file.course_id) then true
    when p_file.audience = 'staff' then false
    when not private.is_enrolled(p_file.course_id, p_file.cohort_id) then false
    when p_file.lesson_id is null then true
    when p_file.audience = 'after' then private.lesson_state(p_file.lesson_id) = 'after'
    else private.lesson_state(p_file.lesson_id) in ('open', 'after') end;
$$;

create or replace function private.can_read_path(p_path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.lesson_files f where f.path = p_path and private.can_read_file(f));
$$;

revoke all on function private.lagos_today() from public;
revoke all on function private.is_enrolled(text, text) from public;
revoke all on function private.lesson_state(uuid) from public;
revoke all on function private.can_read_file(public.lesson_files) from public;
revoke all on function private.can_read_path(text) from public;
grant execute on function private.lagos_today() to authenticated, service_role;
grant execute on function private.is_enrolled(text, text) to authenticated, service_role;
grant execute on function private.lesson_state(uuid) to authenticated, service_role;
grant execute on function private.can_read_file(public.lesson_files) to authenticated, service_role;
grant execute on function private.can_read_path(text) to authenticated, service_role;

alter table public.lessons enable row level security;
alter table public.lesson_content enable row level security;
alter table public.lesson_answers enable row level security;
alter table public.lesson_files enable row level security;
alter table public.waitlist enable row level security;

-- Students on the course see the full outline (titles and dates) from day one.
create policy "lessons: read" on public.lessons for select to authenticated
  using (private.is_course_admin(course_id) or private.is_enrolled(course_id, cohort_id));
create policy "lessons: course admins" on public.lessons for all to authenticated
  using (private.is_course_admin(course_id)) with check (private.is_course_admin(course_id));

create policy "lesson_content: read" on public.lesson_content for select to authenticated
  using (private.lesson_state(lesson_id) in ('staff', 'open', 'after'));
create policy "lesson_content: course admins" on public.lesson_content for all to authenticated
  using (private.lesson_state(lesson_id) = 'staff') with check (private.lesson_state(lesson_id) = 'staff');

create policy "lesson_answers: read" on public.lesson_answers for select to authenticated
  using (private.lesson_state(lesson_id) in ('staff', 'after'));
create policy "lesson_answers: course admins" on public.lesson_answers for all to authenticated
  using (private.lesson_state(lesson_id) = 'staff') with check (private.lesson_state(lesson_id) = 'staff');

create policy "lesson_files: read" on public.lesson_files for select to authenticated
  using (private.can_read_file(lesson_files));
create policy "lesson_files: course admins" on public.lesson_files for all to authenticated
  using (private.is_course_admin(course_id)) with check (private.is_course_admin(course_id));

create policy "waitlist: anyone can join" on public.waitlist for insert to anon, authenticated
  with check (exists (select 1 from public.courses c where c.id = course_id and c.is_active));
create policy "waitlist: course admins read" on public.waitlist for select to authenticated
  using (private.is_course_admin(course_id));
create policy "waitlist: super admin removes" on public.waitlist for delete to authenticated
  using (private.is_super_admin());

grant select on public.lessons, public.lesson_content, public.lesson_answers, public.lesson_files to authenticated;
grant insert, update, delete on public.lessons, public.lesson_content, public.lesson_answers, public.lesson_files to authenticated;
grant insert on public.waitlist to anon, authenticated;
grant select, delete on public.waitlist to authenticated;

-- Private bucket for course files. Paths start with the course id: da/2026-12/s01/file.xlsx
insert into storage.buckets (id, name, public, file_size_limit)
values ('course-files', 'course-files', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

create policy "course-files: read" on storage.objects for select to authenticated
  using (bucket_id = 'course-files' and (private.can_read_path(name) or private.is_course_admin(split_part(name, '/', 1))));
create policy "course-files: course admins add" on storage.objects for insert to authenticated
  with check (bucket_id = 'course-files' and private.is_course_admin(split_part(name, '/', 1)));
create policy "course-files: course admins change" on storage.objects for update to authenticated
  using (bucket_id = 'course-files' and private.is_course_admin(split_part(name, '/', 1)))
  with check (bucket_id = 'course-files' and private.is_course_admin(split_part(name, '/', 1)));
create policy "course-files: course admins remove" on storage.objects for delete to authenticated
  using (bucket_id = 'course-files' and private.is_course_admin(split_part(name, '/', 1)));
