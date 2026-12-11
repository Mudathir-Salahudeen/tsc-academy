-- Sessions open when the tutor opens them, not by date, and answers when the tutor releases them.
-- Class dates and times stay as the plan and can be changed per session.
alter table public.lessons
  add column is_open boolean not null default false,
  add column answers_open boolean not null default false;

-- Data Analysis, December 2026 class: "Before you start" and sessions 1 to 3 have been taught.
update public.lessons set is_open = true where course_id = 'da' and cohort_id = '2026-12' and num <= 3;
update public.lessons set answers_open = true where course_id = 'da' and cohort_id = '2026-12' and num between 1 and 3;

-- New class time: 2pm to 4pm.
update public.lessons set class_time = '2:00 pm to 4:00 pm' where course_id = 'da' and cohort_id = '2026-12' and num > 0;
update public.courses set schedule = 'Mondays to Wednesdays, 2pm to 4pm' where id = 'da';

create or replace function private.lesson_state(p_lesson uuid)
returns text language sql stable security definer set search_path = ''
as $$
  -- 'staff' for course admins; for students: 'after' once answers are released,
  -- 'open' once the session is opened, otherwise 'locked'.
  select case
    when private.is_course_admin(l.course_id) then 'staff'
    when not private.is_enrolled(l.course_id, l.cohort_id) then 'none'
    when l.is_open and l.answers_open then 'after'
    when l.is_open then 'open'
    else 'locked' end
  from public.lessons l where l.id = p_lesson;
$$;
