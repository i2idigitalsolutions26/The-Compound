-- ============================================================
-- THE COMPOUND — Supabase schema (Phase 1 foundation)
-- Clayton County, Georgia · Est. 2026 · Built From The Ground Up
--
-- Run this whole file once in Supabase Dashboard → SQL Editor.
-- Idempotent where practical (safe to re-run).
--
-- Security model:
--   * Row Level Security is ON for every table.
--   * Private rows: owner only.
--   * Group content: group members only; writes by author/admin.
--   * point_ledger / leaderboard: readable by group members,
--     NEVER writable from the client (server functions only).
--   * The anon key is frontend-safe; these policies are the lock.
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1. IDENTITY & MEMBERSHIP
-- ------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Founder',
  avatar_url text,
  bio text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'The Compound',
  slug text unique not null default 'the-compound',
  description text,
  public_registration boolean not null default false,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member'
    check (role in ('founding_admin','admin','member')),
  joined_at timestamptz not null default now(),
  unique (group_id, user_id)
);
create index if not exists idx_group_members_user on public.group_members(user_id);
create index if not exists idx_group_members_group on public.group_members(group_id);

create table if not exists public.invitations (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  code text unique not null,
  role text not null default 'member'
    check (role in ('admin','member')),
  created_by uuid not null references public.profiles(id),
  redeemed_by uuid references public.profiles(id),
  redeemed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '14 days'),
  created_at timestamptz not null default now()
);
create index if not exists idx_invitations_group on public.invitations(group_id);

create table if not exists public.user_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  timezone text not null default 'America/New_York',
  theme text not null default 'atlanta-after-dark',
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  comments boolean not null default true,
  announcements boolean not null default true,
  invitations boolean not null default true,
  events boolean not null default true,
  goal_reminders boolean not null default true,
  prediction_deadlines boolean not null default true,
  studio_uploads boolean not null default true,
  achievements boolean not null default true,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 2. DASHBOARD & ACTIVITY
-- ------------------------------------------------------------
create table if not exists public.activity_feed (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  actor_id uuid not null references public.profiles(id),
  activity_type text not null,
  source_table text,
  source_id uuid,
  headline text not null,
  body text,
  created_at timestamptz not null default now()
);
create index if not exists idx_activity_group_time on public.activity_feed(group_id, created_at desc);

create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  target_table text not null,
  target_id uuid not null,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_comments_target on public.comments(target_table, target_id);

create table if not exists public.reactions (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  target_table text not null,
  target_id uuid not null,
  reaction text not null,
  created_at timestamptz not null default now(),
  unique (user_id, target_table, target_id, reaction)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  group_id uuid references public.groups(id) on delete cascade,
  notification_type text not null,
  title text not null,
  body text,
  source_table text,
  source_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_notifications_user on public.notifications(user_id, created_at desc);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  title text not null,
  body text not null,
  pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 3. THE MARKET (paper trading only — no real money)
-- ------------------------------------------------------------
create table if not exists public.portfolios (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique not null references public.profiles(id) on delete cascade,
  cash_balance numeric(14,2) not null default 2000.00 check (cash_balance >= 0),
  starting_capital numeric(14,2) not null default 2000.00,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.portfolio_holdings (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null references public.portfolios(id) on delete cascade,
  symbol text not null,
  shares numeric(16,6) not null check (shares > 0),
  average_cost numeric(14,4) not null check (average_cost >= 0),
  updated_at timestamptz not null default now(),
  unique (portfolio_id, symbol)
);

create table if not exists public.market_transactions (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null references public.portfolios(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  symbol text not null,
  side text not null check (side in ('buy','sell')),
  shares numeric(16,6) not null check (shares > 0),
  price numeric(14,4) not null check (price > 0),
  total numeric(14,2) not null,
  price_as_of timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_transactions_portfolio on public.market_transactions(portfolio_id, created_at desc);

create table if not exists public.watchlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null default 'Watchlist',
  created_at timestamptz not null default now()
);

create table if not exists public.watchlist_items (
  id uuid primary key default gen_random_uuid(),
  watchlist_id uuid not null references public.watchlists(id) on delete cascade,
  symbol text not null,
  added_at timestamptz not null default now(),
  unique (watchlist_id, symbol)
);

create table if not exists public.investment_research (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  symbol text not null,
  title text not null,
  thesis text not null,
  shared boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.market_data_cache (
  symbol text primary key,
  company_name text,
  price numeric(14,4),
  change_amount numeric(14,4),
  change_percent numeric(10,4),
  provider text,
  is_delayed boolean not null default true,
  as_of timestamptz,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 4. GAME DAY
-- ------------------------------------------------------------
create table if not exists public.sports (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,
  has_margin boolean not null default true,
  active boolean not null default true
);

create table if not exists public.leagues (
  id uuid primary key default gen_random_uuid(),
  sport_id uuid not null references public.sports(id) on delete cascade,
  name text not null,
  provider_key text,
  active boolean not null default true,
  unique (sport_id, name)
);

create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  league_id uuid not null references public.leagues(id) on delete cascade,
  name text not null,
  abbreviation text,
  provider_key text,
  unique (league_id, name)
);

create table if not exists public.sporting_events (
  id uuid primary key default gen_random_uuid(),
  league_id uuid not null references public.leagues(id) on delete cascade,
  home_team_id uuid references public.teams(id),
  away_team_id uuid references public.teams(id),
  home_label text not null,
  away_label text not null,
  starts_at timestamptz not null,
  status text not null default 'scheduled'
    check (status in ('scheduled','live','final','postponed','cancelled')),
  home_score integer,
  away_score integer,
  provider_key text unique,
  updated_at timestamptz not null default now()
);
create index if not exists idx_events_starts on public.sporting_events(starts_at);

create table if not exists public.predictions (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  event_id uuid not null references public.sporting_events(id) on delete cascade,
  picked_side text not null check (picked_side in ('home','away')),
  predicted_home_score integer check (predicted_home_score >= 0),
  predicted_away_score integer check (predicted_away_score >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, event_id)
);

create table if not exists public.prediction_results (
  id uuid primary key default gen_random_uuid(),
  prediction_id uuid unique not null references public.predictions(id) on delete cascade,
  correct_winner boolean not null,
  margin_within_five boolean not null default false,
  exact_score boolean not null default false,
  points_awarded integer not null default 0,
  scored_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 5. THE GRIND & FAITH
-- ------------------------------------------------------------
create table if not exists public.goals (
  id uuid primary key default gen_random_uuid(),
  group_id uuid references public.groups(id) on delete cascade,
  owner_id uuid not null references public.profiles(id),
  title text not null,
  description text,
  category text not null default 'personal'
    check (category in ('fitness','career','business','financial','faith','personal','music','family','other')),
  frequency text not null default 'daily'
    check (frequency in ('daily','weekly','monthly','long_term','custom')),
  start_date date not null default current_date,
  target_date date,
  status text not null default 'active'
    check (status in ('active','completed','archived')),
  progress_percent integer not null default 0 check (progress_percent between 0 and 100),
  notes text,
  accountability_partner_id uuid references public.profiles(id),
  is_group_challenge boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_goals_owner on public.goals(owner_id, status);

create table if not exists public.goal_completions (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references public.goals(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  completed_on date not null default current_date,
  note text,
  created_at timestamptz not null default now(),
  unique (goal_id, user_id, completed_on)
);

create table if not exists public.goal_streaks (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  current_streak integer not null default 0,
  longest_streak integer not null default 0,
  last_completed_on date,
  updated_at timestamptz not null default now()
);

create table if not exists public.scripture_entries (
  id uuid primary key default gen_random_uuid(),
  entry_date date unique not null,
  reference text not null,
  text text not null,
  translation text not null,
  reflection text,
  source text,
  created_at timestamptz not null default now()
);

create table if not exists public.scripture_completions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  entry_id uuid references public.scripture_entries(id),
  completed_on date not null default current_date,
  created_at timestamptz not null default now(),
  unique (user_id, completed_on)  -- one Scripture award per day
);

create table if not exists public.faith_journals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  group_id uuid references public.groups(id) on delete cascade,
  entry_type text not null default 'journal'
    check (entry_type in ('journal','reflection','favorite_verse','milestone')),
  title text,
  body text not null,
  verse_reference text,
  shared boolean not null default false,  -- private unless explicitly shared
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.prayer_intentions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  group_id uuid references public.groups(id) on delete cascade,
  title text not null,
  body text,
  shared boolean not null default false,  -- private unless explicitly shared
  answered boolean not null default false,
  answered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 6. RELEASE RADAR & THE STUDIO
-- ------------------------------------------------------------
create table if not exists public.music_releases (
  id uuid primary key default gen_random_uuid(),
  artist text not null,
  title text not null,
  release_type text not null default 'single'
    check (release_type in ('single','album','ep','mixtape','other')),
  release_date date,
  artwork_url text,
  category text,
  source text,
  provider_key text unique,
  created_at timestamptz not null default now()
);

create table if not exists public.release_votes (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  release_id uuid not null references public.music_releases(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, release_id)
);

create table if not exists public.release_predictions (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  release_id uuid not null references public.music_releases(id) on delete cascade,
  period_label text not null,
  created_at timestamptz not null default now(),
  unique (user_id, period_label)
);

create table if not exists public.studio_projects (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  owner_id uuid not null references public.profiles(id),
  title text not null,
  description text,
  genre text,
  tags text[] not null default '{}',
  status text not null default 'in_progress'
    check (status in ('idea','in_progress','mixing','mastering','done','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.studio_members (
  project_id uuid not null references public.studio_projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'collaborator'
    check (role in ('owner','collaborator','viewer')),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create table if not exists public.studio_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.studio_projects(id) on delete cascade,
  uploaded_by uuid not null references public.profiles(id),
  storage_path text not null,  -- Supabase Storage bucket: studio-audio
  file_name text not null,
  mime_type text,
  size_bytes bigint,
  duration_seconds numeric,
  version_label text,
  is_original boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.studio_comments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.studio_projects(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  body text not null check (char_length(body) between 1 and 4000),
  timestamp_seconds numeric,
  created_at timestamptz not null default now()
);

create table if not exists public.studio_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.studio_projects(id) on delete cascade,
  file_id uuid not null references public.studio_files(id) on delete cascade,
  version_number integer not null,
  notes text,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (project_id, version_number)
);

-- ------------------------------------------------------------
-- 7. BUSINESS
-- ------------------------------------------------------------
create table if not exists public.business_projects (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  owner_id uuid not null references public.profiles(id),
  name text not null,
  description text,
  status text not null default 'idea'
    check (status in ('idea','building','launched','growing','paused','archived')),
  target_date date,
  progress_percent integer not null default 0 check (progress_percent between 0 and 100),
  notes text,
  resources text,
  shared boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_members (
  business_id uuid not null references public.business_projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'collaborator'
    check (role in ('owner','collaborator','viewer')),
  added_at timestamptz not null default now(),
  primary key (business_id, user_id)
);

create table if not exists public.business_milestones (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.business_projects(id) on delete cascade,
  title text not null,
  description text,
  target_date date,
  completed_at timestamptz,
  completed_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 8. THE LEAGUE — points, achievements, rankings
-- ------------------------------------------------------------
create table if not exists public.scoring_rules (
  activity_type text primary key,
  points integer not null,
  description text not null,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.scoring_rules (activity_type, points, description) values
  ('daily_goal',            10, 'Daily goal completed'),
  ('weekly_goal',           25, 'Weekly goal completed'),
  ('seven_day_streak',      50, 'Seven-day goal completion streak bonus'),
  ('daily_scripture',       10, 'Daily Scripture completed (once per day)'),
  ('correct_winner',        10, 'Correct sports winner'),
  ('winner_margin_within_5',20, 'Correct winner and margin within 5 points (20 total, not additive)'),
  ('exact_score',           50, 'Exact final score (50 total, not additive)'),
  ('release_vote',           5, 'Release Radar vote'),
  ('correct_popular_release',15,'Correct prediction of designated popular release'),
  ('music_upload',          15, 'Original music upload to The Studio'),
  ('collaboration',         10, 'Meaningful collaboration contribution'),
  ('business_milestone',    25, 'Verified business milestone completed'),
  ('weekly_stock_review',   10, 'Weekly stock portfolio review'),
  ('research_thesis',       10, 'Investment research thesis posted')
on conflict (activity_type) do update
  set points = excluded.points, description = excluded.description, updated_at = now();

create table if not exists public.point_ledger (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  activity_type text not null references public.scoring_rules(activity_type),
  source_table text,
  source_id uuid,
  points integer not null,
  note text,
  awarded_by uuid references public.profiles(id),  -- null = system; set for admin adjustments
  created_at timestamptz not null default now()
);
-- Duplicate-proof: one award per member/activity/source record.
create unique index if not exists idx_point_ledger_unique_source
  on public.point_ledger(user_id, activity_type, source_id)
  where source_id is not null;
create index if not exists idx_point_ledger_group_time
  on public.point_ledger(group_id, created_at desc);

create table if not exists public.achievements (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  description text not null,
  category text,
  icon text,
  threshold integer
);

create table if not exists public.member_achievements (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  achievement_id uuid not null references public.achievements(id) on delete cascade,
  unlocked_at timestamptz not null default now(),
  unique (group_id, user_id, achievement_id)
);

create table if not exists public.leaderboard_snapshots (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  period_label text not null,  -- e.g. 2026-W51, 2026-12, all-time
  total_points integer not null default 0,
  rank integer,
  captured_at timestamptz not null default now(),
  unique (group_id, user_id, period_label)
);

-- ------------------------------------------------------------
-- 9. LIVE
-- ------------------------------------------------------------
create table if not exists public.live_events (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  host_id uuid not null references public.profiles(id),
  title text not null,
  description text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  event_url text,
  embed_url text,
  status text not null default 'scheduled'
    check (status in ('scheduled','live','ended','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.live_event_attendees (
  event_id uuid not null references public.live_events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  rsvp text not null default 'going' check (rsvp in ('going','maybe','declined')),
  created_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

-- ------------------------------------------------------------
-- 10. HELPER FUNCTIONS (security definer; used by RLS)
-- ------------------------------------------------------------
create or replace function public.is_group_member(p_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.group_members
    where group_id = p_group and user_id = auth.uid()
  );
$$;

create or replace function public.is_group_admin(p_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.group_members
    where group_id = p_group and user_id = auth.uid()
      and role in ('founding_admin','admin')
  );
$$;

create or replace function public.shares_group_with(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.group_members a
    join public.group_members b on a.group_id = b.group_id
    where a.user_id = auth.uid() and b.user_id = p_user
  );
$$;

-- ------------------------------------------------------------
-- 11. NEW-USER BOOTSTRAP: profile + $2,000 paper portfolio
-- ------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'display_name',''), 'Founder'))
  on conflict (id) do nothing;

  insert into public.portfolios (user_id, cash_balance, starting_capital)
  values (new.id, 2000.00, 2000.00)
  on conflict (user_id) do nothing;

  insert into public.user_preferences (user_id) values (new.id)
  on conflict (user_id) do nothing;

  insert into public.notification_preferences (user_id) values (new.id)
  on conflict (user_id) do nothing;

  insert into public.goal_streaks (user_id) values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ------------------------------------------------------------
-- 12. FOUNDING CLAIM + INVITE REDEMPTION (atomic, server-side)
-- ------------------------------------------------------------
-- First member in becomes founding admin. Fails if already claimed.
create or replace function public.claim_founding_admin()
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;

  select id into v_group from public.groups where slug = 'the-compound';
  if v_group is null then
    insert into public.groups (name, slug, description, created_by)
    values ('The Compound', 'the-compound',
            'Roots. Ambition. Culture. Clayton County, Georgia — Est. 2026.',
            auth.uid())
    returning id into v_group;
  end if;

  if exists (select 1 from public.group_members
             where group_id = v_group and role = 'founding_admin') then
    raise exception 'Founding admin already claimed — use an invite code';
  end if;

  insert into public.group_members (group_id, user_id, role)
  values (v_group, auth.uid(), 'founding_admin')
  on conflict (group_id, user_id)
  do update set role = 'founding_admin';

  return v_group;
end;
$$;

-- Admins generate one-time invite codes (14-day expiry).
create or replace function public.create_invite_code(p_group uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_code text;
begin
  if not public.is_group_admin(p_group) then
    raise exception 'Only admins can create invite codes';
  end if;
  v_code := upper(substr(md5(gen_random_uuid()::text), 1, 4) || '-' ||
                  substr(md5(gen_random_uuid()::text), 1, 4));
  insert into public.invitations (group_id, code, created_by)
  values (p_group, v_code, auth.uid());
  return v_code;
end;
$$;

-- Redeem a one-time code atomically; row lock prevents double-use.
create or replace function public.redeem_invite_code(p_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_invite public.invitations%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;

  select * into v_invite
  from public.invitations
  where code = upper(trim(p_code))
  for update;

  if not found then
    raise exception 'Invite code not recognized';
  end if;
  if v_invite.redeemed_by is not null then
    raise exception 'Invite code already used';
  end if;
  if v_invite.expires_at < now() then
    raise exception 'Invite code expired — ask for a fresh one';
  end if;

  insert into public.group_members (group_id, user_id, role)
  values (v_invite.group_id, auth.uid(), v_invite.role)
  on conflict (group_id, user_id) do nothing;

  update public.invitations
  set redeemed_by = auth.uid(), redeemed_at = now()
  where id = v_invite.id;

  return v_invite.group_id;
end;
$$;

revoke all on function public.claim_founding_admin() from public;
revoke all on function public.create_invite_code(uuid) from public;
revoke all on function public.redeem_invite_code(text) from public;
grant execute on function public.claim_founding_admin() to authenticated;
grant execute on function public.create_invite_code(uuid) to authenticated;
grant execute on function public.redeem_invite_code(text) to authenticated;

-- ------------------------------------------------------------
-- 13. ROW LEVEL SECURITY
-- Pattern: owner-only for private rows; group members for
-- shared content; ledger/leaderboard read-only to members
-- (writes happen only through server-side functions later).
-- ------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','groups','group_members','invitations','user_preferences',
    'notification_preferences','activity_feed','comments','reactions',
    'notifications','announcements','portfolios','portfolio_holdings',
    'market_transactions','watchlists','watchlist_items','investment_research',
    'market_data_cache','sports','leagues','teams','sporting_events',
    'predictions','prediction_results','goals','goal_completions',
    'goal_streaks','scripture_entries','scripture_completions',
    'faith_journals','prayer_intentions','music_releases','release_votes',
    'release_predictions','studio_projects','studio_members','studio_files',
    'studio_comments','studio_versions','business_projects','business_members',
    'business_milestones','scoring_rules','point_ledger','achievements',
    'member_achievements','leaderboard_snapshots','live_events',
    'live_event_attendees'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- profiles: self full access; fellow group members can view
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select
  using (id = auth.uid() or public.shares_group_with(id));
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());

-- groups: members can view; admins can update
drop policy if exists groups_select on public.groups;
create policy groups_select on public.groups for select
  using (public.is_group_member(id));
drop policy if exists groups_update on public.groups;
create policy groups_update on public.groups for update
  using (public.is_group_admin(id)) with check (public.is_group_admin(id));

-- group_members: members see the roster; admins manage roles
drop policy if exists group_members_select on public.group_members;
create policy group_members_select on public.group_members for select
  using (user_id = auth.uid() or public.is_group_member(group_id));
drop policy if exists group_members_admin_write on public.group_members;
create policy group_members_admin_write on public.group_members for all
  using (public.is_group_admin(group_id))
  with check (public.is_group_admin(group_id));

-- invitations: admins only (redemption goes through the function)
drop policy if exists invitations_admin on public.invitations;
create policy invitations_admin on public.invitations for all
  using (public.is_group_admin(group_id))
  with check (public.is_group_admin(group_id));

-- preferences: owner only
drop policy if exists user_prefs_own on public.user_preferences;
create policy user_prefs_own on public.user_preferences for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists notif_prefs_own on public.notification_preferences;
create policy notif_prefs_own on public.notification_preferences for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- activity feed: members read; members post as themselves
drop policy if exists activity_select on public.activity_feed;
create policy activity_select on public.activity_feed for select
  using (public.is_group_member(group_id));
drop policy if exists activity_insert on public.activity_feed;
create policy activity_insert on public.activity_feed for insert
  with check (actor_id = auth.uid() and public.is_group_member(group_id));

-- comments & reactions: members read; author writes own
drop policy if exists comments_select on public.comments;
create policy comments_select on public.comments for select
  using (public.is_group_member(group_id));
drop policy if exists comments_write on public.comments;
create policy comments_write on public.comments for all
  using (author_id = auth.uid())
  with check (author_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists reactions_select on public.reactions;
create policy reactions_select on public.reactions for select
  using (public.is_group_member(group_id));
drop policy if exists reactions_write on public.reactions;
create policy reactions_write on public.reactions for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_group_member(group_id));

-- notifications: owner reads/marks read; creation is server-side
drop policy if exists notifications_own on public.notifications;
create policy notifications_own on public.notifications for select
  using (user_id = auth.uid());
drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- announcements: members read; admins write
drop policy if exists announcements_select on public.announcements;
create policy announcements_select on public.announcements for select
  using (public.is_group_member(group_id));
drop policy if exists announcements_admin_write on public.announcements;
create policy announcements_admin_write on public.announcements for all
  using (public.is_group_admin(group_id))
  with check (public.is_group_admin(group_id) and author_id = auth.uid());

-- portfolios & holdings & transactions: owner reads own only.
-- No client writes — trades execute through server functions (Phase 3),
-- so balances can never be edited from the browser.
drop policy if exists portfolios_own_select on public.portfolios;
create policy portfolios_own_select on public.portfolios for select
  using (user_id = auth.uid());
drop policy if exists holdings_own_select on public.portfolio_holdings;
create policy holdings_own_select on public.portfolio_holdings for select
  using (exists (select 1 from public.portfolios p
                 where p.id = portfolio_id and p.user_id = auth.uid()));
drop policy if exists transactions_own_select on public.market_transactions;
create policy transactions_own_select on public.market_transactions for select
  using (user_id = auth.uid());

-- watchlists: owner only
drop policy if exists watchlists_own on public.watchlists;
create policy watchlists_own on public.watchlists for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists watchlist_items_own on public.watchlist_items;
create policy watchlist_items_own on public.watchlist_items for all
  using (exists (select 1 from public.watchlists w
                 where w.id = watchlist_id and w.user_id = auth.uid()))
  with check (exists (select 1 from public.watchlists w
                 where w.id = watchlist_id and w.user_id = auth.uid()));

-- research: shared with group, or author-only when unshared
drop policy if exists research_select on public.investment_research;
create policy research_select on public.investment_research for select
  using (author_id = auth.uid()
         or (shared and public.is_group_member(group_id)));
drop policy if exists research_write on public.investment_research;
create policy research_write on public.investment_research for all
  using (author_id = auth.uid())
  with check (author_id = auth.uid() and public.is_group_member(group_id));

-- reference data (market cache, sports, leagues, teams, events,
-- scripture, releases, scoring rules, achievements):
-- readable by any signed-in member; writes are server/admin only.
do $$
declare t text;
begin
  foreach t in array array[
    'market_data_cache','sports','leagues','teams','sporting_events',
    'scripture_entries','music_releases','scoring_rules','achievements'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_read', t);
  end loop;
end $$;

-- predictions: group can see picks; author writes own, and only
-- before the event starts (lock enforced here, not just in UI)
drop policy if exists predictions_select on public.predictions;
create policy predictions_select on public.predictions for select
  using (public.is_group_member(group_id));
drop policy if exists predictions_insert on public.predictions;
create policy predictions_insert on public.predictions for insert
  with check (user_id = auth.uid() and public.is_group_member(group_id)
    and exists (select 1 from public.sporting_events e
                where e.id = event_id and e.starts_at > now()));
drop policy if exists predictions_update on public.predictions;
create policy predictions_update on public.predictions for update
  using (user_id = auth.uid()
    and exists (select 1 from public.sporting_events e
                where e.id = event_id and e.starts_at > now()))
  with check (user_id = auth.uid());
-- prediction_results: members read via their group; scoring is server-side
drop policy if exists prediction_results_select on public.prediction_results;
create policy prediction_results_select on public.prediction_results for select
  using (exists (select 1 from public.predictions p
                 where p.id = prediction_id
                   and public.is_group_member(p.group_id)));

-- goals: owner full access; group challenges visible to members
drop policy if exists goals_select on public.goals;
create policy goals_select on public.goals for select
  using (owner_id = auth.uid()
         or (is_group_challenge and group_id is not null
             and public.is_group_member(group_id)));
drop policy if exists goals_write on public.goals;
create policy goals_write on public.goals for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists goal_completions_own on public.goal_completions;
create policy goal_completions_own on public.goal_completions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists goal_streaks_own on public.goal_streaks;
create policy goal_streaks_own on public.goal_streaks for select
  using (user_id = auth.uid() or public.shares_group_with(user_id));

-- faith: private by default; shared only when the member chooses
drop policy if exists scripture_completions_own on public.scripture_completions;
create policy scripture_completions_own on public.scripture_completions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists faith_journals_select on public.faith_journals;
create policy faith_journals_select on public.faith_journals for select
  using (user_id = auth.uid()
         or (shared and group_id is not null and public.is_group_member(group_id)));
drop policy if exists faith_journals_write on public.faith_journals;
create policy faith_journals_write on public.faith_journals for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists prayer_select on public.prayer_intentions;
create policy prayer_select on public.prayer_intentions for select
  using (user_id = auth.uid()
         or (shared and group_id is not null and public.is_group_member(group_id)));
drop policy if exists prayer_write on public.prayer_intentions;
create policy prayer_write on public.prayer_intentions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- release radar: members read votes/predictions; write own
drop policy if exists release_votes_select on public.release_votes;
create policy release_votes_select on public.release_votes for select
  using (public.is_group_member(group_id));
drop policy if exists release_votes_write on public.release_votes;
create policy release_votes_write on public.release_votes for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists release_predictions_select on public.release_predictions;
create policy release_predictions_select on public.release_predictions for select
  using (public.is_group_member(group_id));
drop policy if exists release_predictions_write on public.release_predictions;
create policy release_predictions_write on public.release_predictions for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.is_group_member(group_id));

-- studio: project members only (files follow project membership)
create or replace function public.is_studio_member(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.studio_members
                 where project_id = p_project and user_id = auth.uid())
      or exists (select 1 from public.studio_projects
                 where id = p_project and owner_id = auth.uid());
$$;

drop policy if exists studio_projects_select on public.studio_projects;
create policy studio_projects_select on public.studio_projects for select
  using (public.is_studio_member(id));
drop policy if exists studio_projects_insert on public.studio_projects;
create policy studio_projects_insert on public.studio_projects for insert
  with check (owner_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists studio_projects_update on public.studio_projects;
create policy studio_projects_update on public.studio_projects for update
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists studio_members_select on public.studio_members;
create policy studio_members_select on public.studio_members for select
  using (public.is_studio_member(project_id));
drop policy if exists studio_members_write on public.studio_members;
create policy studio_members_write on public.studio_members for all
  using (exists (select 1 from public.studio_projects p
                 where p.id = project_id and p.owner_id = auth.uid()))
  with check (exists (select 1 from public.studio_projects p
                 where p.id = project_id and p.owner_id = auth.uid()));
drop policy if exists studio_files_select on public.studio_files;
create policy studio_files_select on public.studio_files for select
  using (public.is_studio_member(project_id));
drop policy if exists studio_files_insert on public.studio_files;
create policy studio_files_insert on public.studio_files for insert
  with check (uploaded_by = auth.uid() and public.is_studio_member(project_id));
drop policy if exists studio_comments_select on public.studio_comments;
create policy studio_comments_select on public.studio_comments for select
  using (public.is_studio_member(project_id));
drop policy if exists studio_comments_write on public.studio_comments;
create policy studio_comments_write on public.studio_comments for all
  using (author_id = auth.uid())
  with check (author_id = auth.uid() and public.is_studio_member(project_id));
drop policy if exists studio_versions_select on public.studio_versions;
create policy studio_versions_select on public.studio_versions for select
  using (public.is_studio_member(project_id));
drop policy if exists studio_versions_insert on public.studio_versions;
create policy studio_versions_insert on public.studio_versions for insert
  with check (created_by = auth.uid() and public.is_studio_member(project_id));

-- business: shared ventures visible to group; members write
drop policy if exists business_select on public.business_projects;
create policy business_select on public.business_projects for select
  using (owner_id = auth.uid()
         or (shared and public.is_group_member(group_id)));
drop policy if exists business_write on public.business_projects;
create policy business_write on public.business_projects for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists business_members_select on public.business_members;
create policy business_members_select on public.business_members for select
  using (exists (select 1 from public.business_projects b
                 where b.id = business_id
                   and (b.owner_id = auth.uid()
                        or (b.shared and public.is_group_member(b.group_id)))));
drop policy if exists business_members_write on public.business_members;
create policy business_members_write on public.business_members for all
  using (exists (select 1 from public.business_projects b
                 where b.id = business_id and b.owner_id = auth.uid()))
  with check (exists (select 1 from public.business_projects b
                 where b.id = business_id and b.owner_id = auth.uid()));
drop policy if exists milestones_select on public.business_milestones;
create policy milestones_select on public.business_milestones for select
  using (exists (select 1 from public.business_projects b
                 where b.id = business_id
                   and (b.owner_id = auth.uid()
                        or (b.shared and public.is_group_member(b.group_id)))));
drop policy if exists milestones_write on public.business_milestones;
create policy milestones_write on public.business_milestones for all
  using (exists (select 1 from public.business_projects b
                 where b.id = business_id and b.owner_id = auth.uid()))
  with check (exists (select 1 from public.business_projects b
                 where b.id = business_id and b.owner_id = auth.uid()));

-- league: members read the ledger/board; NO client writes.
-- Points are awarded only by server-side functions (Phase 2+),
-- corrections are new adjustment rows, never silent edits.
drop policy if exists point_ledger_select on public.point_ledger;
create policy point_ledger_select on public.point_ledger for select
  using (public.is_group_member(group_id));
drop policy if exists member_achievements_select on public.member_achievements;
create policy member_achievements_select on public.member_achievements for select
  using (public.is_group_member(group_id));
drop policy if exists leaderboard_select on public.leaderboard_snapshots;
create policy leaderboard_select on public.leaderboard_snapshots for select
  using (public.is_group_member(group_id));

-- live: members read; host manages own events; RSVP own row
drop policy if exists live_events_select on public.live_events;
create policy live_events_select on public.live_events for select
  using (public.is_group_member(group_id));
drop policy if exists live_events_write on public.live_events;
create policy live_events_write on public.live_events for all
  using (host_id = auth.uid())
  with check (host_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists live_attendees_select on public.live_event_attendees;
create policy live_attendees_select on public.live_event_attendees for select
  using (exists (select 1 from public.live_events e
                 where e.id = event_id and public.is_group_member(e.group_id)));
drop policy if exists live_attendees_write on public.live_event_attendees;
create policy live_attendees_write on public.live_event_attendees for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ------------------------------------------------------------
-- 14. STORAGE (Phase 4 uses it; create the bucket now)
-- Private bucket; access policies added with The Studio.
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('studio-audio', 'studio-audio', false)
on conflict (id) do nothing;

-- ============================================================
-- End of Phase 1 schema.
-- Next: paste project URL + anon key into assets/js/config.js,
-- deploy to Cloudflare Pages, claim founding admin, then run
--   select public.create_invite_code('<group-id>');
-- twice (or use The Office UI when it lands) for the other
-- two founders. Codes are one-time and expire in 14 days.
-- ============================================================

-- ------------------------------------------------------------
-- 14. TABLE GRANTS (added 2026-12-16 after live test)
-- RLS policies only filter rows; the authenticated role also
-- needs base table privileges or every query is denied.
-- anon gets nothing: The Compound is private/invite-only.
-- ------------------------------------------------------------
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public
  grant usage, select on sequences to authenticated;
