-- Re-check unfinished payments with Paystack every 5 minutes.
create extension if not exists pg_net;
create extension if not exists pg_cron;

create table if not exists private.app_keys (name text primary key, value text not null);
revoke all on private.app_keys from public, anon, authenticated;
insert into private.app_keys(name, value)
  values ('sweep', encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict (name) do nothing;

-- Lets the sweep function confirm the scheduler's key without exposing it.
create or replace function public.sweep_key_ok(k text) returns boolean
  language sql security definer set search_path = '' stable
as $$ select exists(select 1 from private.app_keys where name = 'sweep' and value = k) $$;
revoke all on function public.sweep_key_ok(text) from public, anon, authenticated;
grant execute on function public.sweep_key_ok(text) to service_role;

select cron.unschedule('sweep-payments') where exists (select 1 from cron.job where jobname = 'sweep-payments');
select cron.schedule('sweep-payments', '*/5 * * * *', $job$
  select net.http_post(
    url := 'https://ybyruvzskszfistpgrar.supabase.co/functions/v1/sweep-payments',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-sweep-key', (select value from private.app_keys where name = 'sweep')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000)
$job$);
