-- ============================================================
-- THE COMPOUND — Phase 4b (The Season)
-- Run AFTER schema.sql + phase2.sql + phase3.sql + phase3b.sql
-- + phase3c.sql + phase4.sql. Safe to re-run (idempotent).
--
-- The Season: Northwestern Girls Basketball scores, record, and
-- schedule, shared by the founding admin with members HE
-- selects. Private by design:
--  * Only the founding_admin can grant/revoke viewing access
--    (season_viewers) and add/edit/delete games.
--  * Granted members read only. Everyone else gets nothing —
--    the nav item is hidden client-side and RLS blocks reads
--    server-side regardless.
--  * No points, no feed entries, no Realtime for this section.
-- Seed: verified results/schedule only (record 5-1 entering
-- 2026-12-16), inserted ONLY if the group has no games yet, so
-- re-running never duplicates or overwrites admin edits.
-- ============================================================

-- ------------------------------------------------------------
-- 1. TABLES
-- ------------------------------------------------------------
create table if not exists public.season_games (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  game_date date not null,
  tip_time text,
  opponent text not null check (length(trim(opponent)) > 0),
  home_away text not null default 'home'
    check (home_away in ('home','away','neutral')),
  location text,
  our_score integer check (our_score is null or our_score >= 0),
  their_score integer check (their_score is null or their_score >= 0),
  created_at timestamptz not null default now(),
  -- Both scores = final; both blank = upcoming. Never one alone.
  check ((our_score is null) = (their_score is null))
);

create table if not exists public.season_viewers (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  granted_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create index if not exists idx_season_games_group_date
  on public.season_games(group_id, game_date asc);
create index if not exists idx_season_viewers_user
  on public.season_viewers(user_id);

-- ------------------------------------------------------------
-- 2. ACCESS HELPERS (security definer; used by RLS, and they
--    keep season_viewers policies from recursing into itself)
-- ------------------------------------------------------------
create or replace function public.is_founding_admin(p_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.group_members
    where group_id = p_group and user_id = auth.uid()
      and role = 'founding_admin'
  );
$$;

create or replace function public.can_view_season(p_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_founding_admin(p_group)
      or exists (
        select 1 from public.season_viewers
        where group_id = p_group and user_id = auth.uid()
      );
$$;

revoke all on function public.is_founding_admin(uuid) from public, anon;
revoke all on function public.can_view_season(uuid) from public, anon;
grant execute on function public.is_founding_admin(uuid) to authenticated;
grant execute on function public.can_view_season(uuid) to authenticated;

-- ------------------------------------------------------------
-- 3. RLS + GRANTS (both required: policies filter, grants allow)
-- ------------------------------------------------------------
alter table public.season_games enable row level security;
alter table public.season_viewers enable row level security;

-- Games: founding admin + granted viewers read; admin writes.
drop policy if exists season_games_select on public.season_games;
create policy season_games_select on public.season_games for select
  using (public.can_view_season(group_id));
drop policy if exists season_games_insert on public.season_games;
create policy season_games_insert on public.season_games for insert
  with check (public.is_founding_admin(group_id));
drop policy if exists season_games_update on public.season_games;
create policy season_games_update on public.season_games for update
  using (public.is_founding_admin(group_id))
  with check (public.is_founding_admin(group_id));
drop policy if exists season_games_delete on public.season_games;
create policy season_games_delete on public.season_games for delete
  using (public.is_founding_admin(group_id));

-- Viewers: a member can see their own grant (the client checks
-- it on sign-in to decide whether to show the nav item); the
-- founding admin sees and manages all grants. Grants only go
-- to actual group members, stamped with who granted them.
drop policy if exists season_viewers_select on public.season_viewers;
create policy season_viewers_select on public.season_viewers for select
  using (user_id = auth.uid() or public.is_founding_admin(group_id));
drop policy if exists season_viewers_insert on public.season_viewers;
create policy season_viewers_insert on public.season_viewers for insert
  with check (
    public.is_founding_admin(group_id)
    and granted_by = auth.uid()
    and exists (select 1 from public.group_members gm
                where gm.group_id = season_viewers.group_id
                  and gm.user_id = season_viewers.user_id)
  );
drop policy if exists season_viewers_delete on public.season_viewers;
create policy season_viewers_delete on public.season_viewers for delete
  using (public.is_founding_admin(group_id));
-- No UPDATE policy: a grant is created or revoked, never edited.

grant select, insert, update, delete on public.season_games to authenticated;
grant select, insert, delete on public.season_viewers to authenticated;
revoke update on public.season_viewers from authenticated;

-- ------------------------------------------------------------
-- 4. SEED — verified entries only, only when the group has no
--    games yet (idempotent; admin edits are never overwritten).
--    Finals: record 5-1. Upcoming as scheduled 2026-12-16.
--    Dec 29 showcase: opponent/location not yet known — left
--    as a neutral "Showcase" entry for the admin to fill in.
-- ------------------------------------------------------------
insert into public.season_games
  (group_id, game_date, tip_time, opponent, home_away, location,
   our_score, their_score)
select g.id, v.game_date, v.tip_time, v.opponent, v.home_away,
       v.location, v.our_score, v.their_score
from public.groups g
cross join (values
  (date '2026-11-24', null,       'Southeastern',       'away',    null, 59, 36),
  (date '2026-11-29', null,       'Bethel',             'home',    null, 39, 28),
  (date '2026-12-02', null,       'Kenton Ridge',       'home',    null, 43, 46),
  (date '2026-12-05', null,       'Emmanuel Christian', 'home',    null, 54, 41),
  (date '2026-12-09', null,       'Tecumseh',           'away',    null, 62, 31),
  (date '2026-12-11', null,       'Benjamin Logan',     'away',    null, 49, 40),
  (date '2026-12-16', '7:00 PM',  'Bellefontaine',      'home',    null, null, null),
  (date '2026-12-19', '1:00 PM',  'Indian Lake',        'away',    null, null, null),
  (date '2026-12-21', '7:00 PM',  'North Union',        'home',    null, null, null),
  (date '2026-12-29', '11:30 AM', 'Showcase',           'neutral', null, null, null)
) as v(game_date, tip_time, opponent, home_away, location,
       our_score, their_score)
where g.slug = 'the-compound'
  and not exists (
    select 1 from public.season_games sg where sg.group_id = g.id
  );

-- ============================================================
-- End of Phase 4b. The Season is in.
-- Deploy the frontend (assets cache-busted ?v=9) after running.
-- ============================================================
