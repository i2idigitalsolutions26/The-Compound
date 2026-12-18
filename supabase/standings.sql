-- ============================================================
-- THE COMPOUND — Integrated Stock Market Standings
-- Run AFTER exchange.sql. Idempotent.
--
-- One Overall Compound Score per member, computed server-side:
--   Overall = PointsScore*wP + StockScore*wS + ConsistencyScore*wC
--   defaults wP=0.50, wS=0.30, wC=0.20 (admin-adjustable, audited;
--   weights must sum to 1).
--
-- Normalization (each category 0-100, documented in README/UI):
--   Points:      100 * ln(1 + lifetime_earned) / ln(1 + cap),
--                cap default 500. Lifetime earned = positive
--                point_ledger awards excluding admin_adjustment.
--                Redemptions are negative ledger rows and NEVER
--                reduce lifetime earned, so redeeming cannot lower
--                the score. Log curve: early points matter most,
--                accumulation cannot dominate forever.
--   Stock:       clamp(50 + return_percent * (50 / band), 0, 100),
--                band default 20 (so -20% -> 0, 0% -> 50,
--                +20% -> 100). Return % is on EFFECTIVE capital
--                (starting + redeemed + admin cash), holdings at
--                latest cached quotes (market_data_cache — no
--                Twelve Data credits spent by standings). Because
--                redeemed/admin cash raises the denominator as
--                much as the numerator, depositing virtual cash
--                cannot inflate the return.
--   Consistency: active days in the trailing 28 days
--                (America/New_York) / target, capped at 100.
--                An active day = a date with at least one of:
--                workout check-in, goal completion, Scripture
--                completion, Game Day prediction, completed
--                business milestone. Existing records only —
--                nothing invented. Target default 20 of 28 days
--                (~5 days/week), prorated for members who joined
--                inside the window so new founders are not
--                penalized for days before they arrived.
--
-- Privacy: standings expose scores, ranks, lifetime points,
-- return %, portfolio value (existing brotherhood totals-only
-- comparison), and active-day counts. Holdings and cash detail
-- stay private. Members cannot edit scores: computed by RPC
-- only; settings/snapshots are RPC-write-only.
-- ============================================================

create table if not exists public.standings_settings (
  group_id uuid primary key references public.groups(id) on delete cascade,
  weight_points numeric(5,4) not null default 0.50
    check (weight_points >= 0 and weight_points <= 1),
  weight_stock numeric(5,4) not null default 0.30
    check (weight_stock >= 0 and weight_stock <= 1),
  weight_consistency numeric(5,4) not null default 0.20
    check (weight_consistency >= 0 and weight_consistency <= 1),
  points_cap integer not null default 500 check (points_cap > 0),
  stock_band_percent numeric(6,2) not null default 20
    check (stock_band_percent > 0),
  consistency_window_days integer not null default 28
    check (consistency_window_days between 7 and 90),
  consistency_target_days integer not null default 20
    check (consistency_target_days > 0),
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  check (abs(weight_points + weight_stock + weight_consistency - 1) < 0.0001)
);

create table if not exists public.standings_snapshots (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  snapshot_date date not null,
  rank integer not null check (rank > 0),
  overall_score numeric(6,2) not null,
  points_score numeric(6,2) not null,
  stock_score numeric(6,2) not null,
  consistency_score numeric(6,2) not null,
  lifetime_points integer not null default 0,
  return_percent numeric(10,2) not null default 0,
  portfolio_value numeric(14,2) not null default 0,
  active_days integer not null default 0,
  weights jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (group_id, user_id, snapshot_date)
);
create index if not exists idx_standings_snap_group_date
  on public.standings_snapshots(group_id, snapshot_date desc, rank);

alter table public.standings_settings enable row level security;
alter table public.standings_snapshots enable row level security;
drop policy if exists standings_settings_select on public.standings_settings;
create policy standings_settings_select on public.standings_settings
  for select using (public.is_group_member(group_id));
drop policy if exists standings_snapshots_select on public.standings_snapshots;
create policy standings_snapshots_select on public.standings_snapshots
  for select using (public.is_group_member(group_id));
grant select on public.standings_settings to authenticated;
grant select on public.standings_snapshots to authenticated;
-- No direct insert/update/delete grants: RPC-only writes.

-- Seed default settings for every existing group.
insert into public.standings_settings (group_id)
select id from public.groups
on conflict (group_id) do nothing;

-- ------------------------------------------------------------
-- Core computation (internal; caller checks membership).
-- Returns one row per member with inputs + normalized scores.
-- ------------------------------------------------------------
create or replace function public.compute_standings(p_group uuid)
returns table (
  user_id uuid,
  display_name text,
  avatar_url text,
  lifetime_points integer,
  points_score numeric,
  return_percent numeric,
  portfolio_value numeric,
  stock_score numeric,
  active_days integer,
  consistency_target integer,
  consistency_score numeric,
  overall_score numeric,
  rank integer
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_s public.standings_settings%rowtype;
  v_today date := (now() at time zone 'America/New_York')::date;
begin
  select * into v_s from public.standings_settings where group_id = p_group;
  if not found then
    v_s.weight_points := 0.50; v_s.weight_stock := 0.30;
    v_s.weight_consistency := 0.20; v_s.points_cap := 500;
    v_s.stock_band_percent := 20; v_s.consistency_window_days := 28;
    v_s.consistency_target_days := 20;
  end if;

  return query
  with members as (
    select gm.user_id, gm.joined_at,
           coalesce(pr.display_name, 'Founder') as display_name,
           pr.avatar_url
      from public.group_members gm
      left join public.profiles pr on pr.id = gm.user_id
     where gm.group_id = p_group
  ),
  pts as (
    select m.user_id,
           coalesce(sum(pl.points) filter (
             where pl.points > 0
               and pl.activity_type <> 'admin_adjustment'), 0)::integer
             as lifetime
      from members m
      left join public.point_ledger pl
        on pl.group_id = p_group and pl.user_id = m.user_id
     group by m.user_id
  ),
  pf as (
    select m.user_id,
           coalesce(p.cash_balance, 2000.00)
             + coalesce(sum(h.shares * c.price), 0) as total_value,
           coalesce(p.starting_capital, 2000.00)
             + coalesce(p.redeemed_cash_total, 0)
             + coalesce(p.admin_cash_adjustment_total, 0)
             as effective_capital
      from members m
      left join public.portfolios p on p.user_id = m.user_id
      left join public.portfolio_holdings h on h.portfolio_id = p.id
      left join public.market_data_cache c on c.symbol = h.symbol
     group by m.user_id, p.cash_balance, p.starting_capital,
              p.redeemed_cash_total, p.admin_cash_adjustment_total
  ),
  activity_days as (
    select user_id, workout_date as d from public.workout_checkins
     where group_id = p_group
    union
    select user_id, completed_on from public.goal_completions
     where user_id in (select user_id from members)
    union
    select user_id, completed_on from public.scripture_completions
     where user_id in (select user_id from members)
    union
    select user_id,
           (created_at at time zone 'America/New_York')::date
      from public.predictions where group_id = p_group
    union
    select bp.owner_id,
           (bm.completed_at at time zone 'America/New_York')::date
      from public.business_milestones bm
      join public.business_projects bp on bp.id = bm.business_id
     where bp.group_id = p_group and bm.completed_at is not null
  ),
  cons as (
    select m.user_id,
           count(ad.d) filter (
             where ad.d > v_today - v_s.consistency_window_days
               and ad.d <= v_today)::integer as active_days,
           greatest(1, ceil(
             least(v_s.consistency_window_days,
                   greatest(1, v_today
                     - (m.joined_at at time zone 'America/New_York')::date
                     + 1))::numeric
             * v_s.consistency_target_days
             / v_s.consistency_window_days))::integer as target_days
      from members m
      left join activity_days ad on ad.user_id = m.user_id
     group by m.user_id, m.joined_at
  ),
  scored as (
    select m.user_id, m.display_name, m.avatar_url,
           pts.lifetime,
           round(least(100, (100 * ln(1 + pts.lifetime)
                              / ln(1 + v_s.points_cap))::numeric), 2) as p_score,
           case when pf.effective_capital > 0
                then round((pf.total_value / pf.effective_capital - 1)
                           * 100, 2)
                else 0 end as ret_pct,
           round(pf.total_value, 2) as total_value,
           cons.active_days, cons.target_days
      from members m
      join pts on pts.user_id = m.user_id
      join pf on pf.user_id = m.user_id
      join cons on cons.user_id = m.user_id
  ),
  final as (
    select s.*,
           round(least(100, greatest(0,
             50 + s.ret_pct * (50 / v_s.stock_band_percent))), 2)
             as s_score,
           round(least(100,
             100.0 * s.active_days / s.target_days), 2) as c_score
      from scored s
  )
  select f.user_id, f.display_name, f.avatar_url, f.lifetime,
         f.p_score, f.ret_pct, f.total_value, f.s_score,
         f.active_days, f.target_days, f.c_score,
         round(f.p_score * v_s.weight_points
             + f.s_score * v_s.weight_stock
             + f.c_score * v_s.weight_consistency, 2),
         rank() over (order by
           round(f.p_score * v_s.weight_points
               + f.s_score * v_s.weight_stock
               + f.c_score * v_s.weight_consistency, 2) desc,
           f.lifetime desc)::integer
    from final f
   order by 12 desc, f.lifetime desc;
end;
$$;
revoke all on function public.compute_standings(uuid)
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- Public standings: scores + movement vs previous snapshot day.
-- ------------------------------------------------------------
create or replace function public.compound_standings(p_group uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_s public.standings_settings%rowtype;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_prev_date date;
begin
  if auth.uid() is null or not public.is_group_member(p_group) then
    raise exception 'Not a member of this group';
  end if;
  select * into v_s from public.standings_settings where group_id = p_group;
  select max(snapshot_date) into v_prev_date
    from public.standings_snapshots
   where group_id = p_group and snapshot_date < v_today;

  return jsonb_build_object(
    'weights', jsonb_build_object(
      'points', coalesce(v_s.weight_points, 0.50),
      'stock', coalesce(v_s.weight_stock, 0.30),
      'consistency', coalesce(v_s.weight_consistency, 0.20)),
    'points_cap', coalesce(v_s.points_cap, 500),
    'stock_band_percent', coalesce(v_s.stock_band_percent, 20),
    'consistency_window_days', coalesce(v_s.consistency_window_days, 28),
    'consistency_target_days', coalesce(v_s.consistency_target_days, 20),
    'previous_snapshot_date', v_prev_date,
    'members', coalesce((
      select jsonb_agg(row_to_json(x) order by x.rank)
        from (
          select cs.*,
                 prev.rank as previous_rank,
                 case when prev.rank is null then null
                      else prev.rank - cs.rank end as rank_movement,
                 prev.overall_score as previous_overall_score
            from public.compute_standings(p_group) cs
            left join public.standings_snapshots prev
              on prev.group_id = p_group and prev.user_id = cs.user_id
             and prev.snapshot_date = v_prev_date
        ) x), '[]'::jsonb));
end;
$$;
revoke all on function public.compound_standings(uuid) from public, anon;
grant execute on function public.compound_standings(uuid) to authenticated;

-- ------------------------------------------------------------
-- Daily snapshot (idempotent per ET day). Called on Standings /
-- Dashboard load; first caller of the day records it, later
-- calls same day are no-ops so history is stable.
-- ------------------------------------------------------------
create or replace function public.record_standings_snapshot()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_s public.standings_settings%rowtype;
  v_inserted integer;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;
  insert into public.standings_settings (group_id) values (v_group)
  on conflict (group_id) do nothing;
  select * into v_s from public.standings_settings where group_id = v_group;

  insert into public.standings_snapshots
    (group_id, user_id, snapshot_date, rank, overall_score,
     points_score, stock_score, consistency_score, lifetime_points,
     return_percent, portfolio_value, active_days, weights)
  select v_group, cs.user_id, v_today, cs.rank, cs.overall_score,
         cs.points_score, cs.stock_score, cs.consistency_score,
         cs.lifetime_points, cs.return_percent, cs.portfolio_value,
         cs.active_days,
         jsonb_build_object('points', v_s.weight_points,
                            'stock', v_s.weight_stock,
                            'consistency', v_s.weight_consistency)
    from public.compute_standings(v_group) cs
  on conflict (group_id, user_id, snapshot_date) do nothing;
  get diagnostics v_inserted = row_count;
  return jsonb_build_object('snapshot_date', v_today,
                            'recorded', v_inserted);
end;
$$;
revoke all on function public.record_standings_snapshot() from public, anon;
grant execute on function public.record_standings_snapshot() to authenticated;

-- ------------------------------------------------------------
-- Admin: standings + inputs + history + unusual-change flags.
-- Flag = overall moved >= 15 points vs previous snapshot day.
-- ------------------------------------------------------------
create or replace function public.standings_admin_overview()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_group uuid;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_prev_date date;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null
     or not public.is_founding_admin(v_group, auth.uid()) then
    raise exception 'Founding admin only';
  end if;
  select max(snapshot_date) into v_prev_date
    from public.standings_snapshots
   where group_id = v_group and snapshot_date < v_today;

  return jsonb_build_object(
    'settings', (select row_to_json(s) from public.standings_settings s
                  where s.group_id = v_group),
    'previous_snapshot_date', v_prev_date,
    'members', coalesce((
      select jsonb_agg(row_to_json(x) order by x.rank)
        from (
          select cs.*,
                 prev.rank as previous_rank,
                 prev.overall_score as previous_overall_score,
                 case when prev.overall_score is null then null
                      else round(cs.overall_score - prev.overall_score, 2)
                 end as overall_change,
                 (prev.overall_score is not null
                  and abs(cs.overall_score - prev.overall_score) >= 15)
                   as unusual_change
            from public.compute_standings(v_group) cs
            left join public.standings_snapshots prev
              on prev.group_id = v_group and prev.user_id = cs.user_id
             and prev.snapshot_date = v_prev_date
        ) x), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(row_to_json(h) order by h.snapshot_date desc, h.rank)
        from (
          select ss.snapshot_date, ss.rank, ss.overall_score,
                 ss.points_score, ss.stock_score, ss.consistency_score,
                 coalesce(pr.display_name, 'Founder') as display_name
            from public.standings_snapshots ss
            left join public.profiles pr on pr.id = ss.user_id
           where ss.group_id = v_group
           order by ss.snapshot_date desc, ss.rank
           limit 90
        ) h), '[]'::jsonb),
    'audit_log', coalesce((
      select jsonb_agg(row_to_json(a) order by a.created_at desc)
        from (
          select action, details, created_at, admin_id, target_user_id
            from public.admin_audit_log
           where group_id = v_group
             and action in ('standings_weights', 'exchange_adjustment',
                            'trading_suspension')
           order by created_at desc limit 30
        ) a), '[]'::jsonb));
end;
$$;
revoke all on function public.standings_admin_overview() from public, anon;
grant execute on function public.standings_admin_overview() to authenticated;

-- ------------------------------------------------------------
-- Admin: adjust weights/caps with required reason + audit entry.
-- ------------------------------------------------------------
create or replace function public.admin_set_standings_settings(
  p_weight_points numeric,
  p_weight_stock numeric,
  p_weight_consistency numeric,
  p_points_cap integer,
  p_stock_band_percent numeric,
  p_consistency_target_days integer,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_old public.standings_settings%rowtype;
  v_new public.standings_settings%rowtype;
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
  if abs(p_weight_points + p_weight_stock + p_weight_consistency - 1)
       > 0.0001 then
    raise exception 'Weights must sum to 1 (got %)',
      p_weight_points + p_weight_stock + p_weight_consistency;
  end if;
  if p_points_cap <= 0 or p_stock_band_percent <= 0
     or p_consistency_target_days <= 0 then
    raise exception 'Caps, band, and target must be positive';
  end if;

  insert into public.standings_settings (group_id) values (v_group)
  on conflict (group_id) do nothing;
  select * into v_old from public.standings_settings
   where group_id = v_group for update;

  update public.standings_settings
     set weight_points = p_weight_points,
         weight_stock = p_weight_stock,
         weight_consistency = p_weight_consistency,
         points_cap = p_points_cap,
         stock_band_percent = p_stock_band_percent,
         consistency_target_days = p_consistency_target_days,
         updated_by = auth.uid(), updated_at = now()
   where group_id = v_group
   returning * into v_new;

  insert into public.admin_audit_log
    (group_id, admin_id, target_user_id, action, details)
  values (v_group, auth.uid(), null, 'standings_weights',
    jsonb_build_object(
      'reason', trim(p_reason),
      'old', jsonb_build_object(
        'weight_points', v_old.weight_points,
        'weight_stock', v_old.weight_stock,
        'weight_consistency', v_old.weight_consistency,
        'points_cap', v_old.points_cap,
        'stock_band_percent', v_old.stock_band_percent,
        'consistency_target_days', v_old.consistency_target_days),
      'new', jsonb_build_object(
        'weight_points', v_new.weight_points,
        'weight_stock', v_new.weight_stock,
        'weight_consistency', v_new.weight_consistency,
        'points_cap', v_new.points_cap,
        'stock_band_percent', v_new.stock_band_percent,
        'consistency_target_days', v_new.consistency_target_days)));

  return jsonb_build_object('settings', row_to_json(v_new));
end;
$$;
revoke all on function public.admin_set_standings_settings(
  numeric, numeric, numeric, integer, numeric, integer, text)
  from public, anon;
grant execute on function public.admin_set_standings_settings(
  numeric, numeric, numeric, integer, numeric, integer, text)
  to authenticated;

-- Backfill: today's snapshot for every group (first history row).
-- Runs as migration owner; same idempotent shape as the RPC.
do $$
declare
  v_group uuid;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_s public.standings_settings%rowtype;
begin
  for v_group in select id from public.groups loop
    insert into public.standings_settings (group_id) values (v_group)
    on conflict (group_id) do nothing;
    select * into v_s from public.standings_settings
     where group_id = v_group;
    insert into public.standings_snapshots
      (group_id, user_id, snapshot_date, rank, overall_score,
       points_score, stock_score, consistency_score, lifetime_points,
       return_percent, portfolio_value, active_days, weights)
    select v_group, cs.user_id, v_today, cs.rank, cs.overall_score,
           cs.points_score, cs.stock_score, cs.consistency_score,
           cs.lifetime_points, cs.return_percent, cs.portfolio_value,
           cs.active_days,
           jsonb_build_object('points', v_s.weight_points,
                              'stock', v_s.weight_stock,
                              'consistency', v_s.weight_consistency)
      from public.compute_standings(v_group) cs
    on conflict (group_id, user_id, snapshot_date) do nothing;
  end loop;
end $$;

-- ============================================================
-- End of Integrated Standings. Deploy frontend ?v=12 after run.
-- ============================================================
