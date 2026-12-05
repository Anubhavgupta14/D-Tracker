-- D-Tracker schema. Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to re-run.
--
-- Security model: Row Level Security is ON for every table and there are NO policies,
-- so the publishable (anon) key can read or write nothing. Only the Next.js server,
-- using SUPABASE_SECRET_KEY (which bypasses RLS), touches this data, and it only does
-- so for a device that has entered APP_PASSCODE.

-- ---------- Cycle tracking ----------

create table if not exists public.periods (
  start       date primary key,
  "end"       date check ("end" is null or "end" >= start),
  updated_at  timestamptz not null default now()
);

create table if not exists public.day_logs (
  day         date primary key,
  pain        smallint check (pain between 0 and 10),
  moods       text[] not null default '{}',
  updated_at  timestamptz not null default now()
);

-- One row (id = 1): cycle settings and small stats.
create table if not exists public.app_settings (
  id                 smallint primary key default 1 check (id = 1),
  cycle_length       smallint not null default 28 check (cycle_length between 15 and 60),
  period_length      smallint not null default 5 check (period_length between 1 and 15),
  treats_opened      integer  not null default 0,
  best_crush_score   integer  not null default 0,
  jarvis_introduced  boolean  not null default false,
  updated_at         timestamptz not null default now()
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- ---------- Jarvis ----------

-- What she sees in the Jarvis tab (her messages, replies, tool steps, date plans…).
create table if not exists public.jarvis_messages (
  id          text primary key,
  seq         bigint generated always as identity,
  kind        text not null,
  payload     jsonb not null,
  created_at  timestamptz not null default now()
);
create index if not exists jarvis_messages_seq_idx on public.jarvis_messages (seq);

-- One row (id = 1): the conversation as Gemini sees it (kept by the server).
create table if not exists public.jarvis_history (
  id          smallint primary key default 1 check (id = 1),
  contents    jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now()
);
insert into public.jarvis_history (id) values (1) on conflict (id) do nothing;

-- ---------- Glow (makeup assistant) ----------

-- One row (id = 1): her beauty profile, used to personalize suggestions.
create table if not exists public.glow_profile (
  id          smallint primary key default 1 check (id = 1),
  profile     jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);
insert into public.glow_profile (id) values (1) on conflict (id) do nothing;

-- Looks she saved for later.
create table if not exists public.glow_looks (
  id          text primary key,
  payload     jsonb not null,
  created_at  timestamptz not null default now()
);

-- ---------- Live location ----------

-- A stretch of time she chose to share her location (or Help mode / a request shared it).
create table if not exists public.location_shares (
  id             uuid primary key,
  reason         text not null default 'share' check (reason in ('share', 'sos', 'request')),
  started_at     timestamptz not null default now(),
  ends_at        timestamptz not null,
  stopped_at     timestamptz,
  last_point_at  timestamptz
);
create index if not exists location_shares_started_idx on public.location_shares (started_at desc);
-- Widen the reason check on an already-created table (safe to re-run).
alter table public.location_shares drop constraint if exists location_shares_reason_check;
alter table public.location_shares
  add constraint location_shares_reason_check check (reason in ('share', 'sos', 'request'));

-- The points her phone sent during a share.
create table if not exists public.location_points (
  id           bigint generated always as identity primary key,
  share_id     uuid not null references public.location_shares (id) on delete cascade,
  lat          double precision not null check (lat between -90 and 90),
  lng          double precision not null check (lng between -180 and 180),
  accuracy     real,
  speed        real,
  battery      real,
  recorded_at  timestamptz not null,
  created_at   timestamptz not null default now()
);
create index if not exists location_points_share_idx on public.location_points (share_id, recorded_at);

-- ---------- Push + location-on-request ----------

-- Expo push tokens from her phone (single-user app, so no owner column).
-- Used for two things, both visible to her: a health check (an uninstalled app
-- shows up as a 'not_registered' push receipt) and delivering a location request.
create table if not exists public.push_tokens (
  token         text primary key,
  platform      text,
  status        text not null default 'unknown' check (status in ('unknown', 'ok', 'not_registered')),
  last_ticket   text,          -- Expo push ticket id, to look up the receipt later
  ticket_at     timestamptz,   -- when that ticket was issued (receipts need ~15 min)
  last_ping_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- An admin (parent) asked for a location. The phone fulfils it by starting a
-- normal, VISIBLE foreground-service share — never a silent read.
create table if not exists public.location_requests (
  id          uuid primary key,
  status      text not null default 'pending' check (status in ('pending', 'done')),
  share_id    uuid references public.location_shares (id) on delete set null,
  created_at  timestamptz not null default now(),
  done_at     timestamptz
);
create index if not exists location_requests_pending_idx on public.location_requests (status, created_at desc);

-- Wrong admin passcodes, to slow down guessing across every server instance.
create table if not exists public.admin_login_failures (
  id  bigint generated always as identity primary key,
  at  timestamptz not null default now(),
  ip  text
);
create index if not exists admin_login_failures_at_idx on public.admin_login_failures (at);

-- ---------- Music (Spotify) ----------

-- His Spotify account, connected once from the admin page. Single row. Spotify
-- refresh tokens last 6 months from authorized_at; after that he reconnects.
create table if not exists public.spotify_account (
  id                 int primary key default 1 check (id = 1),
  refresh_token      text not null,
  access_token       text,
  access_expires_at  timestamptz,
  authorized_at      timestamptz not null default now(),
  display_name       text,
  for_her_playlist   text,   -- he adds songs here; the newest is her song of the day
  us_playlist        text,   -- songs she saves
  from_her_playlist  text,   -- songs she dedicates to him
  updated_at         timestamptz not null default now()
);

-- Songs she dedicated to him (also added to his "From her" playlist and emailed).
create table if not exists public.song_dedications (
  id          bigint generated always as identity primary key,
  track_id    text not null,
  title       text not null,
  artist      text not null,
  image       text,
  note        text,
  created_at  timestamptz not null default now()
);
create index if not exists song_dedications_created_idx on public.song_dedications (created_at desc);

-- ---------- Health (only what she chooses to share) ----------

-- One row per day of her Health Connect totals, sent by her phone ONLY while she has
-- "Share with Anubhav" turned on in the app. Turning it off deletes every row.
create table if not exists public.health_daily (
  day          date primary key,
  steps        int,
  distance_km  numeric(6,2),
  active_kcal  int,
  total_kcal   int,
  tdee_kcal    int,
  weight_kg    numeric(5,1),
  height_cm    int,
  updated_at   timestamptz not null default now()
);

-- ---------- Her "busy" status (shown to him on the admin page) ----------

-- Single row. busy_until null with busy = true means "until she turns it off".
create table if not exists public.busy_status (
  id          int primary key default 1 check (id = 1),
  busy        boolean not null default false,
  busy_until  timestamptz,
  note        text,
  set_at      timestamptz not null default now()
);

-- ---------- Keep updated_at fresh ----------

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['periods', 'day_logs', 'app_settings', 'jarvis_history', 'glow_profile', 'push_tokens', 'spotify_account', 'health_daily'] loop
    execute format('drop trigger if exists touch_%1$s on public.%1$s', t);
    execute format('create trigger touch_%1$s before update on public.%1$s for each row execute function public.touch_updated_at()', t);
  end loop;
end $$;

-- ---------- Lock it down ----------

alter table public.periods          enable row level security;
alter table public.day_logs         enable row level security;
alter table public.app_settings     enable row level security;
alter table public.jarvis_messages  enable row level security;
alter table public.jarvis_history   enable row level security;
alter table public.glow_profile     enable row level security;
alter table public.glow_looks       enable row level security;
alter table public.location_shares       enable row level security;
alter table public.location_points       enable row level security;
alter table public.push_tokens           enable row level security;
alter table public.location_requests     enable row level security;
alter table public.admin_login_failures  enable row level security;
alter table public.spotify_account       enable row level security;
alter table public.song_dedications      enable row level security;
alter table public.health_daily          enable row level security;
alter table public.busy_status           enable row level security;
-- (Intentionally no policies: anon/authenticated roles get nothing.)
