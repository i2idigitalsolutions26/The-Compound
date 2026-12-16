-- ============================================================
-- THE COMPOUND — Phase 3 (Competition)
-- The Market (paper trading) + Game Day (predictions).
-- Run AFTER supabase/schema.sql and supabase/phase2.sql.
-- Safe to re-run (idempotent).
--
-- Ground rules enforced here:
--  * Trades, prediction scoring, research/review points, event
--    sync, and quote caching happen ONLY through the
--    security-definer functions below. Clients cannot write
--    portfolios, holdings, transactions, prediction outcomes,
--    point_ledger, or activity_feed directly.
--  * Duplicate-proof: trade idempotency keys, prediction
--    results unique per prediction, point_ledger unique source
--    index, one research award per thesis, one weekly-review
--    award per member per ISO week.
--  * Predictions lock at event start (RPC check; the Phase 1
--    RLS lock remains as a second wall for direct writes,
--    which this file removes anyway).
--
-- Honest trust limits (three founders, Phase 5 hardening):
--  * The trade price comes from the client's quote fetch; the
--    RPC re-validates cash/shares/quantity server-side but
--    cannot re-price without a server-side market-data call.
--  * Final scores are reported by the member whose Game Day
--    load settles the event (fetched from ESPN client-side);
--    the RPC validates lock/final state and awards once.
-- ============================================================

-- ------------------------------------------------------------
-- 1. SCHEMA ADDITIONS
-- ------------------------------------------------------------

-- Idempotency for trade submissions (double-tap / retry safe).
alter table public.market_transactions
  add column if not exists idempotency_key text;
create unique index if not exists idx_transactions_idempotency
  on public.market_transactions(idempotency_key)
  where idempotency_key is not null;

-- Weekly stock reviews (10 pts once per ISO week, server-side).
create table if not exists public.stock_reviews (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  week_start date not null,  -- Monday of the ISO week (America/New_York)
  note text,
  created_at timestamptz not null default now(),
  unique (user_id, week_start)
);
alter table public.stock_reviews enable row level security;
drop policy if exists stock_reviews_select on public.stock_reviews;
create policy stock_reviews_select on public.stock_reviews for select
  using (user_id = auth.uid() or public.is_group_member(group_id));
-- No client insert/update/delete: submit_weekly_review() only.

-- ------------------------------------------------------------
-- 2. SPORTS / LEAGUE SEEDS (admin-configurable architecture:
--    the Game Day selector is driven by these rows; provider_key
--    is the ESPN scoreboard path. Deactivate a league by setting
--    active = false; add one by inserting a row.)
-- ------------------------------------------------------------
insert into public.sports (name, has_margin) values
  ('Basketball', true),
  ('Football',   true),
  ('Baseball',   true),
  ('Hockey',     true)
on conflict (name) do update set has_margin = excluded.has_margin, active = true;

insert into public.leagues (sport_id, name, provider_key)
select s.id, v.name, v.provider_key
  from (values
    ('Basketball', 'NBA',                    'basketball/nba'),
    ('Basketball', 'NCAA Men''s Basketball', 'basketball/mens-college-basketball'),
    ('Football',   'NFL',                    'football/nfl'),
    ('Football',   'NCAA Football',          'football/college-football'),
    ('Baseball',   'MLB',                    'baseball/mlb'),
    ('Hockey',     'NHL',                    'hockey/nhl')
  ) as v(sport_name, name, provider_key)
  join public.sports s on s.name = v.sport_name
on conflict (sport_id, name) do update
  set provider_key = excluded.provider_key, active = true;

-- ------------------------------------------------------------
-- 3. ACHIEVEMENT DEFINITIONS (Phase 3 seed)
-- ------------------------------------------------------------
insert into public.achievements (slug, name, description, category, icon, threshold) values
  ('first-trade',  'First Position', 'Executed a first paper trade in The Market.',     'market',  'chart',  1),
  ('thesis-posted','Thesis Posted',  'Posted a first investment research thesis.',      'market',  'scroll', 1),
  ('exact-call',   'Exact Call',     'Called an exact final score on Game Day.',        'gameday', 'target', 1)
on conflict (slug) do update
  set name = excluded.name, description = excluded.description,
      category = excluded.category, icon = excluded.icon,
      threshold = excluded.threshold;

-- ------------------------------------------------------------
-- 4. INTERNAL HELPER — member's group (not client-callable)
-- ------------------------------------------------------------
create or replace function public.my_group()
returns uuid
language sql stable security definer set search_path = public as $$
  select group_id from public.group_members
   where user_id = auth.uid() order by joined_at limit 1;
$$;
revoke all on function public.my_group() from public, anon, authenticated;

-- Century Club check shared by Phase 3 awards.
create or replace function public.check_century_club(p_group uuid, p_user uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare v_total integer;
begin
  select coalesce(sum(points), 0) into v_total
    from public.point_ledger where group_id = p_group and user_id = p_user;
  if v_total >= 100 then
    perform public.unlock_achievement(p_group, p_user, 'century-club');
  end if;
end;
$$;
revoke all on function public.check_century_club(uuid, uuid) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 5. THE MARKET — execute a paper trade (atomic)
--    Validates symbol/shares/price/cash/holdings server-side.
--    Idempotent on p_idempotency_key.
-- ------------------------------------------------------------
create or replace function public.execute_trade(
  p_symbol text,
  p_side text,
  p_shares numeric,
  p_price numeric,
  p_price_as_of timestamptz default null,
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid;
  v_symbol text := upper(trim(coalesce(p_symbol, '')));
  v_portfolio public.portfolios%rowtype;
  v_holding public.portfolio_holdings%rowtype;
  v_total numeric(14,2);
  v_txn uuid;
  v_name text;
  v_existing public.market_transactions%rowtype;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if v_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then
    raise exception 'Invalid symbol: %', p_symbol;
  end if;
  if p_side not in ('buy', 'sell') then
    raise exception 'Side must be buy or sell';
  end if;
  if p_shares is null or p_shares <= 0 then
    raise exception 'Shares must be greater than zero';
  end if;
  if p_price is null or p_price <= 0 then
    raise exception 'A valid quoted price is required to trade';
  end if;
  if p_price_as_of is not null and p_price_as_of < now() - interval '7 days' then
    raise exception 'That quote is too old to trade on — refresh the price first';
  end if;

  -- Idempotent replay: same key returns the original result.
  if p_idempotency_key is not null then
    select * into v_existing from public.market_transactions
     where idempotency_key = p_idempotency_key;
    if found then
      if v_existing.user_id <> v_user then
        raise exception 'Idempotency key already used';
      end if;
      select * into v_portfolio from public.portfolios where user_id = v_user;
      return jsonb_build_object('already', true,
        'transaction_id', v_existing.id,
        'cash_balance', v_portfolio.cash_balance,
        'message', 'That order was already executed.');
    end if;
  end if;

  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;

  select * into v_portfolio from public.portfolios
   where user_id = v_user for update;
  if not found then raise exception 'Portfolio not found'; end if;

  v_total := round(p_shares * p_price, 2);

  if p_side = 'buy' then
    if v_portfolio.cash_balance < v_total then
      raise exception 'Insufficient virtual cash: need $%, have $%',
        v_total, v_portfolio.cash_balance;
    end if;
    update public.portfolios
       set cash_balance = cash_balance - v_total, updated_at = now()
     where id = v_portfolio.id
     returning * into v_portfolio;

    insert into public.portfolio_holdings (portfolio_id, symbol, shares, average_cost)
    values (v_portfolio.id, v_symbol, p_shares, p_price)
    on conflict (portfolio_id, symbol) do update
      set average_cost = round(
            (public.portfolio_holdings.shares * public.portfolio_holdings.average_cost
             + excluded.shares * excluded.average_cost)
            / (public.portfolio_holdings.shares + excluded.shares), 4),
          shares = public.portfolio_holdings.shares + excluded.shares,
          updated_at = now();
  else
    select * into v_holding from public.portfolio_holdings
     where portfolio_id = v_portfolio.id and symbol = v_symbol for update;
    if not found or v_holding.shares < p_shares then
      raise exception 'Insufficient shares of % to sell', v_symbol;
    end if;
    if v_holding.shares = p_shares then
      delete from public.portfolio_holdings where id = v_holding.id;
    else
      update public.portfolio_holdings
         set shares = shares - p_shares, updated_at = now()
       where id = v_holding.id;
    end if;
    update public.portfolios
       set cash_balance = cash_balance + v_total, updated_at = now()
     where id = v_portfolio.id
     returning * into v_portfolio;
  end if;

  insert into public.market_transactions
    (portfolio_id, user_id, symbol, side, shares, price, total, price_as_of, idempotency_key)
  values
    (v_portfolio.id, v_user, v_symbol, p_side, p_shares, p_price, v_total,
     p_price_as_of, p_idempotency_key)
  returning id into v_txn;

  select display_name into v_name from public.profiles where id = v_user;
  perform public.post_activity(
    v_group, v_user, 'trade_executed', 'market_transactions', v_txn,
    coalesce(v_name, 'A founder') || ' ' ||
      case when p_side = 'buy' then 'bought ' else 'sold ' end || v_symbol,
    'The Market · paper trade');
  perform public.unlock_achievement(v_group, v_user, 'first-trade');

  return jsonb_build_object(
    'already', false,
    'transaction_id', v_txn,
    'symbol', v_symbol, 'side', p_side,
    'shares', p_shares, 'price', p_price, 'total', v_total,
    'cash_balance', v_portfolio.cash_balance);
end;
$$;
revoke all on function public.execute_trade(text, text, numeric, numeric, timestamptz, text) from public, anon;
grant execute on function public.execute_trade(text, text, numeric, numeric, timestamptz, text) to authenticated;

-- ------------------------------------------------------------
-- 6. THE MARKET — cache a fetched quote (member-only; the
--    cache is shared reference data with source + as-of time)
-- ------------------------------------------------------------
create or replace function public.cache_quote(
  p_symbol text,
  p_company_name text,
  p_price numeric,
  p_change_amount numeric,
  p_change_percent numeric,
  p_provider text,
  p_as_of timestamptz
) returns void
language plpgsql security definer set search_path = public as $$
declare v_symbol text := upper(trim(coalesce(p_symbol, '')));
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if public.my_group() is null then raise exception 'No group membership found'; end if;
  if v_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then
    raise exception 'Invalid symbol: %', p_symbol;
  end if;
  if p_price is null or p_price <= 0 then
    raise exception 'Invalid quote price';
  end if;
  insert into public.market_data_cache
    (symbol, company_name, price, change_amount, change_percent, provider, is_delayed, as_of, updated_at)
  values
    (v_symbol, nullif(trim(coalesce(p_company_name, '')), ''), p_price,
     p_change_amount, p_change_percent,
     coalesce(nullif(trim(coalesce(p_provider, '')), ''), 'unknown'),
     true, p_as_of, now())
  on conflict (symbol) do update
    set company_name = coalesce(excluded.company_name, public.market_data_cache.company_name),
        price = excluded.price,
        change_amount = excluded.change_amount,
        change_percent = excluded.change_percent,
        provider = excluded.provider,
        is_delayed = true,
        as_of = excluded.as_of,
        updated_at = now()
    where public.market_data_cache.as_of is null
       or excluded.as_of is null
       or excluded.as_of >= public.market_data_cache.as_of;
end;
$$;
revoke all on function public.cache_quote(text, text, numeric, numeric, numeric, text, timestamptz) from public, anon;
grant execute on function public.cache_quote(text, text, numeric, numeric, numeric, text, timestamptz) to authenticated;

-- ------------------------------------------------------------
-- 7. THE MARKET — research thesis (10 pts once per thesis)
-- ------------------------------------------------------------
create or replace function public.create_research(
  p_symbol text,
  p_title text,
  p_thesis text,
  p_shared boolean default true
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid := public.my_group();
  v_symbol text := upper(trim(coalesce(p_symbol, '')));
  v_id uuid;
  v_points integer := 0;
  v_name text;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if v_group is null then raise exception 'No group membership found'; end if;
  if v_symbol !~ '^[A-Z][A-Z0-9.\-]{0,9}$' then
    raise exception 'Invalid symbol: %', p_symbol;
  end if;
  if coalesce(trim(p_title), '') = '' or coalesce(trim(p_thesis), '') = '' then
    raise exception 'A title and thesis are required';
  end if;

  insert into public.investment_research (group_id, author_id, symbol, title, thesis, shared)
  values (v_group, v_user, v_symbol, trim(p_title), trim(p_thesis), coalesce(p_shared, true))
  returning id into v_id;

  v_points := public.award_points(
    v_group, v_user, 'research_thesis', 'investment_research', v_id,
    v_symbol || ' — ' || trim(p_title));

  if coalesce(p_shared, true) then
    select display_name into v_name from public.profiles where id = v_user;
    perform public.post_activity(
      v_group, v_user, 'research_posted', 'investment_research', v_id,
      coalesce(v_name, 'A founder') || ' posted a ' || v_symbol || ' thesis',
      trim(p_title));
  end if;
  perform public.unlock_achievement(v_group, v_user, 'thesis-posted');
  perform public.check_century_club(v_group, v_user);

  return jsonb_build_object('id', v_id, 'points', v_points);
end;
$$;
revoke all on function public.create_research(text, text, text, boolean) from public, anon;
grant execute on function public.create_research(text, text, text, boolean) to authenticated;

-- ------------------------------------------------------------
-- 8. THE MARKET — weekly stock review (10 pts once per week)
-- ------------------------------------------------------------
create or replace function public.submit_weekly_review(p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid := public.my_group();
  v_week date := date_trunc('week',
    (now() at time zone 'America/New_York')::date)::date;
  v_id uuid;
  v_points integer := 0;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if v_group is null then raise exception 'No group membership found'; end if;

  insert into public.stock_reviews (group_id, user_id, week_start, note)
  values (v_group, v_user, v_week, nullif(trim(coalesce(p_note, '')), ''))
  on conflict (user_id, week_start) do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('already', true, 'points', 0,
      'message', 'Weekly review already banked this week.');
  end if;

  v_points := public.award_points(
    v_group, v_user, 'weekly_stock_review', 'stock_reviews', v_id,
    'Week of ' || v_week::text);
  perform public.check_century_club(v_group, v_user);

  return jsonb_build_object('already', false, 'points', v_points, 'week_start', v_week);
end;
$$;
revoke all on function public.submit_weekly_review(text) from public, anon;
grant execute on function public.submit_weekly_review(text) to authenticated;

-- ------------------------------------------------------------
-- 9. THE MARKET — group comparison by % return.
--    Returns ONLY name + totals (never holdings detail), so
--    private portfolios stay private. Holdings are valued at
--    the latest cached quotes; unpriced holdings are counted
--    and flagged instead of silently valued at zero cost.
-- ------------------------------------------------------------
create or replace function public.portfolio_comparison(p_group uuid)
returns table (
  user_id uuid,
  display_name text,
  cash_balance numeric,
  holdings_value numeric,
  total_value numeric,
  return_percent numeric,
  holdings_count integer,
  unpriced_count integer
)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_group_member(p_group) then
    raise exception 'Not a member of this group';
  end if;
  return query
  select
    gm.user_id,
    coalesce(pr.display_name, 'Founder'),
    coalesce(pf.cash_balance, 2000.00),
    coalesce(sum(h.shares * c.price), 0),
    coalesce(pf.cash_balance, 2000.00) + coalesce(sum(h.shares * c.price), 0),
    round(((coalesce(pf.cash_balance, 2000.00)
            + coalesce(sum(h.shares * c.price), 0))
           / coalesce(pf.starting_capital, 2000.00) - 1) * 100, 2),
    count(h.id)::integer,
    count(h.id) filter (where c.price is null)::integer
  from public.group_members gm
  left join public.profiles pr on pr.id = gm.user_id
  left join public.portfolios pf on pf.user_id = gm.user_id
  left join public.portfolio_holdings h on h.portfolio_id = pf.id
  left join public.market_data_cache c on c.symbol = h.symbol
  where gm.group_id = p_group
  group by gm.user_id, pr.display_name, pf.cash_balance, pf.starting_capital
  order by 6 desc;
end;
$$;
revoke all on function public.portfolio_comparison(uuid) from public, anon;
grant execute on function public.portfolio_comparison(uuid) to authenticated;

-- ------------------------------------------------------------
-- 10. GAME DAY — sync ESPN events into sporting_events.
--     Client fetches the scoreboard (CORS-open) and passes the
--     normalized events; this function upserts teams/events.
--     p_events: [{provider_key, home_label, away_label,
--       home_abbr, away_abbr, starts_at, status,
--       home_score, away_score}, ...]
--     status in scheduled|live|final|postponed|cancelled.
-- ------------------------------------------------------------
create or replace function public.sync_events(p_league_key text, p_events jsonb)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_league uuid;
  v_event jsonb;
  v_home_team uuid;
  v_away_team uuid;
  v_count integer := 0;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if public.my_group() is null then raise exception 'No group membership found'; end if;
  select id into v_league from public.leagues
   where provider_key = p_league_key and active limit 1;
  if v_league is null then raise exception 'Unknown league: %', p_league_key; end if;
  if jsonb_typeof(p_events) <> 'array' then
    raise exception 'Events payload must be an array';
  end if;

  for v_event in select * from jsonb_array_elements(p_events) loop
    if coalesce(v_event->>'provider_key', '') = ''
       or coalesce(v_event->>'home_label', '') = ''
       or coalesce(v_event->>'away_label', '') = ''
       or coalesce(v_event->>'starts_at', '') = '' then
      continue;
    end if;
    if coalesce(v_event->>'status', 'scheduled')
         not in ('scheduled','live','final','postponed','cancelled') then
      continue;
    end if;

    insert into public.teams (league_id, name, abbreviation)
    values (v_league, v_event->>'home_label', nullif(v_event->>'home_abbr', ''))
    on conflict (league_id, name) do update
      set abbreviation = coalesce(excluded.abbreviation, public.teams.abbreviation)
    returning id into v_home_team;
    insert into public.teams (league_id, name, abbreviation)
    values (v_league, v_event->>'away_label', nullif(v_event->>'away_abbr', ''))
    on conflict (league_id, name) do update
      set abbreviation = coalesce(excluded.abbreviation, public.teams.abbreviation)
    returning id into v_away_team;

    insert into public.sporting_events
      (league_id, home_team_id, away_team_id, home_label, away_label,
       starts_at, status, home_score, away_score, provider_key, updated_at)
    values
      (v_league, v_home_team, v_away_team,
       v_event->>'home_label', v_event->>'away_label',
       (v_event->>'starts_at')::timestamptz,
       coalesce(v_event->>'status', 'scheduled'),
       nullif(v_event->>'home_score', '')::integer,
       nullif(v_event->>'away_score', '')::integer,
       v_event->>'provider_key', now())
    on conflict (provider_key) do update
      set starts_at = excluded.starts_at,
          status = excluded.status,
          home_score = excluded.home_score,
          away_score = excluded.away_score,
          home_label = excluded.home_label,
          away_label = excluded.away_label,
          home_team_id = excluded.home_team_id,
          away_team_id = excluded.away_team_id,
          updated_at = now();
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.sync_events(text, jsonb) from public, anon;
grant execute on function public.sync_events(text, jsonb) to authenticated;

-- ------------------------------------------------------------
-- 11. GAME DAY — submit / edit a prediction (locks at start)
-- ------------------------------------------------------------
create or replace function public.submit_prediction(
  p_event_id uuid,
  p_picked_side text,
  p_predicted_home_score integer default null,
  p_predicted_away_score integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid := public.my_group();
  v_event public.sporting_events%rowtype;
  v_id uuid;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if v_group is null then raise exception 'No group membership found'; end if;
  if p_picked_side not in ('home', 'away') then
    raise exception 'Pick home or away';
  end if;
  if (p_predicted_home_score is null) <> (p_predicted_away_score is null) then
    raise exception 'Predicted score needs both teams, or neither';
  end if;
  if coalesce(p_predicted_home_score, 0) < 0
     or coalesce(p_predicted_away_score, 0) < 0 then
    raise exception 'Predicted scores cannot be negative';
  end if;

  select * into v_event from public.sporting_events where id = p_event_id;
  if not found then raise exception 'Game not found'; end if;
  if v_event.starts_at <= now() then
    raise exception 'Predictions are locked — this game has started';
  end if;
  if v_event.status not in ('scheduled') then
    raise exception 'Predictions are locked for this game';
  end if;

  insert into public.predictions
    (group_id, user_id, event_id, picked_side,
     predicted_home_score, predicted_away_score)
  values
    (v_group, v_user, p_event_id, p_picked_side,
     p_predicted_home_score, p_predicted_away_score)
  on conflict (user_id, event_id) do update
    set picked_side = excluded.picked_side,
        predicted_home_score = excluded.predicted_home_score,
        predicted_away_score = excluded.predicted_away_score,
        updated_at = now()
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'event_id', p_event_id);
end;
$$;
revoke all on function public.submit_prediction(uuid, text, integer, integer) from public, anon;
grant execute on function public.submit_prediction(uuid, text, integer, integer) to authenticated;

-- ------------------------------------------------------------
-- 12. GAME DAY — settle an event and score every prediction.
--     Scoring (highest applicable, never additive):
--       correct winner ................ 10
--       + predicted margin within 5 ... 20 total
--       exact final score ............. 50 total
--     A tied final has no correct winner (0 for everyone).
--     Duplicate-proof via prediction_results + ledger index.
-- ------------------------------------------------------------
create or replace function public.settle_event(
  p_event_id uuid,
  p_home_score integer,
  p_away_score integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_event public.sporting_events%rowtype;
  v_has_margin boolean := true;
  v_pred public.predictions%rowtype;
  v_correct boolean;
  v_margin_ok boolean;
  v_exact boolean;
  v_activity text;
  v_points integer;
  v_awarded integer;
  v_settled integer := 0;
  v_my_points integer := 0;
  v_name text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if public.my_group() is null then raise exception 'No group membership found'; end if;
  if coalesce(p_home_score, -1) < 0 or coalesce(p_away_score, -1) < 0 then
    raise exception 'Final scores are required to settle';
  end if;

  select * into v_event from public.sporting_events
   where id = p_event_id for update;
  if not found then raise exception 'Game not found'; end if;
  if v_event.starts_at > now() then
    raise exception 'This game has not started yet';
  end if;

  -- Once final in the database, stored scores win over any
  -- later client report.
  if v_event.status = 'final'
     and v_event.home_score is not null and v_event.away_score is not null then
    p_home_score := v_event.home_score;
    p_away_score := v_event.away_score;
  else
    update public.sporting_events
       set status = 'final', home_score = p_home_score,
           away_score = p_away_score, updated_at = now()
     where id = p_event_id;
  end if;

  select s.has_margin into v_has_margin
    from public.leagues l join public.sports s on s.id = l.sport_id
   where l.id = v_event.league_id;

  for v_pred in
    select p.* from public.predictions p
     where p.event_id = p_event_id
       and not exists (select 1 from public.prediction_results r
                        where r.prediction_id = p.id)
  loop
    v_correct := (p_home_score > p_away_score and v_pred.picked_side = 'home')
              or (p_away_score > p_home_score and v_pred.picked_side = 'away');
    v_exact := v_correct
      and v_pred.predicted_home_score is not null
      and v_pred.predicted_home_score = p_home_score
      and v_pred.predicted_away_score = p_away_score;
    v_margin_ok := v_correct and coalesce(v_has_margin, true)
      and v_pred.predicted_home_score is not null
      and abs(abs(v_pred.predicted_home_score - v_pred.predicted_away_score)
              - abs(p_home_score - p_away_score)) <= 5;

    v_activity := case
      when v_exact then 'exact_score'
      when v_margin_ok then 'winner_margin_within_5'
      when v_correct then 'correct_winner'
      else null end;
    select points into v_points from public.scoring_rules
     where activity_type = v_activity;
    v_points := coalesce(v_points, 0);

    insert into public.prediction_results
      (prediction_id, correct_winner, margin_within_five, exact_score, points_awarded)
    values (v_pred.id, v_correct, v_margin_ok, v_exact, v_points)
    on conflict (prediction_id) do nothing;
    if not found then continue; end if;
    v_settled := v_settled + 1;

    if v_activity is not null and v_points > 0 then
      v_awarded := public.award_points(
        v_pred.group_id, v_pred.user_id, v_activity,
        'predictions', v_pred.id,
        v_event.away_label || ' ' || p_away_score || ' @ ' ||
        v_event.home_label || ' ' || p_home_score);
      if v_pred.user_id = auth.uid() then
        v_my_points := v_my_points + coalesce(v_awarded, 0);
      end if;
      select display_name into v_name from public.profiles where id = v_pred.user_id;
      perform public.post_activity(
        v_pred.group_id, v_pred.user_id, 'prediction_scored',
        'predictions', v_pred.id,
        coalesce(v_name, 'A founder') || ' scored ' || v_points ||
          ' on ' || v_event.away_label || ' @ ' || v_event.home_label,
        'Game Day · final ' || p_away_score || '–' || p_home_score);
      if v_exact then
        perform public.unlock_achievement(v_pred.group_id, v_pred.user_id, 'exact-call');
      end if;
      perform public.check_century_club(v_pred.group_id, v_pred.user_id);
    end if;
  end loop;

  return jsonb_build_object(
    'event_id', p_event_id,
    'home_score', p_home_score, 'away_score', p_away_score,
    'settled', v_settled, 'my_points', v_my_points);
end;
$$;
revoke all on function public.settle_event(uuid, integer, integer) from public, anon;
grant execute on function public.settle_event(uuid, integer, integer) to authenticated;

-- ------------------------------------------------------------
-- 13. POLICY TIGHTENING
--     Predictions and research are created via RPC only.
--     (Portfolios/holdings/transactions, reference data,
--     prediction_results, point_ledger were already
--     select-only for clients in Phase 1/2.)
-- ------------------------------------------------------------
drop policy if exists predictions_insert on public.predictions;
drop policy if exists predictions_update on public.predictions;

drop policy if exists research_write on public.investment_research;
drop policy if exists research_update on public.investment_research;
create policy research_update on public.investment_research for update
  using (author_id = auth.uid())
  with check (author_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists research_delete on public.investment_research;
create policy research_delete on public.investment_research for delete
  using (author_id = auth.uid());

-- ------------------------------------------------------------
-- 14. GRANTS (re-asserted; new table covered)
-- ------------------------------------------------------------
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ============================================================
-- End of Phase 3 SQL.
-- Next: deploy the updated frontend. Market quotes need a
-- free Twelve Data API key in assets/js/config.js
-- (TWELVE_DATA_API_KEY) — without it The Market shows an
-- honest unavailable state and trading stays disabled.
-- ============================================================
