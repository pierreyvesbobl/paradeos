-- =============================================================================
-- Suivi automatique du temps : app Mac « Parade Temps » (desktop/).
--
-- L'app pousse des segments (app au premier plan, titre de fenêtre, URL de
-- l'onglet actif). Comme claude_code_activity, c'est un signal : il devient
-- un créneau réalisé (time_entries.source = 'desktop') seulement quand
-- l'humain valide. Données personnelles : lecture limitée au propriétaire,
-- admins compris ; le détail est effacé après validation (purged_at).
--
-- Idempotent : rejouable sans effet de bord (cf. scripts/apply-supabase-sql.ts).
-- =============================================================================

alter type public.time_entry_source add value if not exists 'desktop';

do $$
begin
  if not exists (select 1 from pg_type where typname = 'desktop_activity_kind') then
    create type public.desktop_activity_kind as enum ('active', 'away');
  end if;
  if not exists (select 1 from pg_type where typname = 'desktop_away_verdict') then
    create type public.desktop_away_verdict as enum ('break', 'worked');
  end if;
  if not exists (select 1 from pg_type where typname = 'desktop_match_status') then
    create type public.desktop_match_status as enum ('suggested', 'unmatched', 'manual', 'ignored');
  end if;
  if not exists (select 1 from pg_type where typname = 'activity_rule_scope') then
    create type public.activity_rule_scope as enum ('app', 'title_contains', 'title_starts', 'url_host', 'url_prefix');
  end if;
  if not exists (select 1 from pg_type where typname = 'desktop_privacy_level') then
    create type public.desktop_privacy_level as enum ('full', 'anonymous', 'excluded');
  end if;
end $$;

create table if not exists public.desktop_devices (
  id            uuid primary key,
  user_id       uuid not null references public.users(id) on delete cascade,
  name          text,
  app_version   text,
  last_seen_at  timestamptz not null default now(),
  created_at    timestamptz not null default now()
);
create index if not exists desktop_devices_user_idx on public.desktop_devices (user_id);

create table if not exists public.activity_rules (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid references public.users(id) on delete cascade,
  scope          public.activity_rule_scope not null,
  pattern        text not null,
  app_bundle_id  text,
  project_id     uuid references public.projects(id) on delete cascade,
  task_id        uuid references public.tasks(id) on delete set null,
  ignore         boolean not null default false,
  priority       integer not null default 0,
  active         boolean not null default true,
  created_by     uuid references public.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint activity_rules_target check (ignore or project_id is not null)
);
create index if not exists activity_rules_user_idx on public.activity_rules (user_id);

create table if not exists public.desktop_activity (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.users(id) on delete cascade,
  device_id      uuid references public.desktop_devices(id) on delete set null,
  source_ref     text not null,
  started_at     timestamptz not null,
  ended_at       timestamptz not null,
  kind           public.desktop_activity_kind not null default 'active',
  away_verdict   public.desktop_away_verdict,
  app_bundle_id  text,
  app_name       text,
  window_title   text,
  url_host       text,
  url_path       text,
  project_id     uuid references public.projects(id) on delete set null,
  task_id        uuid references public.tasks(id) on delete set null,
  match_status   public.desktop_match_status not null default 'unmatched',
  match_score    numeric(4, 2),
  match_reasons  jsonb,
  rule_id        uuid references public.activity_rules(id) on delete set null,
  time_entry_id  uuid references public.time_entries(id) on delete set null,
  purged_at      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint desktop_activity_range check (ended_at > started_at)
);
create unique index if not exists desktop_activity_source_ref_unique
  on public.desktop_activity (user_id, source_ref);
create index if not exists desktop_activity_user_start_idx
  on public.desktop_activity (user_id, started_at);
create index if not exists desktop_activity_time_entry_idx
  on public.desktop_activity (time_entry_id);

create table if not exists public.activity_app_privacy (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.users(id) on delete cascade,
  app_bundle_id  text not null,
  app_name       text,
  level          public.desktop_privacy_level not null,
  updated_at     timestamptz not null default now()
);
create unique index if not exists activity_app_privacy_user_app_unique
  on public.activity_app_privacy (user_id, app_bundle_id);

comment on table public.desktop_activity is
  'Segments d''activité poussés par l''app Mac Parade Temps. Signal d''imputation, jamais un créneau réalisé ; lecture limitée au propriétaire.';
comment on table public.activity_rules is
  'Règles de classement des segments desktop vers un projet (user_id null = règle d''équipe).';

-- RLS : lecture par le propriétaire seul (règles d'équipe lisibles par tous).
alter table public.desktop_devices enable row level security;
alter table public.activity_rules enable row level security;
alter table public.desktop_activity enable row level security;
alter table public.activity_app_privacy enable row level security;

drop policy if exists "desktop_devices select own" on public.desktop_devices;
create policy "desktop_devices select own" on public.desktop_devices
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "activity_rules select own or team" on public.activity_rules;
create policy "activity_rules select own or team" on public.activity_rules
  for select to authenticated using (user_id is null or user_id = auth.uid());
drop policy if exists "desktop_activity select own" on public.desktop_activity;
create policy "desktop_activity select own" on public.desktop_activity
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "activity_app_privacy select own" on public.activity_app_privacy;
create policy "activity_app_privacy select own" on public.activity_app_privacy
  for select to authenticated using (user_id = auth.uid());

-- Équivalent ciblé de grant_paradeos_app() (la fonction globale expire sur oauth_tokens).
drop policy if exists paradeos_app_all on public.desktop_devices;
create policy paradeos_app_all on public.desktop_devices
  for all to paradeos_app using (true) with check (true);
drop policy if exists paradeos_app_all on public.activity_rules;
create policy paradeos_app_all on public.activity_rules
  for all to paradeos_app using (true) with check (true);
drop policy if exists paradeos_app_all on public.desktop_activity;
create policy paradeos_app_all on public.desktop_activity
  for all to paradeos_app using (true) with check (true);
drop policy if exists paradeos_app_all on public.activity_app_privacy;
create policy paradeos_app_all on public.activity_app_privacy
  for all to paradeos_app using (true) with check (true);

comment on column public.time_entries.source is
  'Provenance du créneau : manual, calendar, claude_code (bloc Claude Code imputé) ou desktop (activité de l''app Mac validée, cf. desktop_activity.time_entry_id).';
