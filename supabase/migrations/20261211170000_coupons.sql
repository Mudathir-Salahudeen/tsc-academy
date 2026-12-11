-- Coupons: a % discount (up to 100% = free) on one course or any course, with an end date and an optional use limit.
create table if not exists public.coupons (
  code text primary key check (code ~ '^[A-Z0-9-]{4,30}$'),
  course_id text references public.courses(id) on delete cascade,      -- null = any course
  percent_off int not null check (percent_off between 1 and 100),
  expires_at timestamptz not null,
  max_uses int check (max_uses is null or max_uses > 0),               -- null = no limit
  note text check (note is null or length(note) <= 200),
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create table if not exists public.coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  code text not null references public.coupons(code) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id text not null,
  cohort_id text,
  payment_reference text unique,
  percent_off int not null,
  discount_kobo bigint not null default 0,
  paid_kobo bigint not null default 0,
  created_at timestamptz not null default now(),
  unique (code, user_id)
);
alter table public.coupons enable row level security;
alter table public.coupon_redemptions enable row level security;

drop policy if exists "coupons: staff" on public.coupons;
create policy "coupons: staff" on public.coupons for all
  using (private.is_super_admin() or (course_id is not null and private.is_course_admin(course_id)))
  with check (private.is_super_admin() or (course_id is not null and private.is_course_admin(course_id)));
drop policy if exists "redemptions: read" on public.coupon_redemptions;
create policy "redemptions: read" on public.coupon_redemptions for select
  using (user_id = auth.uid() or private.is_super_admin() or private.is_course_admin(course_id));

alter table public.payments add column if not exists coupon_code text;
alter table public.payments add column if not exists discount_kobo bigint not null default 0;
alter table public.payments drop constraint if exists payments_amount_kobo_check;
alter table public.payments add constraint payments_amount_kobo_check check (amount_kobo >= 0);

-- How many times a coupon has been used.
create or replace function private.coupon_uses(p_code text) returns int
  language sql stable security definer set search_path = ''
as $$ select count(*)::int from public.coupon_redemptions where code = p_code $$;

-- Free (100%) coupon: record a ₦0 payment, enroll and count the use, all at once.
create or replace function public.coupon_free_enroll(p_reference text, p_user uuid, p_email text, p_course text, p_cohort text, p_code text, p_discount_kobo bigint)
  returns text language plpgsql security definer set search_path = ''
as $$
declare c public.coupons%rowtype;
begin
  select * into c from public.coupons where code = p_code for update;
  if not found or not c.is_active or c.expires_at < now() then return 'invalid'; end if;
  if c.percent_off <> 100 then return 'invalid'; end if;
  if c.course_id is not null and c.course_id <> p_course then return 'invalid'; end if;
  if c.max_uses is not null and private.coupon_uses(p_code) >= c.max_uses then return 'used_up'; end if;
  if exists (select 1 from public.coupon_redemptions where code = p_code and user_id = p_user) then return 'already_used'; end if;
  insert into public.payments (reference, user_id, email, course_id, cohort_id, amount_kobo, status, channel, paid_at, coupon_code, discount_kobo, note)
    values (p_reference, p_user, p_email, p_course, p_cohort, 0, 'paid', 'coupon', now(), p_code, p_discount_kobo, 'Free with coupon ' || p_code);
  insert into public.enrollments (user_id, course_id, cohort_id, status, payment_reference)
    values (p_user, p_course, p_cohort, 'active', p_reference)
    on conflict (user_id, course_id, cohort_id) do update set status = 'active', payment_reference = excluded.payment_reference;
  insert into public.coupon_redemptions (code, user_id, course_id, cohort_id, payment_reference, percent_off, discount_kobo, paid_kobo)
    values (p_code, p_user, p_course, p_cohort, p_reference, 100, p_discount_kobo, 0);
  return 'paid';
end $$;
revoke all on function public.coupon_free_enroll(text, uuid, text, text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.coupon_free_enroll(text, uuid, text, text, text, text, bigint) to service_role;
revoke all on function private.coupon_uses(text) from public, anon, authenticated;

-- Paid with a discount: count the coupon use when the payment is confirmed.
create or replace function public.fulfil_payment(p_reference text, p_amount_kobo bigint, p_currency text, p_paystack_id bigint, p_channel text, p_paid_at timestamp with time zone)
 returns text language plpgsql security definer set search_path to ''
as $function$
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

  if v.coupon_code is not null then
    insert into public.coupon_redemptions (code, user_id, course_id, cohort_id, payment_reference, percent_off, discount_kobo, paid_kobo)
    select v.coupon_code, v.user_id, v.course_id, v.cohort_id, p_reference, c.percent_off, v.discount_kobo, v.amount_kobo
      from public.coupons c where c.code = v.coupon_code
    on conflict do nothing;
  end if;

  return 'paid';
end;
$function$;
