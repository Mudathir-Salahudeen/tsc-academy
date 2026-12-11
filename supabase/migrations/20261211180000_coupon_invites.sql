-- A record of each coupon email sent, so staff can see who was invited and whether they used it.
create table if not exists public.coupon_invites (
  id uuid primary key default gen_random_uuid(),
  code text not null references public.coupons(code) on delete cascade,
  email text not null check (length(email) <= 254),
  sent boolean not null default false,
  sent_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists coupon_invites_code on public.coupon_invites (code);
alter table public.coupon_invites enable row level security;

-- Staff who can manage the coupon can read its invites. Only the send-coupon function writes them.
drop policy if exists "coupon invites: read" on public.coupon_invites;
create policy "coupon invites: read" on public.coupon_invites for select
  using (exists (select 1 from public.coupons c where c.code = coupon_invites.code
                 and (private.is_super_admin() or (c.course_id is not null and private.is_course_admin(c.course_id)))));
