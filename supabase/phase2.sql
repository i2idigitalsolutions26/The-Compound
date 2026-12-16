-- ============================================================
-- THE COMPOUND — Phase 2 (Core experience)
-- Dashboard feed, The Grind, Faith, The League.
-- Run AFTER supabase/schema.sql. Safe to re-run (idempotent).
--
-- Ground rules enforced here:
--  * Points are awarded ONLY by the security-definer functions
--    below. Clients cannot insert into point_ledger (Phase 1
--    already made it select-only; this file keeps it that way).
--  * Duplicate awards are impossible: point_ledger has a unique
--    index on (user_id, activity_type, source_id), goal
--    completions are unique per goal/member/day, and Scripture
--    completions are unique per member/day.
--  * "Today" is America/New_York (the group's home timezone),
--    not UTC, so evening completions count for the right day.
-- ============================================================

-- ------------------------------------------------------------
-- 1. INTERNAL HELPERS (not callable by clients)
-- ------------------------------------------------------------

-- Award points from the scoring_rules table. Returns the points
-- actually awarded (0 when this exact award already exists).
create or replace function public.award_points(
  p_group uuid,
  p_user uuid,
  p_activity text,
  p_source_table text,
  p_source_id uuid,
  p_note text default null
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_points integer;
  v_inserted integer;
begin
  select points into v_points
    from public.scoring_rules
   where activity_type = p_activity and active;
  if v_points is null then
    raise exception 'Unknown or inactive scoring rule: %', p_activity;
  end if;

  insert into public.point_ledger
    (group_id, user_id, activity_type, source_table, source_id, points, note)
  values
    (p_group, p_user, p_activity, p_source_table, p_source_id, v_points, p_note)
  on conflict (user_id, activity_type, source_id)
    where source_id is not null
  do nothing;

  get diagnostics v_inserted = row_count;
  return case when v_inserted > 0 then v_points else 0 end;
end;
$$;

-- Post to the shared activity feed (server-side only).
create or replace function public.post_activity(
  p_group uuid,
  p_actor uuid,
  p_type text,
  p_source_table text,
  p_source_id uuid,
  p_headline text,
  p_body text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  insert into public.activity_feed
    (group_id, actor_id, activity_type, source_table, source_id, headline, body)
  values
    (p_group, p_actor, p_type, p_source_table, p_source_id, p_headline, p_body)
  returning id into v_id;
  return v_id;
end;
$$;

-- Unlock an achievement by slug; posts to the feed the first time.
create or replace function public.unlock_achievement(
  p_group uuid,
  p_user uuid,
  p_slug text
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_ach public.achievements%rowtype;
  v_inserted integer;
  v_name text;
begin
  select * into v_ach from public.achievements where slug = p_slug;
  if not found then return false; end if;

  insert into public.member_achievements (group_id, user_id, achievement_id)
  values (p_group, p_user, v_ach.id)
  on conflict (group_id, user_id, achievement_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then return false; end if;

  select display_name into v_name from public.profiles where id = p_user;
  perform public.post_activity(
    p_group, p_user, 'achievement_unlocked', 'achievements', v_ach.id,
    coalesce(v_name, 'A founder') || ' unlocked “' || v_ach.name || '”',
    v_ach.description);
  return true;
end;
$$;

-- Helpers are internal: the RPCs below (also security definer,
-- owned by the same role) call them; clients may not.
revoke all on function public.award_points(uuid, uuid, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.post_activity(uuid, uuid, text, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.unlock_achievement(uuid, uuid, text) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. ACHIEVEMENT DEFINITIONS (seed; safe to re-run)
-- ------------------------------------------------------------
insert into public.achievements (slug, name, description, category, icon, threshold) values
  ('founding-member',  'Founding Member',  'One of the three who started The Compound.',        'league', 'seal',   null),
  ('first-goal',       'First Rep',        'Completed a first goal in The Grind.',               'grind',  'check',  1),
  ('seven-day-streak', 'Seven Straight',   'Seven consecutive days of completed goals.',         'grind',  'flame',  7),
  ('scripture-week',   'Rooted',           'Completed daily Scripture on seven different days.', 'faith',  'book',   7),
  ('century-club',     'Century Club',     'Reached 100 total points in The League.',            'league', 'gold',   100)
on conflict (slug) do update
  set name = excluded.name, description = excluded.description,
      category = excluded.category, icon = excluded.icon,
      threshold = excluded.threshold;

-- Backfill Founding Member for anyone already in the group, and
-- auto-unlock it for future founding members via trigger.
insert into public.member_achievements (group_id, user_id, achievement_id)
select gm.group_id, gm.user_id, a.id
  from public.group_members gm
  cross join public.achievements a
 where a.slug = 'founding-member'
on conflict (group_id, user_id, achievement_id) do nothing;

create or replace function public.on_group_member_joined()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.unlock_achievement(new.group_id, new.user_id, 'founding-member');
  return new;
end;
$$;
drop trigger if exists on_group_member_joined on public.group_members;
create trigger on_group_member_joined
  after insert on public.group_members
  for each row execute function public.on_group_member_joined();

-- ------------------------------------------------------------
-- 3. THE GRIND — complete a goal (atomic: completion + points
--    + streak + feed + achievements, all server-side)
--    Scoring: daily 10, weekly 25. Monthly / long-term /
--    custom goals award the weekly 25 once, on completion,
--    and then close. Seven-day streak bonus: 50.
-- ------------------------------------------------------------
create or replace function public.complete_goal(
  p_goal_id uuid,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_goal public.goals%rowtype;
  v_group uuid;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_completion uuid;
  v_activity text;
  v_points integer := 0;
  v_streak public.goal_streaks%rowtype;
  v_bonus integer := 0;
  v_name text;
  v_total integer;
begin
  if v_user is null then raise exception 'Not signed in'; end if;

  select * into v_goal from public.goals where id = p_goal_id;
  if not found then raise exception 'Goal not found'; end if;
  if v_goal.status <> 'active' then
    return jsonb_build_object('already', true, 'points', 0,
      'message', 'This goal is already closed.');
  end if;

  -- Owner completes own goals; any group member may complete a
  -- group challenge.
  if v_goal.owner_id <> v_user then
    if not (v_goal.is_group_challenge and v_goal.group_id is not null
            and public.is_group_member(v_goal.group_id)) then
      raise exception 'You can only complete your own goals or group challenges';
    end if;
  end if;

  -- The member's group (for ledger + feed). Challenge goals use
  -- their own group; personal goals use the member's group.
  v_group := coalesce(v_goal.group_id,
    (select group_id from public.group_members
      where user_id = v_user order by joined_at limit 1));
  if v_group is null then raise exception 'No group membership found'; end if;

  -- Frequency guard: one scored completion per period.
  if v_goal.frequency = 'weekly' and exists (
       select 1 from public.goal_completions
        where goal_id = p_goal_id and user_id = v_user
          and date_trunc('week', completed_on) = date_trunc('week', v_today)) then
    return jsonb_build_object('already', true, 'points', 0,
      'message', 'Already completed this week.');
  end if;
  if v_goal.frequency = 'monthly' and exists (
       select 1 from public.goal_completions
        where goal_id = p_goal_id and user_id = v_user
          and date_trunc('month', completed_on) = date_trunc('month', v_today)) then
    return jsonb_build_object('already', true, 'points', 0,
      'message', 'Already completed this month.');
  end if;

  insert into public.goal_completions (goal_id, user_id, completed_on, note)
  values (p_goal_id, v_user, v_today, nullif(trim(coalesce(p_note, '')), ''))
  on conflict (goal_id, user_id, completed_on) do nothing
  returning id into v_completion;

  if v_completion is null then
    return jsonb_build_object('already', true, 'points', 0,
      'message', 'Already completed today.');
  end if;

  v_activity := case v_goal.frequency
                  when 'daily' then 'daily_goal'
                  else 'weekly_goal' end;
  v_points := public.award_points(
    v_group, v_user, v_activity, 'goal_completions', v_completion,
    v_goal.title);

  -- Monthly / long-term / custom goals close on completion.
  if v_goal.frequency in ('monthly', 'long_term', 'custom')
     and v_goal.owner_id = v_user then
    update public.goals
       set status = 'completed', progress_percent = 100, updated_at = now()
     where id = p_goal_id;
  end if;

  -- Streak: increments at most once per day across all goals.
  insert into public.goal_streaks (user_id) values (v_user)
  on conflict (user_id) do nothing;
  select * into v_streak from public.goal_streaks where user_id = v_user;
  if v_streak.last_completed_on is distinct from v_today then
    if v_streak.last_completed_on = v_today - 1 then
      v_streak.current_streak := v_streak.current_streak + 1;
    else
      v_streak.current_streak := 1;
    end if;
    v_streak.longest_streak := greatest(v_streak.longest_streak, v_streak.current_streak);
    update public.goal_streaks
       set current_streak = v_streak.current_streak,
           longest_streak = v_streak.longest_streak,
           last_completed_on = v_today,
           updated_at = now()
     where user_id = v_user;

    if v_streak.current_streak % 7 = 0 then
      v_bonus := public.award_points(
        v_group, v_user, 'seven_day_streak', 'goal_completions', v_completion,
        v_streak.current_streak || '-day streak');
      perform public.unlock_achievement(v_group, v_user, 'seven-day-streak');
    end if;
  end if;

  select display_name into v_name from public.profiles where id = v_user;
  perform public.post_activity(
    v_group, v_user, 'goal_completed', 'goals', p_goal_id,
    coalesce(v_name, 'A founder') || ' completed “' || v_goal.title || '”',
    case when v_goal.is_group_challenge then 'Group challenge · The Grind'
         else 'The Grind' end);

  perform public.unlock_achievement(v_group, v_user, 'first-goal');
  select coalesce(sum(points), 0) into v_total
    from public.point_ledger where group_id = v_group and user_id = v_user;
  if v_total >= 100 then
    perform public.unlock_achievement(v_group, v_user, 'century-club');
  end if;

  return jsonb_build_object(
    'already', false,
    'points', v_points,
    'streak_bonus', v_bonus,
    'current_streak', v_streak.current_streak,
    'total_points', v_total);
end;
$$;

revoke all on function public.complete_goal(uuid, text) from public, anon;
grant execute on function public.complete_goal(uuid, text) to authenticated;

-- ------------------------------------------------------------
-- 4. FAITH — complete today's Scripture (10 pts, once per day)
--    The verse text itself is fetched client-side from the
--    public-domain World English Bible; the first completion
--    of the day records the reference/text for the group.
-- ------------------------------------------------------------
create or replace function public.complete_scripture(
  p_reference text,
  p_text text,
  p_translation text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_entry uuid;
  v_completion uuid;
  v_points integer := 0;
  v_name text;
  v_days integer;
  v_total integer;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if coalesce(trim(p_reference), '') = '' then
    raise exception 'A Scripture reference is required';
  end if;

  select group_id into v_group from public.group_members
   where user_id = v_user order by joined_at limit 1;
  if v_group is null then raise exception 'No group membership found'; end if;

  insert into public.scripture_entries (entry_date, reference, text, translation, source)
  values (v_today, trim(p_reference), coalesce(p_text, ''),
          coalesce(nullif(trim(p_translation), ''), 'World English Bible'),
          'bible-api.com (World English Bible, public domain)')
  on conflict (entry_date) do nothing
  returning id into v_entry;
  if v_entry is null then
    select id into v_entry from public.scripture_entries where entry_date = v_today;
  end if;

  insert into public.scripture_completions (user_id, entry_id, completed_on)
  values (v_user, v_entry, v_today)
  on conflict (user_id, completed_on) do nothing
  returning id into v_completion;

  if v_completion is null then
    return jsonb_build_object('already', true, 'points', 0,
      'message', 'Scripture already completed today.');
  end if;

  v_points := public.award_points(
    v_group, v_user, 'daily_scripture', 'scripture_completions', v_completion,
    trim(p_reference));

  select display_name into v_name from public.profiles where id = v_user;
  perform public.post_activity(
    v_group, v_user, 'scripture_completed', 'scripture_entries', v_entry,
    coalesce(v_name, 'A founder') || ' completed today''s Scripture',
    trim(p_reference));

  select count(distinct completed_on) into v_days
    from public.scripture_completions where user_id = v_user;
  if v_days >= 7 then
    perform public.unlock_achievement(v_group, v_user, 'scripture-week');
  end if;
  select coalesce(sum(points), 0) into v_total
    from public.point_ledger where group_id = v_group and user_id = v_user;
  if v_total >= 100 then
    perform public.unlock_achievement(v_group, v_user, 'century-club');
  end if;

  return jsonb_build_object(
    'already', false, 'points', v_points, 'total_points', v_total);
end;
$$;

revoke all on function public.complete_scripture(text, text, text) from public, anon;
grant execute on function public.complete_scripture(text, text, text) to authenticated;

-- ------------------------------------------------------------
-- 5. POLICY TIGHTENING
--    Feed entries, completions, and Scripture completions are
--    created by the server functions above — never directly
--    by clients. (point_ledger / member_achievements /
--    goal_streaks were already select-only in Phase 1.)
-- ------------------------------------------------------------
drop policy if exists activity_insert on public.activity_feed;

drop policy if exists goal_completions_own on public.goal_completions;
drop policy if exists goal_completions_select on public.goal_completions;
create policy goal_completions_select on public.goal_completions for select
  using (user_id = auth.uid()
         or exists (select 1 from public.goals g
                     where g.id = goal_id and g.is_group_challenge
                       and g.group_id is not null
                       and public.is_group_member(g.group_id)));

drop policy if exists scripture_completions_own on public.scripture_completions;
drop policy if exists scripture_completions_select on public.scripture_completions;
create policy scripture_completions_select on public.scripture_completions for select
  using (user_id = auth.uid() or public.shares_group_with(user_id));

-- ------------------------------------------------------------
-- 6. GRANTS (new functions covered above; tables unchanged —
--    Phase 1 section 14 grants still apply. Re-asserted here
--    so this file is safe even if run against a fresh schema
--    copy that predates the grants fix.)
-- ------------------------------------------------------------
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ============================================================
-- End of Phase 2 SQL.
-- Next: deploy the updated frontend (Cloudflare Pages picks up
-- the GitHub push automatically). No new keys or config.
-- ============================================================
