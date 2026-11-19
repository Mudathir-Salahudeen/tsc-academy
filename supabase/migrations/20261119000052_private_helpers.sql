-- Move the access-rule helpers out of the public API.
-- Supabase only publishes the public schema through its web API. Functions in
-- the private schema can still be used by the security rules, but nobody can
-- call them directly from a browser.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated, service_role;

create or replace function private.is_super_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'super_admin'
  );
$$;

create or replace function private.is_staff()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('admin', 'super_admin')
  );
$$;

create or replace function private.is_course_admin(p_course text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select private.is_super_admin() or exists (
    select 1
    from public.course_staff s
    join public.profiles p on p.id = s.user_id
    where s.course_id = p_course
      and s.user_id = auth.uid()
      and p.role in ('admin', 'super_admin')
  );
$$;

create or replace function private.can_view_profile(p_user uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select p_user = auth.uid()
      or private.is_super_admin()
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

revoke all on all functions in schema private from public;
grant execute on function private.is_super_admin() to anon, authenticated, service_role;
grant execute on function private.is_staff() to anon, authenticated, service_role;
grant execute on function private.is_course_admin(text) to authenticated, service_role;
grant execute on function private.can_view_profile(uuid) to authenticated, service_role;

-- Point the security rules at the private helpers.
drop policy "profiles: read" on public.profiles;
create policy "profiles: read" on public.profiles
  for select to authenticated using (private.can_view_profile(id));

drop policy "cohorts: super admin" on public.cohorts;
create policy "cohorts: super admin" on public.cohorts
  for all to authenticated using (private.is_super_admin()) with check (private.is_super_admin());

drop policy "courses: read" on public.courses;
create policy "courses: read" on public.courses
  for select to anon, authenticated using (is_active or private.is_staff());

drop policy "courses: super admin" on public.courses;
create policy "courses: super admin" on public.courses
  for all to authenticated using (private.is_super_admin()) with check (private.is_super_admin());

drop policy "course_staff: read" on public.course_staff;
create policy "course_staff: read" on public.course_staff
  for select to authenticated using (user_id = auth.uid() or private.is_super_admin());

drop policy "course_staff: super admin" on public.course_staff;
create policy "course_staff: super admin" on public.course_staff
  for all to authenticated using (private.is_super_admin()) with check (private.is_super_admin());

drop policy "payments: super admin read" on public.payments;
create policy "payments: super admin read" on public.payments
  for select to authenticated using (private.is_super_admin());

drop policy "enrollments: course admins read" on public.enrollments;
create policy "enrollments: course admins read" on public.enrollments
  for select to authenticated using (private.is_course_admin(course_id));

drop policy "enrollments: super admin" on public.enrollments;
create policy "enrollments: super admin" on public.enrollments
  for all to authenticated using (private.is_super_admin()) with check (private.is_super_admin());

-- The staff tool stays public (the site calls it) but now checks with the private helper,
-- and only signed-in people may call it.
create or replace function public.set_staff(p_email text, p_role public.user_role, p_courses text[] default '{}')
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not private.is_super_admin() then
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
revoke all on function public.set_staff(text, public.user_role, text[]) from public, anon;
grant execute on function public.set_staff(text, public.user_role, text[]) to authenticated;

-- Remove the old public copies.
drop function public.can_view_profile(uuid);
drop function public.is_course_admin(text);
drop function public.is_staff();
drop function public.is_super_admin();
