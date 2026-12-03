-- Skyline Weather solar alerts (applied to the shared project htkbjbfjipbrzidnafrs on 2026-11-29).

-- iPhones that want solar weather push notifications. Only the skyline-alerts edge function
-- (service role) reads or writes this table.
create table if not exists public.skyline_push_devices (
  token       text primary key,                 -- APNs device token (hex)
  env         text not null default 'production' check (env in ('production','sandbox')),
  lat         double precision not null,
  lon         double precision not null,
  place       text,
  tz          text,
  prefs       jsonb not null default '{}'::jsonb, -- {x, g3, aurora, gps, ten}
  last_sent   jsonb not null default '{}'::jsonb, -- dedupe keys per alert type
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.skyline_push_devices enable row level security;
revoke all on public.skyline_push_devices from anon, authenticated;

-- Shared key between the cron job and the function, kept in the vault.
select vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'skyline_alerts_tick_key', 'Skyline Weather solar alerts: cron -> edge function key')
where not exists (select 1 from vault.secrets where name = 'skyline_alerts_tick_key');

create or replace function public.skyline_tick_key() returns text
language sql security definer set search_path = '' stable as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'skyline_alerts_tick_key'
$$;
revoke all on function public.skyline_tick_key() from public, anon, authenticated;
grant execute on function public.skyline_tick_key() to service_role;

-- Every 10 minutes.
select cron.schedule('skyline-alerts-tick', '4-59/10 * * * *', $cron$
  select net.http_post(
    url := 'https://htkbjbfjipbrzidnafrs.supabase.co/functions/v1/skyline-alerts/tick',
    headers := jsonb_build_object('content-type','application/json','x-skyline-key',
      (select decrypted_secret from vault.decrypted_secrets where name = 'skyline_alerts_tick_key')),
    body := '{}'::jsonb, timeout_milliseconds := 60000)
$cron$);
