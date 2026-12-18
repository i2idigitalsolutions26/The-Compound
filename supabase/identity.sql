-- ============================================================
-- THE COMPOUND — Member Identity + Promotion Ladder
-- Run AFTER standings.sql. Idempotent.
--
-- Identity (member-editable, own profile only):
--   jersey number 0-99 (unique per group), accent color from a
--   brand-safe palette, and a Compound-unique layered avatar
--   CREATOR (primary): skin tone, hairstyle, facial hair,
--   jersey variant with the member's number rendered on it,
--   accessories, and background — selections stored as JSON
--   (avatar_config) and rendered as inline SVG everywhere, no
--   external assets. Photo upload to the private
--   compound-avatars bucket is optional/secondary. Plus
--   display title and a short quote. Identity lives in
--   member_identities so
--   jersey uniqueness is per group and earned fields can stay
--   RPC-only; profiles.display_name remains the member name.
--
-- Position = earned rank ladder (server-computed; nobody can
-- self-assign or hand-edit rank). Thresholds use the existing
-- Integrated Standings inputs — overall score, lifetime points
-- earned, and all-time active days (same activity signals as
-- consistency, no window):
--   Rookie    overall 0   lifetime 0    active days 0
--   Prospect  overall 25  lifetime 25   active days 1
--   Starter   overall 45  lifetime 50   active days 3
--   Captain   overall 65  lifetime 60   active days 3
--   All-Star  overall 78  lifetime 150  active days 10
--   Legend    overall 90  lifetime 400  active days 50
-- All three thresholds must be met. At launch TJ (69.3 / 60 /
-- 3) and Jerrell (69.3 / 70 / 3) land at Captain; Brandon
-- (15 / 0 / 0) starts at Rookie. All-Star is reachable in a
-- few strong weeks; Legend is a season-long chase.
--
-- Highest rank earned is LOCKED: rank never demotes when the
-- current score dips. Progress to the next rank is measured
-- from current metrics. Promotions are recorded once per rank
-- in promotion_events, mirrored as a 0-point point_ledger row
-- (rank_promotion) and an activity-feed post. No points bonus:
-- a bonus would feed back into the standings that earned it.
--
-- Founder seal is separate from rank: members holding the
-- founding-member achievement carry it permanently.
--
-- Photo avatars: private bucket compound-avatars, 2 MB max,
-- JPEG/PNG/WebP only, path <group_id>/<user_id>/avatar-*.
-- Group members can read (signed URLs); only the owner writes
-- their folder; founding admin can delete for resets. Admin
-- identity corrections require a reason and write admin_audit_log.
-- ============================================================

create table if not exists public.member_identities (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  jersey_number integer check (jersey_number between 0 and 99),
  accent_color text not null default '#B89A70'
    check (accent_color in
      ('#B89A70','#8A3249','#6B2638','#F5F1E9','#A8A29E','#B08D57')),
  avatar_icon text not null default 'seal'
    check (avatar_icon in
      ('seal','crown','flame','book','chart','columns')),
  avatar_pattern text not null default 'columns'
    check (avatar_pattern in
      ('columns','diagonal','rings','court','plain')),
  display_title text check (char_length(display_title) <= 40),
  quote text check (char_length(quote) <= 120),
  avatar_path text,
  avatar_config jsonb not null default
    '{"skin_tone":"tone_4","hairstyle":"twists","facial_hair":"beard","jersey_style":"burgundy","accessories":[],"background":"seal"}'::jsonb,
  highest_rank_level integer not null default 0
    check (highest_rank_level between 0 and 5),
  rank_promoted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
alter table public.member_identities
  add column if not exists avatar_config jsonb not null default
    '{"skin_tone":"tone_4","hairstyle":"twists","facial_hair":"beard","jersey_style":"burgundy","accessories":[],"background":"seal"}'::jsonb;
create unique index if not exists idx_member_identity_jersey
  on public.member_identities(group_id, jersey_number)
  where jersey_number is not null;

create table if not exists public.promotion_events (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  rank_level integer not null check (rank_level between 1 and 5),
  rank_name text not null,
  overall_score numeric(6,2) not null,
  lifetime_points integer not null,
  active_days integer not null,
  created_at timestamptz not null default now(),
  unique (group_id, user_id, rank_level)
);
create index if not exists idx_promotions_group_time
  on public.promotion_events(group_id, created_at desc);

insert into public.scoring_rules (activity_type, points, description) values
  ('rank_promotion', 0, 'Earned a promotion on the Compound rank ladder')
on conflict (activity_type) do update
  set points = excluded.points, description = excluded.description,
      active = true, updated_at = now();

alter table public.member_identities enable row level security;
alter table public.promotion_events enable row level security;
drop policy if exists member_identities_select on public.member_identities;
create policy member_identities_select on public.member_identities
  for select using (public.is_group_member(group_id));
drop policy if exists promotion_events_select on public.promotion_events;
create policy promotion_events_select on public.promotion_events
  for select using (public.is_group_member(group_id));
grant select on public.member_identities to authenticated;
grant select on public.promotion_events to authenticated;
revoke insert, update, delete on public.member_identities from authenticated;
revoke insert, update, delete on public.promotion_events from authenticated;

-- Seed default identity rows for existing members.
insert into public.member_identities (group_id, user_id)
select group_id, user_id from public.group_members
on conflict (group_id, user_id) do nothing;

-- Avatar creator config validation (internal). Layered SVG
-- builder options; anything outside these lists is rejected.
create or replace function public.valid_avatar_config(p_cfg jsonb)
returns boolean language plpgsql immutable as $$
declare v_acc jsonb;
begin
  if p_cfg is null or jsonb_typeof(p_cfg) <> 'object' then
    return false;
  end if;
  if coalesce(p_cfg->>'skin_tone','') not in
     ('tone_1','tone_2','tone_3','tone_4','tone_5','tone_6') then
    return false; end if;
  if coalesce(p_cfg->>'hairstyle','') not in
     ('bald','buzz','waves','twists','locs','afro','fade') then
    return false; end if;
  if coalesce(p_cfg->>'facial_hair','') not in
     ('none','beard','goatee','mustache') then
    return false; end if;
  if coalesce(p_cfg->>'jersey_style','') not in
     ('burgundy','black','gold','ivory') then
    return false; end if;
  if coalesce(p_cfg->>'background','') not in
     ('seal','skyline','court','columns','plain') then
    return false; end if;
  v_acc := coalesce(p_cfg->'accessories', '[]'::jsonb);
  if jsonb_typeof(v_acc) <> 'array'
     or jsonb_array_length(v_acc) > 4 then
    return false; end if;
  if exists (
    select 1 from jsonb_array_elements_text(v_acc) a
     where a not in ('chain','cap','shades','earrings')) then
    return false; end if;
  if (select count(*) from jsonb_array_elements_text(v_acc))
     <> (select count(distinct a)
           from jsonb_array_elements_text(v_acc) a) then
    return false; end if;
  return true;
end;
$$;
revoke all on function public.valid_avatar_config(jsonb)
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- Rank ladder helpers (internal)
-- ------------------------------------------------------------
create or replace function public.rank_name(p_level integer)
returns text language sql immutable as $$
  select case p_level
    when 0 then 'Rookie' when 1 then 'Prospect'
    when 2 then 'Starter' when 3 then 'Captain'
    when 4 then 'All-Star' when 5 then 'Legend'
    else 'Rookie' end;
$$;
revoke all on function public.rank_name(integer)
  from public, anon, authenticated;

create or replace function public.rank_thresholds(p_level integer)
returns jsonb language sql immutable as $$
  select case p_level
    when 0 then '{"overall":0,"lifetime":0,"active_days":0}'::jsonb
    when 1 then '{"overall":25,"lifetime":25,"active_days":1}'::jsonb
    when 2 then '{"overall":45,"lifetime":50,"active_days":3}'::jsonb
    when 3 then '{"overall":65,"lifetime":60,"active_days":3}'::jsonb
    when 4 then '{"overall":78,"lifetime":150,"active_days":10}'::jsonb
    when 5 then '{"overall":90,"lifetime":400,"active_days":50}'::jsonb
    else null end;
$$;
revoke all on function public.rank_thresholds(integer)
  from public, anon, authenticated;

create or replace function public.rank_for_metrics(
  p_overall numeric, p_lifetime integer, p_active_days integer)
returns integer language plpgsql immutable as $$
declare v_level integer := 0; v_t jsonb;
begin
  for v_level in 1..5 loop
    v_t := public.rank_thresholds(v_level);
    if p_overall < (v_t->>'overall')::numeric
       or p_lifetime < (v_t->>'lifetime')::integer
       or p_active_days < (v_t->>'active_days')::integer then
      return v_level - 1;
    end if;
  end loop;
  return 5;
end;
$$;
revoke all on function public.rank_for_metrics(numeric, integer, integer)
  from public, anon, authenticated;

-- All-time active days: same signals as standings consistency.
create or replace function public.active_days_all_time(
  p_group uuid, p_user uuid)
returns integer language sql stable security definer
set search_path = public as $$
  select count(*)::integer from (
    select workout_date as d from public.workout_checkins
     where group_id = p_group and user_id = p_user
    union
    select completed_on from public.goal_completions where user_id = p_user
    union
    select completed_on from public.scripture_completions
     where user_id = p_user
    union
    select (created_at at time zone 'America/New_York')::date
      from public.predictions
     where group_id = p_group and user_id = p_user
    union
    select (bm.completed_at at time zone 'America/New_York')::date
      from public.business_milestones bm
      join public.business_projects bp on bp.id = bm.business_id
     where bp.group_id = p_group and bp.owner_id = p_user
       and bm.completed_at is not null
  ) days;
$$;
revoke all on function public.active_days_all_time(uuid, uuid)
  from public, anon, authenticated;

create or replace function public.ensure_member_identities(p_group uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.member_identities (group_id, user_id)
  select group_id, user_id from public.group_members
   where group_id = p_group
  on conflict (group_id, user_id) do nothing;
$$;
revoke all on function public.ensure_member_identities(uuid)
  from public, anon, authenticated;

-- Identity + rank rows for a group (internal; caller checks
-- membership). Rank shown = highest earned (locked); qualified
-- level + next-rank gaps come from current metrics.
create or replace function public.identity_rows(p_group uuid)
returns jsonb language plpgsql stable security definer
set search_path = public as $$
begin
  return coalesce((
    select jsonb_agg(row_to_json(x) order by x.rank)
    from (
      select cs.user_id, cs.display_name, cs.rank,
             cs.overall_score, cs.points_score, cs.stock_score,
             cs.consistency_score, cs.lifetime_points,
             cs.return_percent, cs.active_days as active_days_28,
             public.active_days_all_time(p_group, cs.user_id)
               as active_days_all,
             mi.jersey_number, mi.accent_color, mi.avatar_icon,
             mi.avatar_pattern, mi.display_title, mi.quote,
             mi.avatar_path, mi.avatar_config, mi.highest_rank_level,
             public.rank_name(mi.highest_rank_level) as rank_name,
             mi.rank_promoted_at,
             gm.role,
             exists (
               select 1 from public.member_achievements ma
               join public.achievements a on a.id = ma.achievement_id
               where ma.group_id = p_group and ma.user_id = cs.user_id
                 and a.slug = 'founding-member') as is_founder,
             public.rank_for_metrics(
               cs.overall_score, cs.lifetime_points,
               public.active_days_all_time(p_group, cs.user_id))
               as qualified_level
        from public.compute_standings(p_group) cs
        join public.member_identities mi
          on mi.group_id = p_group and mi.user_id = cs.user_id
        join public.group_members gm
          on gm.group_id = p_group and gm.user_id = cs.user_id
    ) x), '[]'::jsonb);
end;
$$;
revoke all on function public.identity_rows(uuid)
  from public, anon, authenticated;

create or replace function public.rank_ladder_json()
returns jsonb language sql immutable as $$
  select jsonb_agg(jsonb_build_object(
    'level', lvl, 'name', public.rank_name(lvl),
    'thresholds', public.rank_thresholds(lvl)) order by lvl)
  from generate_series(0, 5) lvl;
$$;
revoke all on function public.rank_ladder_json()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- Promotion check: records each newly earned rank once,
-- mirrors to ledger (0 pts) + feed. Called on app load; any
-- member's load can record the group's promotions.
-- ------------------------------------------------------------
create or replace function public.check_promotions()
returns jsonb language plpgsql security definer
set search_path = public as $$
declare
  v_group uuid;
  v_row record;
  v_level integer;
  v_event uuid;
  v_promotions jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;
  perform public.ensure_member_identities(v_group);

  for v_row in
    select cs.user_id, cs.display_name, cs.overall_score,
           cs.lifetime_points,
           public.active_days_all_time(v_group, cs.user_id) as active_all,
           mi.highest_rank_level
      from public.compute_standings(v_group) cs
      join public.member_identities mi
        on mi.group_id = v_group and mi.user_id = cs.user_id
     order by cs.rank
  loop
    v_level := public.rank_for_metrics(
      v_row.overall_score, v_row.lifetime_points, v_row.active_all);
    if v_level > v_row.highest_rank_level then
      for lvl in (v_row.highest_rank_level + 1)..v_level loop
        insert into public.promotion_events
          (group_id, user_id, rank_level, rank_name, overall_score,
           lifetime_points, active_days)
        values (v_group, v_row.user_id, lvl, public.rank_name(lvl),
                v_row.overall_score, v_row.lifetime_points,
                v_row.active_all)
        on conflict (group_id, user_id, rank_level) do nothing
        returning id into v_event;
        if v_event is not null then
          insert into public.point_ledger
            (group_id, user_id, activity_type, source_table, source_id,
             points, note)
          values (v_group, v_row.user_id, 'rank_promotion',
                  'promotion_events', v_event, 0,
                  'Promoted to ' || public.rank_name(lvl))
          on conflict (user_id, activity_type, source_id)
            where source_id is not null do nothing;
        end if;
        v_event := null;
      end loop;
      update public.member_identities
         set highest_rank_level = v_level,
             rank_promoted_at = now(), updated_at = now()
       where group_id = v_group and user_id = v_row.user_id;
      perform public.post_activity(
        v_group, v_row.user_id, 'rank_promotion',
        'member_identities', v_row.user_id,
        v_row.display_name || ' earned promotion to '
          || public.rank_name(v_level),
        'Overall ' || v_row.overall_score || ' · '
          || v_row.lifetime_points || ' lifetime points · '
          || v_row.active_all || ' active days. Rank is earned, '
          || 'locked, and never demotes.');
      v_promotions := v_promotions || jsonb_build_object(
        'user_id', v_row.user_id, 'display_name', v_row.display_name,
        'rank_level', v_level, 'rank_name', public.rank_name(v_level));
    end if;
  end loop;
  return jsonb_build_object('promotions', v_promotions);
end;
$$;
revoke all on function public.check_promotions() from public, anon;
grant execute on function public.check_promotions() to authenticated;

-- ------------------------------------------------------------
-- Roster identities for the signed-in member's group.
-- ------------------------------------------------------------
create or replace function public.member_identities_roster()
returns jsonb language plpgsql security definer
set search_path = public as $$
declare v_group uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;
  perform public.ensure_member_identities(v_group);
  return jsonb_build_object(
    'members', public.identity_rows(v_group),
    'ladder', public.rank_ladder_json());
end;
$$;
revoke all on function public.member_identities_roster() from public, anon;
grant execute on function public.member_identities_roster() to authenticated;

-- ------------------------------------------------------------
-- Update own identity. Earned fields (rank) are not parameters
-- and cannot be set here. Jersey conflicts get a friendly error.
-- ------------------------------------------------------------
create or replace function public.update_my_identity(
  p_jersey_number integer,
  p_accent_color text,
  p_avatar_icon text,
  p_avatar_pattern text,
  p_display_title text,
  p_quote text,
  p_avatar_path text,
  p_avatar_config jsonb
) returns jsonb language plpgsql security definer
set search_path = public as $$
declare
  v_group uuid;
  v_title text := nullif(trim(coalesce(p_display_title, '')), '');
  v_quote text := nullif(trim(coalesce(p_quote, '')), '');
  v_path text := nullif(trim(coalesce(p_avatar_path, '')), '');
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;
  if p_jersey_number is not null
     and (p_jersey_number < 0 or p_jersey_number > 99) then
    raise exception 'Jersey number must be between 0 and 99';
  end if;
  if p_accent_color not in
     ('#B89A70','#8A3249','#6B2638','#F5F1E9','#A8A29E','#B08D57') then
    raise exception 'Pick an accent color from the Compound palette';
  end if;
  if p_avatar_icon not in
     ('seal','crown','flame','book','chart','columns') then
    raise exception 'Unknown avatar icon';
  end if;
  if p_avatar_pattern not in
     ('columns','diagonal','rings','court','plain') then
    raise exception 'Unknown avatar pattern';
  end if;
  if v_title is not null and char_length(v_title) > 40 then
    raise exception 'Display title must be 40 characters or less';
  end if;
  if v_quote is not null and char_length(v_quote) > 120 then
    raise exception 'Quote must be 120 characters or less';
  end if;
  if not public.valid_avatar_config(p_avatar_config) then
    raise exception 'Avatar creator selections are not valid Compound options';
  end if;
  if v_path is not null and v_path !~
     ('^' || v_group::text || '/' || auth.uid()::text
      || '/avatar-[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$') then
    raise exception 'Avatar photo must be uploaded to your own folder';
  end if;

  perform public.ensure_member_identities(v_group);
  begin
    update public.member_identities
       set jersey_number = p_jersey_number,
           accent_color = p_accent_color,
           avatar_icon = p_avatar_icon,
           avatar_pattern = p_avatar_pattern,
           display_title = v_title,
           quote = v_quote,
           avatar_path = v_path,
           avatar_config = p_avatar_config,
           updated_at = now()
     where group_id = v_group and user_id = auth.uid();
  exception when unique_violation then
    raise exception 'Jersey #% is already taken in The Compound — pick another number',
      p_jersey_number;
  end;
  return jsonb_build_object(
    'members', public.identity_rows(v_group),
    'ladder', public.rank_ladder_json());
end;
$$;
drop function if exists public.update_my_identity(
  integer, text, text, text, text, text, text);
revoke all on function public.update_my_identity(
  integer, text, text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.update_my_identity(
  integer, text, text, text, text, text, text, jsonb) to authenticated;

-- ------------------------------------------------------------
-- Member profile: identity, standing, badges, streak, ventures,
-- recent activity, promotion history. Group members only.
-- ------------------------------------------------------------
create or replace function public.member_profile(p_user uuid)
returns jsonb language plpgsql stable security definer
set search_path = public as $$
declare
  v_group uuid;
  v_identity jsonb;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null
     or not exists (select 1 from public.group_members
                     where group_id = v_group and user_id = p_user) then
    raise exception 'That member is not in your Compound';
  end if;
  select value into v_identity
    from jsonb_array_elements(public.identity_rows(v_group)) value
   where (value->>'user_id')::uuid = p_user;

  return jsonb_build_object(
    'identity', v_identity,
    'ladder', public.rank_ladder_json(),
    'badges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', a.name, 'description', a.description,
        'icon', a.icon, 'unlocked_at', ma.unlocked_at)
        order by ma.unlocked_at)
      from public.member_achievements ma
      join public.achievements a on a.id = ma.achievement_id
      where ma.group_id = v_group and ma.user_id = p_user), '[]'::jsonb),
    'workouts', jsonb_build_object(
      'total', (select count(*) from public.workout_checkins
                 where group_id = v_group and user_id = p_user),
      'goal_streak', coalesce((select current_streak
                                 from public.goal_streaks
                                where user_id = p_user), 0),
      'goal_longest', coalesce((select longest_streak
                                  from public.goal_streaks
                                 where user_id = p_user), 0)),
    'ventures', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', name, 'stage', status, 'status', status)
        order by created_at)
      from public.business_projects
      where group_id = v_group and owner_id = p_user
        and status <> 'archived'), '[]'::jsonb),
    'recent_activity', coalesce((
      select jsonb_agg(jsonb_build_object(
        'headline', headline, 'body', body,
        'activity_type', activity_type, 'created_at', created_at)
        order by created_at desc)
      from (select * from public.activity_feed
             where group_id = v_group and actor_id = p_user
             order by created_at desc limit 8) recent), '[]'::jsonb),
    'promotions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rank_level', rank_level, 'rank_name', rank_name,
        'overall_score', overall_score, 'created_at', created_at)
        order by rank_level)
      from public.promotion_events
      where group_id = v_group and user_id = p_user), '[]'::jsonb));
end;
$$;
revoke all on function public.member_profile(uuid) from public, anon;
grant execute on function public.member_profile(uuid) to authenticated;

-- ------------------------------------------------------------
-- Admin identity correction / reset (audited, reason required).
-- Rank is computed and cannot be edited here.
-- ------------------------------------------------------------
create or replace function public.admin_update_identity(
  p_user uuid,
  p_jersey_number integer,
  p_accent_color text,
  p_avatar_icon text,
  p_avatar_pattern text,
  p_display_title text,
  p_quote text,
  p_reset_avatar boolean,
  p_avatar_config jsonb,
  p_reason text
) returns jsonb language plpgsql security definer
set search_path = public as $$
declare
  v_group uuid;
  v_old public.member_identities%rowtype;
  v_title text := nullif(trim(coalesce(p_display_title, '')), '');
  v_quote text := nullif(trim(coalesce(p_quote, '')), '');
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null
     or not public.is_founding_admin(v_group, auth.uid()) then
    raise exception 'Founding admin only';
  end if;
  if p_reason is null or length(trim(p_reason)) < 3 then
    raise exception 'A reason is required and recorded in the audit log';
  end if;
  if not exists (select 1 from public.group_members
                  where group_id = v_group and user_id = p_user) then
    raise exception 'That member is not in your Compound';
  end if;
  if p_jersey_number is not null
     and (p_jersey_number < 0 or p_jersey_number > 99) then
    raise exception 'Jersey number must be between 0 and 99';
  end if;
  if p_accent_color not in
     ('#B89A70','#8A3249','#6B2638','#F5F1E9','#A8A29E','#B08D57')
     or p_avatar_icon not in
       ('seal','crown','flame','book','chart','columns')
     or p_avatar_pattern not in
       ('columns','diagonal','rings','court','plain') then
    raise exception 'Invalid identity option';
  end if;
  if not public.valid_avatar_config(p_avatar_config) then
    raise exception 'Avatar creator selections are not valid Compound options';
  end if;
  if (v_title is not null and char_length(v_title) > 40)
     or (v_quote is not null and char_length(v_quote) > 120) then
    raise exception 'Title or quote is too long';
  end if;

  perform public.ensure_member_identities(v_group);
  select * into v_old from public.member_identities
   where group_id = v_group and user_id = p_user for update;
  begin
    update public.member_identities
       set jersey_number = p_jersey_number,
           accent_color = p_accent_color,
           avatar_icon = p_avatar_icon,
           avatar_pattern = p_avatar_pattern,
           display_title = v_title,
           quote = v_quote,
           avatar_path = case when coalesce(p_reset_avatar, false)
                              then null else avatar_path end,
           avatar_config = p_avatar_config,
           updated_at = now()
     where group_id = v_group and user_id = p_user;
  exception when unique_violation then
    raise exception 'Jersey #% is already taken in The Compound',
      p_jersey_number;
  end;

  insert into public.admin_audit_log
    (group_id, admin_id, target_user_id, action, details)
  values (v_group, auth.uid(), p_user, 'identity_correction',
    jsonb_build_object(
      'reason', trim(p_reason),
      'reset_avatar', coalesce(p_reset_avatar, false),
      'old', jsonb_build_object(
        'jersey_number', v_old.jersey_number,
        'accent_color', v_old.accent_color,
        'avatar_icon', v_old.avatar_icon,
        'avatar_pattern', v_old.avatar_pattern,
        'display_title', v_old.display_title,
        'quote', v_old.quote,
        'avatar_path', v_old.avatar_path,
        'avatar_config', v_old.avatar_config),
      'new', jsonb_build_object(
        'jersey_number', p_jersey_number,
        'accent_color', p_accent_color,
        'avatar_icon', p_avatar_icon,
        'avatar_pattern', p_avatar_pattern,
        'display_title', v_title,
        'quote', v_quote,
        'avatar_config', p_avatar_config)));
  return jsonb_build_object(
    'members', public.identity_rows(v_group),
    'ladder', public.rank_ladder_json(),
    'removed_avatar_path', case when coalesce(p_reset_avatar, false)
                                then v_old.avatar_path else null end);
end;
$$;
drop function if exists public.admin_update_identity(
  uuid, integer, text, text, text, text, text, boolean, text);
revoke all on function public.admin_update_identity(
  uuid, integer, text, text, text, text, text, boolean, jsonb, text)
  from public, anon;
grant execute on function public.admin_update_identity(
  uuid, integer, text, text, text, text, text, boolean, jsonb, text)
  to authenticated;

-- ------------------------------------------------------------
-- Photo avatar storage: private bucket + object policies.
-- Path: <group_id>/<user_id>/avatar-<timestamp>.<ext>
-- ------------------------------------------------------------
insert into storage.buckets
  (id, name, public, file_size_limit, allowed_mime_types)
values ('compound-avatars', 'compound-avatars', false, 2097152,
        array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = 2097152,
      allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists compound_avatars_select on storage.objects;
create policy compound_avatars_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'compound-avatars'
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/avatar-[A-Za-z0-9._-]+$'
    and public.is_group_member((storage.foldername(name))[1]::uuid)
  );
drop policy if exists compound_avatars_insert on storage.objects;
create policy compound_avatars_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'compound-avatars'
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/avatar-[A-Za-z0-9._-]+$'
    and (storage.foldername(name))[2]::uuid = auth.uid()
    and public.is_group_member((storage.foldername(name))[1]::uuid)
  );
drop policy if exists compound_avatars_update on storage.objects;
create policy compound_avatars_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'compound-avatars'
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/avatar-[A-Za-z0-9._-]+$'
    and (storage.foldername(name))[2]::uuid = auth.uid()
  )
  with check (
    bucket_id = 'compound-avatars'
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/avatar-[A-Za-z0-9._-]+$'
    and (storage.foldername(name))[2]::uuid = auth.uid()
    and public.is_group_member((storage.foldername(name))[1]::uuid)
  );
drop policy if exists compound_avatars_delete on storage.objects;
create policy compound_avatars_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'compound-avatars'
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/avatar-[A-Za-z0-9._-]+$'
    and ((storage.foldername(name))[2]::uuid = auth.uid()
         or public.is_founding_admin(
              (storage.foldername(name))[1]::uuid, auth.uid()))
  );

-- The avatar-delete policy above calls is_founding_admin(uuid,uuid)
-- as the querying role; authenticated needs EXECUTE (see exchange.sql).
grant execute on function public.is_founding_admin(uuid, uuid)
  to authenticated;

-- ============================================================
-- End of Member Identity + Promotion Ladder.
-- Deploy frontend ?v=14 after run.
-- ============================================================
