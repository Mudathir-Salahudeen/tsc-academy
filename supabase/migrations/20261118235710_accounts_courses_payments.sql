-- The Software Chasers Academy: accounts, courses and payments (first release).
-- Run this once in Supabase: SQL Editor > New query > paste this file > Run.

-- 1. Types --------------------------------------------------------------------

create type public.user_role as enum ('student', 'admin', 'super_admin');
create type public.payment_status as enum ('pending', 'paid', 'failed', 'review', 'refunded');

-- 2. Tables -------------------------------------------------------------------

-- One row per person with an account. Filled in automatically when someone signs up.
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null default '',
  full_name    text not null default '',
  phone        text,
  learner_type text,
  child_name   text,
  role         public.user_role not null default 'student',
  created_at   timestamptz not null default now()
);
create index profiles_email_idx on public.profiles (lower(email));

-- Intakes, for example "January 2027". Only open cohorts take new students.
create table public.cohorts (
  id         text primary key,
  name       text not null,
  starts_on  date,
  is_open    boolean not null default false,
  created_at timestamptz not null default now()
);

-- Courses and their fees. The fee charged always comes from this table, never from the browser.
create table public.courses (
  id         text primary key,
  name       text not null,
  school     text,
  level      text,
  months     integer not null default 3 check (months between 1 and 24),
  fee_naira  integer not null check (fee_naira >= 100),
  is_active  boolean not null default true,
  sort       integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Which courses each admin looks after.
create table public.course_staff (
  course_id text not null,
  user_id   uuid not null,
  primary key (course_id, user_id),
  constraint course_staff_course_id_fkey foreign key (course_id) references public.courses (id) on delete cascade,
  constraint course_staff_user_id_fkey foreign key (user_id) references public.profiles (id) on delete cascade
);

-- Every payment attempt. Only the server (Edge Functions) writes to this table.
create table public.payments (
  reference   text primary key,
  user_id     uuid,
  email       text not null,
  course_id   text not null,
  cohort_id   text not null,
  amount_kobo bigint not null check (amount_kobo > 0),
  currency    text not null default 'NGN',
  status      public.payment_status not null default 'pending',
  access_code text,
  paystack_id bigint,
  channel     text,
  paid_at     timestamptz,
  note        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint payments_user_id_fkey foreign key (user_id) references public.profiles (id) on delete set null,
  constraint payments_course_id_fkey foreign key (course_id) references public.courses (id),
  constraint payments_cohort_id_fkey foreign key (cohort_id) references public.cohorts (id)
);
create index payments_user_idx on public.payments (user_id);
create index payments_status_idx on public.payments (status, created_at desc);

-- A student's place on a course for one cohort. Created when a payment is confirmed.
create table public.enrollments (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null,
  course_id         text not null,
  cohort_id         text not null,
  status            text not null default 'active' check (status in ('active', 'cancelled')),
  payment_reference text,
  created_at        timestamptz not null default now(),
  constraint enrollments_once unique (user_id, course_id, cohort_id),
  constraint enrollments_user_id_fkey foreign key (user_id) references public.profiles (id) on delete cascade,
  constraint enrollments_course_id_fkey foreign key (course_id) references public.courses (id),
  constraint enrollments_cohort_id_fkey foreign key (cohort_id) references public.cohorts (id),
  constraint enrollments_payment_fkey foreign key (payment_reference) references public.payments (reference)
);
create index enrollments_course_idx on public.enrollments (course_id, cohort_id);

-- 3. Helper functions ---------------------------------------------------------
-- These run with the owner's rights so row level security rules can call them
-- without looping back into the same rules.

create or replace function public.is_super_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'super_admin'
  );
$$;

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('admin', 'super_admin')
  );
$$;

create or replace function public.is_course_admin(p_course text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select public.is_super_admin() or exists (
    select 1
    from public.course_staff s
    join public.profiles p on p.id = s.user_id
    where s.course_id = p_course
      and s.user_id = auth.uid()
      and p.role in ('admin', 'super_admin')
  );
$$;

create or replace function public.can_view_profile(p_user uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select p_user = auth.uid()
      or public.is_super_admin()
      or exists (
        select 1
        from public.enrollments e
        join public.course_staff s on s.course_id = e.course_id
        join public.profiles me on me.id = s.user_id
        where e.user_id = p_user
          and s.user_id = auth.uid()
          and me.role in ('admin', 'super_admin')
      );
$$;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger courses_touch before update on public.courses
  for each row execute function public.touch_updated_at();

-- 4. New account > profile ----------------------------------------------------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, phone, learner_type, child_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    new.raw_user_meta_data ->> 'phone',
    new.raw_user_meta_data ->> 'learner_type',
    new.raw_user_meta_data ->> 'child_name'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 5. Row level security ---------------------------------------------------------

alter table public.profiles     enable row level security;
alter table public.cohorts      enable row level security;
alter table public.courses      enable row level security;
alter table public.course_staff enable row level security;
alter table public.payments     enable row level security;
alter table public.enrollments  enable row level security;

-- Profiles: people see their own; staff see the students on their courses.
create policy "profiles: read" on public.profiles
  for select to authenticated using (public.can_view_profile(id));
create policy "profiles: update own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Nobody can change their own role or email from the browser.
revoke all on public.profiles from anon;
revoke insert, update, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant update (full_name, phone, learner_type, child_name) on public.profiles to authenticated;

-- Cohorts and courses: anyone can read open items; only the super admin changes them.
create policy "cohorts: read" on public.cohorts
  for select to anon, authenticated using (true);
create policy "cohorts: super admin" on public.cohorts
  for all to authenticated using (public.is_super_admin()) with check (public.is_super_admin());

create policy "courses: read" on public.courses
  for select to anon, authenticated using (is_active or public.is_staff());
create policy "courses: super admin" on public.courses
  for all to authenticated using (public.is_super_admin()) with check (public.is_super_admin());

revoke insert, update, delete on public.cohorts, public.courses from anon;
grant select on public.cohorts, public.courses to anon, authenticated;
grant insert, update, delete on public.cohorts, public.courses to authenticated;

-- Course staff: admins see their own rows; the super admin manages them.
create policy "course_staff: read" on public.course_staff
  for select to authenticated using (user_id = auth.uid() or public.is_super_admin());
create policy "course_staff: super admin" on public.course_staff
  for all to authenticated using (public.is_super_admin()) with check (public.is_super_admin());

revoke all on public.course_staff from anon;
grant select, insert, update, delete on public.course_staff to authenticated;

-- Payments: students see their own; the super admin sees all. Only the server writes.
create policy "payments: read own" on public.payments
  for select to authenticated using (user_id = auth.uid());
create policy "payments: super admin read" on public.payments
  for select to authenticated using (public.is_super_admin());

revoke all on public.payments from anon, authenticated;
grant select on public.payments to authenticated;

-- Enrollments: students see their own; course admins see their courses; the super admin can fix them by hand.
create policy "enrollments: read own" on public.enrollments
  for select to authenticated using (user_id = auth.uid());
create policy "enrollments: course admins read" on public.enrollments
  for select to authenticated using (public.is_course_admin(course_id));
create policy "enrollments: super admin" on public.enrollments
  for all to authenticated using (public.is_super_admin()) with check (public.is_super_admin());

revoke all on public.enrollments from anon;
grant select, insert, update, delete on public.enrollments to authenticated;

-- 6. Payment settlement (server only) -------------------------------------------
-- Called by the Edge Functions after Paystack confirms a payment. Safe to call
-- more than once for the same payment: the second call changes nothing.

create or replace function public.fulfil_payment(
  p_reference   text,
  p_amount_kobo bigint,
  p_currency    text,
  p_paystack_id bigint,
  p_channel     text,
  p_paid_at     timestamptz
)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  v public.payments%rowtype;
begin
  select * into v from public.payments where reference = p_reference for update;
  if not found then
    return 'unknown';
  end if;
  if v.status = 'paid' then
    return 'paid';
  end if;
  if v.user_id is null then
    update public.payments
       set status = 'review', note = 'The account behind this payment no longer exists', updated_at = now()
     where reference = p_reference;
    return 'review';
  end if;
  if p_amount_kobo is distinct from v.amount_kobo or upper(coalesce(p_currency, '')) <> v.currency then
    update public.payments
       set status = 'review', paystack_id = p_paystack_id, channel = p_channel,
           note = format('Paystack reported %s %s; expected %s %s', p_amount_kobo, p_currency, v.amount_kobo, v.currency),
           updated_at = now()
     where reference = p_reference;
    return 'review';
  end if;

  update public.payments
     set status = 'paid', paystack_id = p_paystack_id, channel = p_channel,
         paid_at = coalesce(p_paid_at, now()), note = null, updated_at = now()
   where reference = p_reference;

  insert into public.enrollments (user_id, course_id, cohort_id, status, payment_reference)
  values (v.user_id, v.course_id, v.cohort_id, 'active', p_reference)
  on conflict (user_id, course_id, cohort_id)
  do update set status = 'active', payment_reference = excluded.payment_reference;

  return 'paid';
end;
$$;

create or replace function public.fail_payment(p_reference text, p_paystack_status text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  v_status public.payment_status;
begin
  update public.payments
     set status = 'failed', note = 'Paystack status: ' || coalesce(p_paystack_status, 'unknown'), updated_at = now()
   where reference = p_reference and status = 'pending'
  returning status into v_status;
  select status into v_status from public.payments where reference = p_reference;
  return coalesce(v_status::text, 'unknown');
end;
$$;

revoke all on function public.fulfil_payment(text, bigint, text, bigint, text, timestamptz) from public, anon, authenticated;
revoke all on function public.fail_payment(text, text) from public, anon, authenticated;
grant execute on function public.fulfil_payment(text, bigint, text, bigint, text, timestamptz) to service_role;
grant execute on function public.fail_payment(text, text) to service_role;

-- 7. Staff management (super admin only) ----------------------------------------
-- The person must already have an account. Use role 'student' to remove someone from staff.

create or replace function public.set_staff(p_email text, p_role public.user_role, p_courses text[] default '{}')
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not public.is_super_admin() then
    raise exception 'Only the super admin can manage staff';
  end if;
  select id into v_id from public.profiles where lower(email) = lower(trim(p_email)) limit 1;
  if v_id is null then
    raise exception 'No account uses that email yet. Ask them to create an account on the site first.';
  end if;
  if v_id = auth.uid() and p_role <> 'super_admin' then
    raise exception 'You cannot remove your own super admin role';
  end if;
  update public.profiles set role = p_role where id = v_id;
  delete from public.course_staff where user_id = v_id;
  if p_role = 'admin' then
    insert into public.course_staff (course_id, user_id)
    select c.id, v_id from public.courses c where c.id = any (coalesce(p_courses, '{}'))
    on conflict do nothing;
  end if;
end;
$$;

-- 8. Who may call the helper functions -------------------------------------------

revoke all on function public.is_super_admin() from public;
revoke all on function public.is_staff() from public;
revoke all on function public.is_course_admin(text) from public;
revoke all on function public.can_view_profile(uuid) from public;
revoke all on function public.set_staff(text, public.user_role, text[]) from public;
revoke all on function public.handle_new_user() from public, anon, authenticated;

grant execute on function public.is_super_admin() to anon, authenticated, service_role;
grant execute on function public.is_staff() to anon, authenticated, service_role;
grant execute on function public.is_course_admin(text) to authenticated, service_role;
grant execute on function public.can_view_profile(uuid) to authenticated, service_role;
grant execute on function public.set_staff(text, public.user_role, text[]) to authenticated;

-- 9. Starting data ----------------------------------------------------------------

insert into public.cohorts (id, name, starts_on, is_open) values
  ('2027-01', 'January 2027', null, true);

insert into public.courses (id, name, school, level, months, fee_naira, sort) values
  ('da',   'Data Analysis',                    'data',     'Beginner',     3, 100000, 1),
  ('ux',   'UI/UX Design',                     'design',   'Beginner',     3, 100000, 2),
  ('dv',   'Data Visualisation with Power BI', 'data',     'Beginner',     3, 100000, 3),
  ('de',   'Data Engineering on Azure',        'cloud',    'Intermediate', 6, 150000, 4),
  ('aml',  'Azure Machine Learning',           'cloud',    'Intermediate', 3, 150000, 5),
  ('air',  'AI for Research',                  'research', 'Beginner',     3, 150000, 6),
  ('ml',   'Machine Learning',                 'data',     'Intermediate', 6, 150000, 7),
  ('ds',   'Data Science',                     'data',     'Intermediate', 6, 150000, 8),
  ('dev',  'Software Development with AI',     'software', 'Beginner',     3, 150000, 9),
  ('kids', 'Programming for Kids',             'kids',     'Beginner',     3, 100000, 10);
