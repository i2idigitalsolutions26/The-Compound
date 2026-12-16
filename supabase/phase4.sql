-- ============================================================
-- THE COMPOUND — Phase 4 (Business + Live)
-- Run AFTER schema.sql + phase2.sql + phase3.sql + phase3b.sql
-- + phase3c.sql. Safe to re-run (idempotent).
--
-- Reuses the Phase 1 skeleton tables (never written to before
-- this phase): business_projects, business_milestones,
-- live_events, live_event_attendees. business_members stays
-- unused for now (ventures are owner-run, brotherhood-visible).
-- New columns: business_projects.category / website_url,
-- live_events.platform.
--
-- Ground rules enforced here:
--  * Milestone completion points (business_milestone, 25) are
--    awarded ONLY by complete_milestone() through the Phase 2
--    award_points() helper — duplicate-proof via the ledger's
--    unique (user, activity, source) index. Clients lose direct
--    UPDATE on business_milestones so completed_at cannot be
--    set around the RPC.
--  * Live events are created through create_live_event() so the
--    feed entry posts atomically; RSVPs go through
--    rsvp_live_event() so the "changeable until it ends" rule
--    holds server-side. No points for Live — none in the
--    scoring spec, none invented.
--  * Stream URLs must be https (DB check + RPC validation).
--    Embeds are built client-side from a host whitelist
--    (youtube.com / youtu.be / twitch.tv); arbitrary URLs are
--    never iframed.
--  * No Realtime, no new external APIs or keys.
-- ============================================================

-- ------------------------------------------------------------
-- 1. COLUMNS + INDEXES
-- ------------------------------------------------------------
alter table public.business_projects
  add column if not exists category text,
  add column if not exists website_url text;

alter table public.live_events
  add column if not exists platform text not null default 'other';

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'live_events_platform_check') then
    alter table public.live_events add constraint live_events_platform_check
      check (platform in ('youtube','twitch','other'));
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'live_events_url_https_check') then
    alter table public.live_events add constraint live_events_url_https_check
      check (event_url is null or event_url like 'https://%');
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'business_projects_website_https_check') then
    alter table public.business_projects
      add constraint business_projects_website_https_check
      check (website_url is null or website_url like 'https://%');
  end if;
end $$;

create index if not exists idx_business_projects_group
  on public.business_projects(group_id, status, created_at desc);
create index if not exists idx_business_milestones_business
  on public.business_milestones(business_id, created_at asc);
create index if not exists idx_live_events_group_start
  on public.live_events(group_id, starts_at asc);

-- ------------------------------------------------------------
-- 2. RLS + GRANTS
-- Phase 1 policies already cover these tables; re-assert the
-- ones Phase 4 depends on and tighten milestone/RSVP writes.
-- ------------------------------------------------------------
alter table public.business_projects enable row level security;
alter table public.business_milestones enable row level security;
alter table public.live_events enable row level security;
alter table public.live_event_attendees enable row level security;

-- Ventures: brotherhood-visible (shared), owner writes.
drop policy if exists business_select on public.business_projects;
create policy business_select on public.business_projects for select
  using (owner_id = auth.uid()
         or (shared and public.is_group_member(group_id)));
drop policy if exists business_write on public.business_projects;
create policy business_write on public.business_projects for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid() and public.is_group_member(group_id));

-- Milestones: group reads; owner inserts/deletes directly, but
-- UPDATE (completion) is RPC-only so points + feed stay atomic.
drop policy if exists milestones_select on public.business_milestones;
create policy milestones_select on public.business_milestones for select
  using (exists (select 1 from public.business_projects b
                 where b.id = business_id
                   and (b.owner_id = auth.uid()
                        or (b.shared and public.is_group_member(b.group_id)))));
drop policy if exists milestones_write on public.business_milestones;
drop policy if exists milestones_insert on public.business_milestones;
create policy milestones_insert on public.business_milestones for insert
  with check (exists (select 1 from public.business_projects b
                      where b.id = business_id and b.owner_id = auth.uid()));
drop policy if exists milestones_delete on public.business_milestones;
create policy milestones_delete on public.business_milestones for delete
  using (exists (select 1 from public.business_projects b
                 where b.id = business_id and b.owner_id = auth.uid()));
revoke update on public.business_milestones from authenticated;

-- Live events: members read; host edits/cancels own directly
-- (creation goes through the RPC for the feed entry).
drop policy if exists live_events_select on public.live_events;
create policy live_events_select on public.live_events for select
  using (public.is_group_member(group_id));
drop policy if exists live_events_write on public.live_events;
drop policy if exists live_events_update on public.live_events;
create policy live_events_update on public.live_events for update
  using (host_id = auth.uid())
  with check (host_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists live_events_delete on public.live_events;
create policy live_events_delete on public.live_events for delete
  using (host_id = auth.uid());
revoke insert on public.live_events from authenticated;

-- RSVPs: members read; writes RPC-only (end-time rule).
drop policy if exists live_attendees_select on public.live_event_attendees;
create policy live_attendees_select on public.live_event_attendees for select
  using (exists (select 1 from public.live_events e
                 where e.id = event_id and public.is_group_member(e.group_id)));
drop policy if exists live_attendees_write on public.live_event_attendees;
revoke insert, update, delete on public.live_event_attendees from authenticated;

-- Base privileges (RLS filters; grants allow). Phase 1 §14
-- already granted all-table access; re-assert narrowly, keeping
-- the revokes above intact by ordering.
grant select, insert, update, delete on public.business_projects to authenticated;
grant select, insert, delete on public.business_milestones to authenticated;
grant select, update, delete on public.live_events to authenticated;
grant select on public.live_event_attendees to authenticated;

-- ------------------------------------------------------------
-- 3. BUSINESS RPCs
-- ------------------------------------------------------------

-- Complete a milestone: owner-only, once. Awards
-- business_milestone points (25) via award_points — the ledger
-- unique index makes a second award for the same milestone
-- impossible even after a reopen. Posts to the feed and keeps
-- the venture's progress_percent in sync.
create or replace function public.complete_milestone(p_milestone_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ms public.business_milestones%rowtype;
  v_biz public.business_projects%rowtype;
  v_points integer;
  v_name text;
  v_done integer;
  v_total integer;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;

  select * into v_ms from public.business_milestones
   where id = p_milestone_id for update;
  if not found then
    raise exception 'Milestone not found';
  end if;
  select * into v_biz from public.business_projects
   where id = v_ms.business_id;
  if v_biz.owner_id <> auth.uid() then
    raise exception 'Only the venture owner can complete its milestones';
  end if;
  if v_ms.completed_at is not null then
    return jsonb_build_object('already', true, 'points', 0,
      'message', 'Milestone already completed.');
  end if;

  update public.business_milestones
     set completed_at = now(), completed_by = auth.uid()
   where id = p_milestone_id;

  v_points := public.award_points(
    v_biz.group_id, auth.uid(), 'business_milestone',
    'business_milestones', p_milestone_id,
    v_biz.name || ' — ' || v_ms.title);

  select count(*) filter (where completed_at is not null), count(*)
    into v_done, v_total
    from public.business_milestones where business_id = v_biz.id;
  update public.business_projects
     set progress_percent = case when v_total = 0 then 0
                                 else round(100.0 * v_done / v_total)::integer end,
         updated_at = now()
   where id = v_biz.id;

  select display_name into v_name from public.profiles where id = auth.uid();
  perform public.post_activity(
    v_biz.group_id, auth.uid(), 'business_milestone',
    'business_milestones', p_milestone_id,
    coalesce(v_name, 'A founder') || ' hit a milestone — ' || v_ms.title,
    v_biz.name || ' · ' || v_done || '/' || v_total || ' milestones'
      || case when v_points > 0 then ' · +' || v_points || ' points' else '' end);

  return jsonb_build_object('already', false, 'points', v_points,
    'done', v_done, 'total', v_total);
end;
$$;

-- Reopen a milestone (owner-only). Points already banked stay
-- banked — the ledger is permanent — and re-completing cannot
-- award twice. No feed entry for a reopen.
create or replace function public.reopen_milestone(p_milestone_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ms public.business_milestones%rowtype;
  v_biz public.business_projects%rowtype;
  v_done integer;
  v_total integer;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  select * into v_ms from public.business_milestones
   where id = p_milestone_id for update;
  if not found then
    raise exception 'Milestone not found';
  end if;
  select * into v_biz from public.business_projects
   where id = v_ms.business_id;
  if v_biz.owner_id <> auth.uid() then
    raise exception 'Only the venture owner can reopen its milestones';
  end if;

  update public.business_milestones
     set completed_at = null, completed_by = null
   where id = p_milestone_id;

  select count(*) filter (where completed_at is not null), count(*)
    into v_done, v_total
    from public.business_milestones where business_id = v_biz.id;
  update public.business_projects
     set progress_percent = case when v_total = 0 then 0
                                 else round(100.0 * v_done / v_total)::integer end,
         updated_at = now()
   where id = v_biz.id;

  return jsonb_build_object('done', v_done, 'total', v_total);
end;
$$;

-- ------------------------------------------------------------
-- 4. LIVE RPCs
-- ------------------------------------------------------------

-- Create a live event + feed entry atomically. The stream runs
-- on the platform (YouTube/Twitch/other); The Compound holds
-- the schedule, RSVPs, and the screen. No points.
create or replace function public.create_live_event(
  p_title text,
  p_description text,
  p_starts_at timestamptz,
  p_platform text,
  p_event_url text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_event public.live_events%rowtype;
  v_name text;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if coalesce(trim(p_title), '') = '' then
    raise exception 'Give the event a title';
  end if;
  if p_starts_at is null then
    raise exception 'Pick a start date and time';
  end if;
  if p_platform not in ('youtube','twitch','other') then
    raise exception 'Unknown platform: %', p_platform;
  end if;
  if p_event_url is not null and p_event_url !~ '^https://' then
    raise exception 'Stream link must start with https://';
  end if;

  select group_id into v_group
    from public.group_members
   where user_id = auth.uid()
   order by joined_at asc
   limit 1;
  if v_group is null then
    raise exception 'Not a member of The Compound';
  end if;

  insert into public.live_events
    (group_id, host_id, title, description, starts_at, platform,
     event_url, status)
  values
    (v_group, auth.uid(), trim(p_title),
     nullif(trim(coalesce(p_description, '')), ''),
     p_starts_at, p_platform,
     nullif(trim(coalesce(p_event_url, '')), ''), 'scheduled')
  returning * into v_event;

  -- Host is in by default.
  insert into public.live_event_attendees (event_id, user_id, rsvp)
  values (v_event.id, auth.uid(), 'going')
  on conflict (event_id, user_id) do update set rsvp = 'going';

  select display_name into v_name from public.profiles where id = auth.uid();
  perform public.post_activity(
    v_group, auth.uid(), 'live_event', 'live_events', v_event.id,
    coalesce(v_name, 'A founder') || ' scheduled a live — ' || v_event.title,
    to_char(v_event.starts_at at time zone 'America/New_York',
            'Mon DD, YYYY · FMHH12:MI AM') || ' ET · ' ||
    case v_event.platform
      when 'youtube' then 'YouTube'
      when 'twitch' then 'Twitch'
      else 'Live' end);

  return jsonb_build_object('id', v_event.id, 'title', v_event.title,
    'starts_at', v_event.starts_at);
end;
$$;

-- RSVP Going / Can't Make It. Changeable until the event ends
-- (ends_at if set, otherwise starts_at + 3 hours, matching the
-- client's LIVE window). Cancelled events take no RSVPs.
create or replace function public.rsvp_live_event(
  p_event_id uuid,
  p_rsvp text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_event public.live_events%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if p_rsvp not in ('going','declined') then
    raise exception 'RSVP must be going or declined';
  end if;

  select * into v_event from public.live_events where id = p_event_id;
  if not found then
    raise exception 'Event not found';
  end if;
  if not public.is_group_member(v_event.group_id) then
    raise exception 'Not a member of this group';
  end if;
  if v_event.status = 'cancelled' then
    raise exception 'This event was cancelled';
  end if;
  if now() > coalesce(v_event.ends_at, v_event.starts_at + interval '3 hours') then
    raise exception 'This event has ended — RSVPs are closed';
  end if;

  insert into public.live_event_attendees (event_id, user_id, rsvp)
  values (p_event_id, auth.uid(), p_rsvp)
  on conflict (event_id, user_id) do update set rsvp = excluded.rsvp;

  return jsonb_build_object('event_id', p_event_id, 'rsvp', p_rsvp);
end;
$$;

revoke all on function public.complete_milestone(uuid) from public, anon;
revoke all on function public.reopen_milestone(uuid) from public, anon;
revoke all on function public.create_live_event(text, text, timestamptz, text, text) from public, anon;
revoke all on function public.rsvp_live_event(uuid, text) from public, anon;
grant execute on function public.complete_milestone(uuid) to authenticated;
grant execute on function public.reopen_milestone(uuid) to authenticated;
grant execute on function public.create_live_event(text, text, timestamptz, text, text) to authenticated;
grant execute on function public.rsvp_live_event(uuid, text) to authenticated;

-- ============================================================
-- End of Phase 4. Business + Live are in.
-- Deploy the frontend (assets cache-busted ?v=8) after running.
-- ============================================================
