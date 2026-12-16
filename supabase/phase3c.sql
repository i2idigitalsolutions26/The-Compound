-- ============================================================
-- THE COMPOUND — Phase 3c (music removal + Compound Challenge)
-- Run AFTER schema.sql + phase2.sql + phase3.sql + phase3b.sql.
-- Safe to re-run (idempotent).
--
-- Owner decision 2026-12-16: all music functionality removed
-- (Release Radar + The Studio were never built beyond Phase 4
-- empty states and this schema skeleton) and replaced with
-- The Compound Challenge, a workout accountability feature.
--
-- Dependency verification (parent, live DB, 2026-12-16):
--   music_releases, release_votes, release_predictions,
--   studio_projects, studio_members, studio_files,
--   studio_comments, studio_versions — all 0 rows.
--   Storage bucket studio-audio — 0 objects, no policies were
--   ever created for it (schema.sql only created the bucket).
-- Nothing here touches member accounts, auth, profiles, or any
-- unrelated table/data. Scoring-rule deletes are guarded so a
-- rule referenced by point_ledger history is never removed.
--
-- Challenge ground rules:
--  * One check-in per member per day; "today" is
--    America/New_York, matching the other server functions.
--  * Check-ins post to the activity feed server-side (clients
--    cannot write activity_feed directly). No points are
--    awarded — the Challenge leaderboard ranks workouts.
--  * No Realtime, no photo/video uploads, one new table.
-- ============================================================

-- ------------------------------------------------------------
-- 1. REMOVE MUSIC TABLES (verified empty; cascade stays inside
--    this set — FKs between them only)
-- ------------------------------------------------------------
drop table if exists public.studio_versions cascade;
drop table if exists public.studio_comments cascade;
drop table if exists public.studio_files cascade;
drop table if exists public.studio_members cascade;
drop table if exists public.studio_projects cascade;
drop table if exists public.release_predictions cascade;
drop table if exists public.release_votes cascade;
drop table if exists public.music_releases cascade;

-- Helper that only served studio RLS policies (dropped above).
drop function if exists public.is_studio_member(uuid);

-- ------------------------------------------------------------
-- 2. REMOVE AUDIO STORAGE (verified 0 objects; delete any
--    stray objects first so the bucket row can go, then the
--    bucket itself. No storage policies were ever created.)
-- ------------------------------------------------------------
-- NOTE (2026-12-16 live run): Supabase blocks direct deletion from
-- storage tables via SQL (storage.protect_delete). The empty
-- studio-audio bucket is therefore left in place, unused and with
-- no policies; delete it in Dashboard -> Storage if desired.
-- It holds 0 objects and nothing in the app references it.

-- ------------------------------------------------------------
-- 3. REMOVE MUSIC SCORING RULES + PREFERENCE COLUMN
--    Guarded: a rule with point_ledger history stays (the
--    ledger is permanent and auditable).
-- ------------------------------------------------------------
delete from public.scoring_rules sr
 where sr.activity_type in
       ('release_vote', 'correct_popular_release',
        'music_upload', 'collaboration')
   and not exists (
     select 1 from public.point_ledger pl
      where pl.activity_type = sr.activity_type);

alter table public.notification_preferences
  drop column if exists studio_uploads;

-- Goal category: retire 'music' in favor of 'creativity', but
-- only if no existing goal uses it (never rewrite member data).
do $$
begin
  if not exists (select 1 from public.goals where category = 'music') then
    alter table public.goals drop constraint if exists goals_category_check;
    alter table public.goals add constraint goals_category_check
      check (category in ('fitness','career','business','financial',
                          'faith','personal','creativity','family','other'));
  end if;
end $$;

-- ------------------------------------------------------------
-- 4. THE COMPOUND CHALLENGE — workout check-ins
-- ------------------------------------------------------------
create table if not exists public.workout_checkins (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  workout_date date not null,
  workout_type text not null
    check (workout_type in ('Legs','Push','Pull','Shoulders','Arms',
                            'Full Body','Cardio','Sports Training','Other')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, workout_date)
);
create index if not exists idx_workout_checkins_group_date
  on public.workout_checkins(group_id, workout_date desc);
create index if not exists idx_workout_checkins_user_date
  on public.workout_checkins(user_id, workout_date desc);

alter table public.workout_checkins enable row level security;

-- Group members see the group's check-ins (leaderboard/history);
-- writes go through the RPCs below so the feed stays in sync.
drop policy if exists workout_checkins_select on public.workout_checkins;
create policy workout_checkins_select on public.workout_checkins
  for select using (public.is_group_member(group_id));

grant select on public.workout_checkins to authenticated;
-- No direct insert/update/delete grants: RPC-only writes.

-- ------------------------------------------------------------
-- 5. CHECK-IN RPCs (security definer; feed posted atomically)
-- ------------------------------------------------------------

-- Check in (or change today's type). First check-in of the day
-- posts to the feed; a same-day type change updates the feed
-- headline instead of posting a second entry. No points.
create or replace function public.check_in_workout(p_type text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_row public.workout_checkins%rowtype;
  v_is_new boolean;
  v_name text;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if p_type not in ('Legs','Push','Pull','Shoulders','Arms',
                    'Full Body','Cardio','Sports Training','Other') then
    raise exception 'Unknown workout type: %', p_type;
  end if;

  select group_id into v_group
    from public.group_members
   where user_id = auth.uid()
   order by joined_at asc
   limit 1;
  if v_group is null then
    raise exception 'Not a member of The Compound';
  end if;

  insert into public.workout_checkins
    (group_id, user_id, workout_date, workout_type)
  values (v_group, auth.uid(), v_today, p_type)
  on conflict (user_id, workout_date)
  do update set workout_type = excluded.workout_type,
                updated_at = now()
  returning * into v_row;
  v_is_new := (v_row.created_at = v_row.updated_at);

  select display_name into v_name from public.profiles where id = auth.uid();

  if v_is_new then
    perform public.post_activity(
      v_group, auth.uid(), 'workout_checkin', 'workout_checkins', v_row.id,
      coalesce(v_name, 'A founder') || ' checked in — ' || p_type || ' day',
      'The Compound Challenge');
  else
    update public.activity_feed
       set headline = coalesce(v_name, 'A founder') ||
                      ' checked in — ' || p_type || ' day'
     where source_table = 'workout_checkins' and source_id = v_row.id;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'workout_date', v_row.workout_date,
    'workout_type', v_row.workout_type,
    'is_new', v_is_new);
end;
$$;

-- Undo today's check-in (and its feed entry). Past days are
-- history and cannot be removed through this path.
create or replace function public.undo_workout_checkin()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'America/New_York')::date;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;

  delete from public.workout_checkins
   where user_id = auth.uid() and workout_date = v_today
  returning id into v_id;

  if v_id is not null then
    delete from public.activity_feed
     where source_table = 'workout_checkins' and source_id = v_id;
  end if;

  return jsonb_build_object('removed', v_id is not null);
end;
$$;

revoke all on function public.check_in_workout(text) from public, anon;
revoke all on function public.undo_workout_checkin() from public, anon;
grant execute on function public.check_in_workout(text) to authenticated;
grant execute on function public.undo_workout_checkin() to authenticated;

-- ============================================================
-- End of Phase 3c. Music is gone; The Compound Challenge is in.
-- Deploy the frontend (assets cache-busted ?v=7) after running.
-- ============================================================
