-- ============================================================
-- THE COMPOUND — Phase 3b (Market graph + Stocks to Watch)
-- Portfolio snapshots for the investments graph, and the
-- shared daily "Stocks to Watch" scan cache.
-- Run AFTER supabase/schema.sql, phase2.sql, phase3.sql.
-- Safe to re-run (idempotent).
--
-- Ground rules enforced here:
--  * Snapshot and watch-scan writes happen ONLY through the
--    security-definer functions below. Clients can read their
--    own snapshots and their group's daily scan; they cannot
--    insert, update, or delete either table directly.
--  * Snapshots are throttled server-side (max one per hour,
--    unless none exists today or a trade just completed).
--  * The daily scan is first-writer-wins per group per day
--    (America/New_York), so three founders share ONE Twelve
--    Data batch request per day instead of burning the free
--    tier's ~8 credits/minute three times over.
--
-- Honest trust limits (three founders, Phase 5 hardening):
--  * Snapshot totals and scan prices come from the client's
--    quote fetch, like trade prices in Phase 3. The RPCs
--    validate shape/sanity/throttling server-side but cannot
--    re-price without a server-side market-data call.
--  * "Stocks to Watch" is a transparent data-driven movers
--    list for research and paper trading. It is NOT financial
--    advice and promises no returns. That labeling lives in
--    the UI; nothing in this file scores or rewards following it.
-- ============================================================

-- ------------------------------------------------------------
-- 1. PORTFOLIO SNAPSHOTS (investments graph)
-- ------------------------------------------------------------
create table if not exists public.portfolio_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  total_value numeric(14,2) not null check (total_value >= 0),
  cash numeric(14,2) not null check (cash >= 0),
  holdings_value numeric(14,2) not null check (holdings_value >= 0),
  return_percent numeric(10,4) not null default 0,
  captured_at timestamptz not null default now()
);
create index if not exists idx_snapshots_user_time
  on public.portfolio_snapshots(user_id, captured_at desc);
alter table public.portfolio_snapshots enable row level security;
drop policy if exists portfolio_snapshots_select on public.portfolio_snapshots;
create policy portfolio_snapshots_select on public.portfolio_snapshots
  for select using (user_id = auth.uid());
-- No client insert/update/delete: record_portfolio_snapshot() only.
-- Snapshots are private, like holdings detail.

-- ------------------------------------------------------------
-- 2. DAILY STOCKS-TO-WATCH SCAN CACHE (shared per group/day)
-- ------------------------------------------------------------
create table if not exists public.market_watch_daily (
  scan_date date not null,  -- America/New_York calendar day
  group_id uuid not null references public.groups(id) on delete cascade,
  symbol text not null,
  company_name text,
  price numeric(14,4) not null check (price > 0),
  change_percent numeric(10,4),
  score numeric(10,4) not null default 0,
  reason text not null default '',
  provider text not null default 'Twelve Data',
  as_of timestamptz,
  created_at timestamptz not null default now(),
  primary key (scan_date, group_id, symbol)
);
create index if not exists idx_watch_daily_group_date
  on public.market_watch_daily(group_id, scan_date desc, score desc);
alter table public.market_watch_daily enable row level security;
drop policy if exists market_watch_daily_select on public.market_watch_daily;
create policy market_watch_daily_select on public.market_watch_daily
  for select using (public.is_group_member(group_id));
-- No client insert/update/delete: upsert_market_watch() only.

-- ------------------------------------------------------------
-- 3. RECORD A PORTFOLIO SNAPSHOT (throttled, validated)
--    p_force is for the moment right after a trade completes,
--    when the value legitimately changed inside the hour.
-- ------------------------------------------------------------
create or replace function public.record_portfolio_snapshot(
  p_total numeric,
  p_cash numeric,
  p_holdings numeric,
  p_force boolean default false
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_start numeric;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_recent boolean;
  v_today_exists boolean;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  v_group := public.my_group();
  if v_group is null then
    raise exception 'Not a member of a group';
  end if;
  if p_total is null or p_cash is null or p_holdings is null
     or p_total < 0 or p_cash < 0 or p_holdings < 0
     or p_total > 10000000 or p_cash > 10000000 or p_holdings > 10000000 then
    raise exception 'Snapshot values out of range';
  end if;
  if abs(p_total - (p_cash + p_holdings)) > 1.00 then
    raise exception 'Snapshot total does not match cash + holdings';
  end if;

  select exists (
    select 1 from public.portfolio_snapshots
     where user_id = auth.uid()
       and captured_at > now() - interval '1 hour'
  ) into v_recent;
  select exists (
    select 1 from public.portfolio_snapshots
     where user_id = auth.uid()
       and (captured_at at time zone 'America/New_York')::date = v_today
  ) into v_today_exists;

  -- Throttle: one per hour, unless none exists today yet or a
  -- trade just completed (p_force).
  if v_recent and v_today_exists and not coalesce(p_force, false) then
    return jsonb_build_object('inserted', false, 'reason', 'throttled');
  end if;

  select coalesce(starting_capital, 2000.00) into v_start
    from public.portfolios where user_id = auth.uid();
  v_start := coalesce(v_start, 2000.00);

  insert into public.portfolio_snapshots
    (user_id, group_id, total_value, cash, holdings_value, return_percent)
  values (
    auth.uid(), v_group,
    round(p_total, 2), round(p_cash, 2), round(p_holdings, 2),
    case when v_start > 0
         then round((p_total / v_start - 1) * 100, 4) else 0 end
  );
  return jsonb_build_object('inserted', true);
end;
$$;
revoke all on function public.record_portfolio_snapshot(numeric, numeric, numeric, boolean)
  from public, anon;
grant execute on function public.record_portfolio_snapshot(numeric, numeric, numeric, boolean)
  to authenticated;

-- ------------------------------------------------------------
-- 4. UPSERT TODAY'S STOCKS-TO-WATCH SCAN (first writer wins)
--    p_rows: [{symbol, company_name, price, change_percent,
--              score, reason, provider, as_of}, ...] (max 12)
--    Existing rows for today are kept, so the first founder
--    to open The Market sets the shared scan and nobody else
--    spends Twelve Data credits re-scanning.
-- ------------------------------------------------------------
create or replace function public.upsert_market_watch(p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_row jsonb;
  v_symbol text;
  v_price numeric;
  v_inserted integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  v_group := public.my_group();
  if v_group is null then
    raise exception 'Not a member of a group';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) < 1
     or jsonb_array_length(p_rows) > 12 then
    raise exception 'Scan must contain 1 to 12 rows';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_symbol := upper(trim(coalesce(v_row->>'symbol', '')));
    v_price := nullif(v_row->>'price', '')::numeric;
    if v_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then
      raise exception 'Invalid symbol in scan: %', v_symbol;
    end if;
    if v_price is null or v_price <= 0 or v_price > 1000000 then
      raise exception 'Invalid price in scan for %', v_symbol;
    end if;

    insert into public.market_watch_daily
      (scan_date, group_id, symbol, company_name, price,
       change_percent, score, reason, provider, as_of)
    values (
      v_today, v_group, v_symbol,
      left(nullif(v_row->>'company_name', ''), 120),
      v_price,
      nullif(v_row->>'change_percent', '')::numeric,
      coalesce(nullif(v_row->>'score', '')::numeric, 0),
      left(coalesce(v_row->>'reason', ''), 200),
      left(coalesce(nullif(v_row->>'provider', ''), 'Twelve Data'), 60),
      nullif(v_row->>'as_of', '')::timestamptz
    )
    on conflict (scan_date, group_id, symbol) do nothing;
    if found then
      v_inserted := v_inserted + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'scan_date', v_today, 'inserted', v_inserted);
end;
$$;
revoke all on function public.upsert_market_watch(jsonb) from public, anon;
grant execute on function public.upsert_market_watch(jsonb) to authenticated;

-- ------------------------------------------------------------
-- 5. GRANTS (RLS filters rows; authenticated needs base
--    privileges — Phase 1 lesson. Write policies above still
--    keep both new tables RPC-only for writes.)
-- ------------------------------------------------------------
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
