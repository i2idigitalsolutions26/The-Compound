-- ============================================================
-- THE COMPOUND — Stock Market Exchange (merge build)
-- Run AFTER schema.sql, phase2.sql, phase3.sql, phase3b.sql,
-- phase3c.sql, phase4.sql, phase4b.sql. Idempotent.
--
-- MERGE, not reset: existing portfolios ($2,000 start), cash,
-- holdings, transactions, and point balances are preserved.
-- The Exchange layers on top:
--   * position lifecycle tracking (opened_at, milestones,
--     realized P/L) in stock_positions
--   * automatic trading rewards in the existing point_ledger
--   * 1:1 points -> virtual cash redemption (irreversible)
--   * a one-time 20-point Exchange welcome grant per member
--     (deviation from the standalone spec's 20 pts / $0 start:
--     the existing $2,000 paper-capital system stays, so nobody
--     loses balances or open positions)
--   * admin audit log + trading suspension
--
-- Spec table mapping (extend, don't duplicate):
--   stock_assets        -> market_data_cache (symbol/company/quote)
--   stock_price_history -> Twelve Data time_series (chart, client)
--   member_portfolios   -> portfolios
--   stock_positions     -> stock_positions (new, lifecycle) +
--                          portfolio_holdings (current shares)
--   stock_transactions  -> market_transactions (+ realized P/L)
--   compound_points     -> point_ledger balance (sum)
--   points_ledger       -> point_ledger (+ symbol/txn columns)
--   virtual_cash_ledger -> virtual_cash_ledger (new)
--   stock_watchlists    -> watchlists / watchlist_items
--   portfolio_snapshots -> portfolio_snapshots
--
-- Reward rules (server-side only, duplicate-proof):
--   buy new position +2 (adding to a position +0)
--   profitable sell +5; partial sales proportional:
--     round(5 * fraction of position sold), minimum 1 for any
--     profitable sale, cumulative cap of 5 per position
--   loss sell +0 (never deducts)
--   hold 7 days +2, hold 30 days +5 (once per position)
--   position profit 5% +3, 10% +5 (once per position)
--   full profitable close cycle bonus +3
--   Exchange welcome +20 (once per member)
-- Holding/profit milestones are checked on Exchange load and
-- at trade time via RPC, using the same client quote + freshness
-- validation as execute_trade (known trust limit, see phase3).
-- ============================================================

-- ------------------------------------------------------------
-- 1. SCHEMA EXTENSIONS
-- ------------------------------------------------------------
alter table public.portfolios
  add column if not exists trading_suspended boolean not null default false,
  add column if not exists suspension_reason text,
  add column if not exists redeemed_points_total integer not null default 0,
  add column if not exists redeemed_cash_total numeric(14,2) not null default 0,
  add column if not exists admin_cash_adjustment_total numeric(14,2) not null default 0,
  add column if not exists realized_pnl numeric(14,2) not null default 0,
  add column if not exists exchange_welcomed_at timestamptz;

alter table public.portfolio_holdings
  add column if not exists position_id uuid;

alter table public.market_transactions
  add column if not exists position_id uuid,
  add column if not exists realized_pnl numeric(14,2),
  add column if not exists cost_basis_per_share numeric(14,4),
  add column if not exists points_awarded integer not null default 0;

alter table public.point_ledger
  add column if not exists symbol text,
  add column if not exists related_transaction_id uuid;

create table if not exists public.stock_positions (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null references public.portfolios(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  symbol text not null,
  status text not null default 'open' check (status in ('open','closed')),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  shares_remaining numeric(16,6) not null default 0 check (shares_remaining >= 0),
  average_cost numeric(14,4) not null default 0 check (average_cost >= 0),
  total_bought_shares numeric(16,6) not null default 0,
  total_bought_cost numeric(14,2) not null default 0,
  realized_pnl numeric(14,2) not null default 0,
  sell_points_awarded integer not null default 0,
  buy_reward_awarded boolean not null default false,
  hold_7_awarded_at timestamptz,
  hold_30_awarded_at timestamptz,
  profit_5_awarded_at timestamptz,
  profit_10_awarded_at timestamptz,
  cycle_bonus_awarded boolean not null default false,
  legacy_backfill boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_stock_positions_one_open
  on public.stock_positions(portfolio_id, symbol) where status = 'open';
create index if not exists idx_stock_positions_user
  on public.stock_positions(user_id, status, opened_at desc);

create table if not exists public.virtual_cash_ledger (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid not null references public.portfolios(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  entry_type text not null check (entry_type in
    ('points_redemption','admin_adjustment')),
  points_delta integer not null default 0,
  cash_delta numeric(14,2) not null,
  cash_balance_after numeric(14,2) not null,
  note text,
  idempotency_key text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create unique index if not exists idx_virtual_cash_idempotency
  on public.virtual_cash_ledger(idempotency_key)
  where idempotency_key is not null;
create index if not exists idx_virtual_cash_user
  on public.virtual_cash_ledger(user_id, created_at desc);

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  admin_id uuid not null references public.profiles(id),
  target_user_id uuid references public.profiles(id),
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_admin_audit_group
  on public.admin_audit_log(group_id, created_at desc);

-- Foreign keys for the new links (added once, guarded).
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'portfolio_holdings_position_fk') then
    alter table public.portfolio_holdings
      add constraint portfolio_holdings_position_fk
      foreign key (position_id) references public.stock_positions(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'market_transactions_position_fk') then
    alter table public.market_transactions
      add constraint market_transactions_position_fk
      foreign key (position_id) references public.stock_positions(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'point_ledger_related_txn_fk') then
    alter table public.point_ledger
      add constraint point_ledger_related_txn_fk
      foreign key (related_transaction_id)
      references public.market_transactions(id) on delete set null;
  end if;
end $$;

-- Exchange scoring rules (point_ledger.activity_type FK target).
insert into public.scoring_rules (activity_type, points, description) values
  ('exchange_welcome',     20, 'Exchange welcome grant (once per member)'),
  ('exchange_buy',          2, 'Opened a new stock position'),
  ('exchange_sell_profit',  5, 'Sold a stock at a profit (partial sales proportional, cap 5 per position)'),
  ('exchange_hold_7',       2, 'Held a position for 7 days'),
  ('exchange_hold_30',      5, 'Held a position for 30 days'),
  ('exchange_profit_5',     3, 'Position reached 5% profit'),
  ('exchange_profit_10',    5, 'Position reached 10% profit'),
  ('exchange_cycle_bonus',  3, 'Closed an entire position profitably'),
  ('exchange_redemption',   0, 'Redeemed Compound Points into virtual cash (1:1, irreversible)'),
  ('admin_adjustment',      0, 'Audited admin correction')
on conflict (activity_type) do update
  set points = excluded.points, description = excluded.description,
      active = true, updated_at = now();

-- ------------------------------------------------------------
-- 2. BACKFILL position lifecycle from existing transactions.
--    Replays history in order; awards NO retroactive points.
--    Open positions keep future hold/profit milestone eligibility;
--    their buy reward is marked consumed (no retroactive +2).
--    Idempotent: only transactions without a position_id replay.
-- ------------------------------------------------------------
do $$
declare
  v_txn public.market_transactions%rowtype;
  v_pos public.stock_positions%rowtype;
  v_group uuid;
  v_realized numeric(14,2);
  v_new_avg numeric(14,4);
begin
  for v_txn in
    select * from public.market_transactions
     where position_id is null
     order by created_at, id
  loop
    select group_id into v_group from public.group_members
     where user_id = v_txn.user_id order by joined_at limit 1;
    if v_group is null then continue; end if;

    select * into v_pos from public.stock_positions
     where portfolio_id = v_txn.portfolio_id
       and symbol = v_txn.symbol and status = 'open'
     for update;

    if v_txn.side = 'buy' then
      if not found then
        insert into public.stock_positions
          (portfolio_id, user_id, group_id, symbol, status, opened_at,
           shares_remaining, average_cost, total_bought_shares,
           total_bought_cost, buy_reward_awarded, legacy_backfill)
        values
          (v_txn.portfolio_id, v_txn.user_id, v_group, v_txn.symbol,
           'open', v_txn.created_at, v_txn.shares, v_txn.price,
           v_txn.shares, v_txn.total, true, true)
        returning * into v_pos;
      else
        v_new_avg := round(
          (v_pos.shares_remaining * v_pos.average_cost
           + v_txn.shares * v_txn.price)
          / (v_pos.shares_remaining + v_txn.shares), 4);
        update public.stock_positions
           set shares_remaining = shares_remaining + v_txn.shares,
               average_cost = v_new_avg,
               total_bought_shares = total_bought_shares + v_txn.shares,
               total_bought_cost = total_bought_cost + v_txn.total,
               updated_at = now()
         where id = v_pos.id
         returning * into v_pos;
      end if;
      update public.market_transactions
         set position_id = v_pos.id
       where id = v_txn.id;
    else
      if not found then
        -- Sell with no tracked open position (should not happen);
        -- record a closed legacy shell so history stays complete.
        insert into public.stock_positions
          (portfolio_id, user_id, group_id, symbol, status, opened_at,
           closed_at, shares_remaining, average_cost,
           buy_reward_awarded, cycle_bonus_awarded, legacy_backfill)
        values
          (v_txn.portfolio_id, v_txn.user_id, v_group, v_txn.symbol,
           'closed', v_txn.created_at, v_txn.created_at, 0, v_txn.price,
           true, true, true)
        returning * into v_pos;
      end if;
      v_realized := round(v_txn.total
        - v_txn.shares * v_pos.average_cost, 2);
      update public.market_transactions
         set position_id = v_pos.id,
             realized_pnl = v_realized,
             cost_basis_per_share = v_pos.average_cost
       where id = v_txn.id;
      update public.stock_positions
         set shares_remaining = greatest(shares_remaining - v_txn.shares, 0),
             realized_pnl = realized_pnl + v_realized,
             status = case when shares_remaining - v_txn.shares <= 0
                           then 'closed' else 'open' end,
             closed_at = case when shares_remaining - v_txn.shares <= 0
                              then v_txn.created_at else closed_at end,
             cycle_bonus_awarded = case
               when shares_remaining - v_txn.shares <= 0 then true
               else cycle_bonus_awarded end,
             updated_at = now()
       where id = v_pos.id;
    end if;
  end loop;

  -- Link current holdings to their open lifecycle position.
  update public.portfolio_holdings h
     set position_id = sp.id
    from public.stock_positions sp
   where sp.portfolio_id = h.portfolio_id
     and sp.symbol = h.symbol and sp.status = 'open'
     and h.position_id is null;

  -- Portfolio realized P/L from lifecycle history.
  update public.portfolios pf
     set realized_pnl = coalesce((
       select sum(sp.realized_pnl) from public.stock_positions sp
        where sp.portfolio_id = pf.id), 0);
end $$;

-- ------------------------------------------------------------
-- 3. INTERNAL HELPERS (not client-callable)
-- ------------------------------------------------------------
create or replace function public.exchange_points_balance(
  p_group uuid, p_user uuid)
returns integer
language sql stable security definer set search_path = public as $$
  select coalesce(sum(points), 0)::integer from public.point_ledger
   where group_id = p_group and user_id = p_user;
$$;
revoke all on function public.exchange_points_balance(uuid, uuid)
  from public, anon, authenticated;

create or replace function public.is_founding_admin(
  p_group uuid, p_user uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.group_members
     where group_id = p_group and user_id = p_user
       and role = 'founding_admin');
$$;
revoke all on function public.is_founding_admin(uuid, uuid)
  from public, anon;
-- RLS policies (stock_positions, virtual_cash_ledger,
-- admin_audit_log, storage avatar delete) call this as the
-- querying role, so authenticated needs EXECUTE or those
-- selects fail with 42501. It only returns a membership bool.
grant execute on function public.is_founding_admin(uuid, uuid)
  to authenticated;

-- Award a fixed Exchange reward once. The point_ledger unique
-- index on (user_id, activity_type, source_id) makes duplicates
-- impossible; returns points actually awarded.
create or replace function public.award_exchange_points(
  p_group uuid, p_user uuid, p_activity text,
  p_source_table text, p_source_id uuid, p_points integer,
  p_symbol text default null, p_txn uuid default null,
  p_note text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare v_inserted integer;
begin
  if p_points is null or p_points = 0 then return 0; end if;
  insert into public.point_ledger
    (group_id, user_id, activity_type, source_table, source_id,
     points, note, symbol, related_transaction_id)
  values
    (p_group, p_user, p_activity, p_source_table, p_source_id,
     p_points, p_note, p_symbol, p_txn)
  on conflict (user_id, activity_type, source_id)
    where source_id is not null
  do nothing;
  get diagnostics v_inserted = row_count;
  return case when v_inserted > 0 then p_points else 0 end;
end;
$$;
revoke all on function public.award_exchange_points(
  uuid, uuid, text, text, uuid, integer, text, uuid, text)
  from public, anon, authenticated;

-- Hold + profit milestones for one open position. p_price may be
-- null (holding checks only). Returns points awarded.
create or replace function public.check_position_milestones(
  p_position_id uuid, p_price numeric default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_pos public.stock_positions%rowtype;
  v_points integer := 0;
  v_gain_pct numeric;
begin
  select * into v_pos from public.stock_positions
   where id = p_position_id and status = 'open' for update;
  if not found then return 0; end if;

  if v_pos.hold_7_awarded_at is null
     and now() >= v_pos.opened_at + interval '7 days' then
    v_points := v_points + public.award_exchange_points(
      v_pos.group_id, v_pos.user_id, 'exchange_hold_7',
      'stock_positions', v_pos.id, 2, v_pos.symbol, null,
      v_pos.symbol || ' held 7 days');
    update public.stock_positions set hold_7_awarded_at = now()
     where id = v_pos.id;
  end if;
  if v_pos.hold_30_awarded_at is null
     and now() >= v_pos.opened_at + interval '30 days' then
    v_points := v_points + public.award_exchange_points(
      v_pos.group_id, v_pos.user_id, 'exchange_hold_30',
      'stock_positions', v_pos.id, 5, v_pos.symbol, null,
      v_pos.symbol || ' held 30 days');
    update public.stock_positions set hold_30_awarded_at = now()
     where id = v_pos.id;
  end if;

  if p_price is not null and p_price > 0 and v_pos.average_cost > 0 then
    v_gain_pct := (p_price / v_pos.average_cost - 1) * 100;
    if v_pos.profit_5_awarded_at is null and v_gain_pct >= 5 then
      v_points := v_points + public.award_exchange_points(
        v_pos.group_id, v_pos.user_id, 'exchange_profit_5',
        'stock_positions', v_pos.id, 3, v_pos.symbol, null,
        v_pos.symbol || ' reached 5% profit');
      update public.stock_positions set profit_5_awarded_at = now()
       where id = v_pos.id;
    end if;
    if v_pos.profit_10_awarded_at is null and v_gain_pct >= 10 then
      v_points := v_points + public.award_exchange_points(
        v_pos.group_id, v_pos.user_id, 'exchange_profit_10',
        'stock_positions', v_pos.id, 5, v_pos.symbol, null,
        v_pos.symbol || ' reached 10% profit');
      update public.stock_positions set profit_10_awarded_at = now()
       where id = v_pos.id;
    end if;
  end if;
  return v_points;
end;
$$;
revoke all on function public.check_position_milestones(uuid, numeric)
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. EXECUTE TRADE (replaces phase3 version; same signature)
--    Adds: suspension check, position lifecycle, realized P/L,
--    automatic rewards. Cash/shares/freshness validation and
--    idempotency preserved from Phase 3.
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
  v_pos public.stock_positions%rowtype;
  v_total numeric(14,2);
  v_txn uuid;
  v_name text;
  v_existing public.market_transactions%rowtype;
  v_is_new_position boolean := false;
  v_realized numeric(14,2) := null;
  v_points integer := 0;
  v_sell_points integer := 0;
  v_fraction numeric;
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
        'points_awarded', coalesce(v_existing.points_awarded, 0),
        'message', 'That order was already executed.');
    end if;
  end if;

  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;

  select * into v_portfolio from public.portfolios
   where user_id = v_user for update;
  if not found then raise exception 'Portfolio not found'; end if;
  if v_portfolio.trading_suspended then
    raise exception 'Trading is suspended for this account. %',
      coalesce(v_portfolio.suspension_reason, 'Contact the founding admin.');
  end if;

  v_total := round(p_shares * p_price, 2);

  if p_side = 'buy' then
    if v_portfolio.cash_balance < v_total then
      raise exception 'Insufficient virtual cash: need $%, have $%',
        v_total, v_portfolio.cash_balance;
    end if;
    select * into v_holding from public.portfolio_holdings
     where portfolio_id = v_portfolio.id and symbol = v_symbol for update;
    v_is_new_position := not found;

    update public.portfolios
       set cash_balance = cash_balance - v_total, updated_at = now()
     where id = v_portfolio.id
     returning * into v_portfolio;

    if v_is_new_position then
      insert into public.stock_positions
        (portfolio_id, user_id, group_id, symbol, status, opened_at,
         shares_remaining, average_cost, total_bought_shares,
         total_bought_cost)
      values
        (v_portfolio.id, v_user, v_group, v_symbol, 'open', now(),
         p_shares, p_price, p_shares, v_total)
      returning * into v_pos;
      insert into public.portfolio_holdings
        (portfolio_id, symbol, shares, average_cost, position_id)
      values (v_portfolio.id, v_symbol, p_shares, p_price, v_pos.id);
    else
      select * into v_pos from public.stock_positions
       where id = v_holding.position_id and status = 'open' for update;
      if not found then
        select * into v_pos from public.stock_positions
         where portfolio_id = v_portfolio.id and symbol = v_symbol
           and status = 'open' for update;
      end if;
      if not found then
        -- Holding without lifecycle row (defensive): adopt it,
        -- buy reward marked consumed to avoid retroactive awards.
        insert into public.stock_positions
          (portfolio_id, user_id, group_id, symbol, status, opened_at,
           shares_remaining, average_cost, total_bought_shares,
           total_bought_cost, buy_reward_awarded, legacy_backfill)
        values
          (v_portfolio.id, v_user, v_group, v_symbol, 'open', now(),
           v_holding.shares, v_holding.average_cost, v_holding.shares,
           round(v_holding.shares * v_holding.average_cost, 2),
           true, true)
        returning * into v_pos;
      end if;
      update public.portfolio_holdings
         set average_cost = round(
               (shares * average_cost + p_shares * p_price)
               / (shares + p_shares), 4),
             shares = shares + p_shares,
             position_id = v_pos.id,
             updated_at = now()
       where id = v_holding.id
       returning * into v_holding;
      update public.stock_positions
         set shares_remaining = v_holding.shares,
             average_cost = v_holding.average_cost,
             total_bought_shares = total_bought_shares + p_shares,
             total_bought_cost = total_bought_cost + v_total,
             updated_at = now()
       where id = v_pos.id
       returning * into v_pos;
    end if;
  else
    select * into v_holding from public.portfolio_holdings
     where portfolio_id = v_portfolio.id and symbol = v_symbol for update;
    if not found or v_holding.shares < p_shares then
      raise exception 'Insufficient shares of % to sell', v_symbol;
    end if;
    select * into v_pos from public.stock_positions
     where id = v_holding.position_id and status = 'open' for update;
    if not found then
      select * into v_pos from public.stock_positions
       where portfolio_id = v_portfolio.id and symbol = v_symbol
         and status = 'open' for update;
    end if;
    if not found then
      insert into public.stock_positions
        (portfolio_id, user_id, group_id, symbol, status, opened_at,
         shares_remaining, average_cost, total_bought_shares,
         total_bought_cost, buy_reward_awarded, legacy_backfill)
      values
        (v_portfolio.id, v_user, v_group, v_symbol, 'open', now(),
         v_holding.shares, v_holding.average_cost, v_holding.shares,
         round(v_holding.shares * v_holding.average_cost, 2),
         true, true)
      returning * into v_pos;
    end if;

    -- Milestones earned up to this sale price bank first.
    v_points := v_points + public.check_position_milestones(v_pos.id, p_price);
    select * into v_pos from public.stock_positions where id = v_pos.id;

    v_realized := round(v_total - p_shares * v_holding.average_cost, 2);
    v_fraction := p_shares / v_holding.shares;

    if v_holding.shares = p_shares then
      delete from public.portfolio_holdings where id = v_holding.id;
    else
      update public.portfolio_holdings
         set shares = shares - p_shares, updated_at = now()
       where id = v_holding.id;
    end if;
    update public.portfolios
       set cash_balance = cash_balance + v_total,
           realized_pnl = realized_pnl + v_realized,
           updated_at = now()
     where id = v_portfolio.id
     returning * into v_portfolio;
    update public.stock_positions
       set shares_remaining = greatest(shares_remaining - p_shares, 0),
           realized_pnl = realized_pnl + v_realized,
           status = case when shares_remaining - p_shares <= 0
                         then 'closed' else 'open' end,
           closed_at = case when shares_remaining - p_shares <= 0
                            then now() else closed_at end,
           updated_at = now()
     where id = v_pos.id
     returning * into v_pos;
  end if;

  insert into public.market_transactions
    (portfolio_id, user_id, symbol, side, shares, price, total,
     price_as_of, idempotency_key, position_id, realized_pnl,
     cost_basis_per_share)
  values
    (v_portfolio.id, v_user, v_symbol, p_side, p_shares, p_price, v_total,
     p_price_as_of, p_idempotency_key, v_pos.id, v_realized,
     case when p_side = 'sell' then v_holding.average_cost else null end)
  returning id into v_txn;

  -- Rewards.
  if p_side = 'buy' and v_is_new_position then
    v_points := v_points + public.award_exchange_points(
      v_group, v_user, 'exchange_buy', 'stock_positions', v_pos.id, 2,
      v_symbol, v_txn, 'Opened ' || v_symbol || ' position');
    update public.stock_positions set buy_reward_awarded = true
     where id = v_pos.id;
  end if;
  if p_side = 'sell' and v_realized > 0 then
    -- Proportional, minimum 1, cumulative cap 5 per position.
    v_sell_points := least(
      greatest(1, round(5 * v_fraction)::integer),
      greatest(0, 5 - v_pos.sell_points_awarded));
    if v_sell_points > 0 then
      v_sell_points := public.award_exchange_points(
        v_group, v_user, 'exchange_sell_profit',
        'market_transactions', v_txn, v_sell_points,
        v_symbol, v_txn,
        'Sold ' || v_symbol || ' at a profit');
      update public.stock_positions
         set sell_points_awarded = sell_points_awarded + v_sell_points
       where id = v_pos.id
       returning * into v_pos;
      v_points := v_points + v_sell_points;
    end if;
  end if;
  if p_side = 'sell' and v_pos.status = 'closed'
     and v_pos.realized_pnl > 0 and not v_pos.cycle_bonus_awarded then
    v_points := v_points + public.award_exchange_points(
      v_group, v_user, 'exchange_cycle_bonus',
      'stock_positions', v_pos.id, 3, v_symbol, v_txn,
      'Closed ' || v_symbol || ' position profitably');
    update public.stock_positions set cycle_bonus_awarded = true
     where id = v_pos.id;
  end if;

  update public.market_transactions
     set points_awarded = v_points
   where id = v_txn;

  select display_name into v_name from public.profiles where id = v_user;
  perform public.post_activity(
    v_group, v_user, 'trade_executed', 'market_transactions', v_txn,
    coalesce(v_name, 'A founder') || ' ' ||
      case when p_side = 'buy' then 'bought ' else 'sold ' end || v_symbol,
    'The Exchange · simulated trade');
  perform public.unlock_achievement(v_group, v_user, 'first-trade');
  perform public.check_century_club(v_group, v_user);

  return jsonb_build_object(
    'already', false,
    'transaction_id', v_txn,
    'position_id', v_pos.id,
    'symbol', v_symbol, 'side', p_side,
    'shares', p_shares, 'price', p_price, 'total', v_total,
    'realized_pnl', v_realized,
    'points_awarded', v_points,
    'points_balance', public.exchange_points_balance(v_group, v_user),
    'cash_balance', v_portfolio.cash_balance);
end;
$$;
revoke all on function public.execute_trade(text, text, numeric, numeric, timestamptz, text) from public, anon;
grant execute on function public.execute_trade(text, text, numeric, numeric, timestamptz, text) to authenticated;

-- ------------------------------------------------------------
-- 5. EXCHANGE STATE — welcome grant + balances (idempotent).
--    First Exchange visit banks the one-time 20-point welcome.
-- ------------------------------------------------------------
create or replace function public.exchange_state()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid;
  v_portfolio public.portfolios%rowtype;
  v_welcome integer := 0;
  v_balance integer;
  v_lifetime integer;
  v_redeemed integer;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;
  select * into v_portfolio from public.portfolios
   where user_id = v_user for update;
  if not found then raise exception 'Portfolio not found'; end if;

  v_welcome := public.award_exchange_points(
    v_group, v_user, 'exchange_welcome', 'profiles', v_user, 20,
    null, null, 'Exchange welcome grant');
  if v_portfolio.exchange_welcomed_at is null then
    update public.portfolios set exchange_welcomed_at = now()
     where id = v_portfolio.id
     returning * into v_portfolio;
  end if;

  v_balance := public.exchange_points_balance(v_group, v_user);
  select coalesce(sum(points), 0)::integer into v_lifetime
    from public.point_ledger
   where group_id = v_group and user_id = v_user
     and points > 0 and activity_type <> 'admin_adjustment';
  select coalesce(-sum(points), 0)::integer into v_redeemed
    from public.point_ledger
   where group_id = v_group and user_id = v_user
     and activity_type = 'exchange_redemption';

  return jsonb_build_object(
    'welcome_points_awarded', v_welcome,
    'points_balance', v_balance,
    'points_lifetime_earned', v_lifetime,
    'points_redeemed', v_redeemed,
    'cash_balance', v_portfolio.cash_balance,
    'starting_capital', v_portfolio.starting_capital,
    'redeemed_cash_total', v_portfolio.redeemed_cash_total,
    'effective_capital', v_portfolio.starting_capital
      + v_portfolio.redeemed_cash_total
      + v_portfolio.admin_cash_adjustment_total,
    'realized_pnl', v_portfolio.realized_pnl,
    'trading_suspended', v_portfolio.trading_suspended,
    'suspension_reason', v_portfolio.suspension_reason);
end;
$$;
revoke all on function public.exchange_state() from public, anon;
grant execute on function public.exchange_state() to authenticated;

-- ------------------------------------------------------------
-- 6. REDEEM POINTS -> VIRTUAL CASH (1:1, irreversible)
-- ------------------------------------------------------------
create or replace function public.redeem_points(
  p_points integer,
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid;
  v_portfolio public.portfolios%rowtype;
  v_balance integer;
  v_ledger uuid;
  v_existing public.virtual_cash_ledger%rowtype;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if p_points is null or p_points <= 0 then
    raise exception 'Enter how many points to redeem';
  end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;

  if p_idempotency_key is not null then
    select * into v_existing from public.virtual_cash_ledger
     where idempotency_key = p_idempotency_key;
    if found then
      if v_existing.user_id <> v_user then
        raise exception 'Idempotency key already used';
      end if;
      select * into v_portfolio from public.portfolios where user_id = v_user;
      return jsonb_build_object('already', true,
        'points_redeemed', -v_existing.points_delta,
        'cash_credited', v_existing.cash_delta,
        'cash_balance', v_portfolio.cash_balance,
        'points_balance', public.exchange_points_balance(v_group, v_user),
        'message', 'That redemption already went through.');
    end if;
  end if;

  select * into v_portfolio from public.portfolios
   where user_id = v_user for update;
  if not found then raise exception 'Portfolio not found'; end if;

  v_balance := public.exchange_points_balance(v_group, v_user);
  if v_balance < p_points then
    raise exception 'Not enough Compound Points: need %, have %',
      p_points, v_balance;
  end if;

  insert into public.virtual_cash_ledger
    (portfolio_id, user_id, group_id, entry_type, points_delta,
     cash_delta, cash_balance_after, note, idempotency_key, created_by)
  values
    (v_portfolio.id, v_user, v_group, 'points_redemption', -p_points,
     p_points::numeric, v_portfolio.cash_balance + p_points,
     'Redeemed ' || p_points || ' points for $' || p_points
       || ' virtual cash (1:1, irreversible)',
     p_idempotency_key, v_user)
  returning id into v_ledger;

  insert into public.point_ledger
    (group_id, user_id, activity_type, source_table, source_id,
     points, note)
  values
    (v_group, v_user, 'exchange_redemption', 'virtual_cash_ledger',
     v_ledger, -p_points,
     'Redeemed ' || p_points || ' points for virtual cash');

  update public.portfolios
     set cash_balance = cash_balance + p_points,
         redeemed_points_total = redeemed_points_total + p_points,
         redeemed_cash_total = redeemed_cash_total + p_points,
         updated_at = now()
   where id = v_portfolio.id
   returning * into v_portfolio;

  return jsonb_build_object(
    'already', false,
    'redemption_id', v_ledger,
    'points_redeemed', p_points,
    'cash_credited', p_points::numeric,
    'cash_balance', v_portfolio.cash_balance,
    'points_balance', public.exchange_points_balance(v_group, v_user));
end;
$$;
revoke all on function public.redeem_points(integer, text) from public, anon;
grant execute on function public.redeem_points(integer, text) to authenticated;

-- ------------------------------------------------------------
-- 7. MILESTONE CHECK on Exchange load.
--    p_quotes: [{symbol, price, as_of}, ...] for held symbols.
--    Holding milestones need no quote; profit milestones use
--    the client quote with the same freshness rule as trades.
-- ------------------------------------------------------------
create or replace function public.check_exchange_milestones(
  p_quotes jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid;
  v_pos public.stock_positions%rowtype;
  v_quote jsonb;
  v_price numeric;
  v_as_of timestamptz;
  v_total integer := 0;
  v_awards jsonb := '[]'::jsonb;
  v_pts integer;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'No group membership found'; end if;
  if p_quotes is null or jsonb_typeof(p_quotes) <> 'array'
     or jsonb_array_length(p_quotes) > 50 then
    raise exception 'Quotes must be an array of at most 50 rows';
  end if;

  for v_pos in
    select * from public.stock_positions
     where user_id = v_user and status = 'open'
     order by opened_at
  loop
    v_price := null;
    select q into v_quote from jsonb_array_elements(p_quotes) q
     where upper(coalesce(q->>'symbol', '')) = v_pos.symbol
     limit 1;
    if v_quote is not null then
      v_price := nullif(v_quote->>'price', '')::numeric;
      v_as_of := nullif(v_quote->>'as_of', '')::timestamptz;
      if v_as_of is not null and v_as_of < now() - interval '7 days' then
        v_price := null; -- stale quote: holding checks only
      end if;
    end if;
    v_pts := public.check_position_milestones(v_pos.id, v_price);
    if v_pts > 0 then
      v_total := v_total + v_pts;
      v_awards := v_awards || jsonb_build_object(
        'symbol', v_pos.symbol, 'points', v_pts);
    end if;
  end loop;

  if v_total > 0 then
    perform public.check_century_club(v_group, v_user);
  end if;
  return jsonb_build_object(
    'points_awarded', v_total,
    'awards', v_awards,
    'points_balance', public.exchange_points_balance(v_group, v_user));
end;
$$;
revoke all on function public.check_exchange_milestones(jsonb) from public, anon;
grant execute on function public.check_exchange_milestones(jsonb) to authenticated;

-- ------------------------------------------------------------
-- 8. EXCHANGE LEADERBOARDS (verified data only).
--    Holdings valued at latest cached quotes; return % uses
--    effective capital (start + redeemed + admin cash) so
--    redeeming points cannot inflate return.
-- ------------------------------------------------------------
create or replace function public.exchange_leaderboards(p_group uuid)
returns table (
  user_id uuid,
  display_name text,
  avatar_url text,
  cash_balance numeric,
  holdings_value numeric,
  total_value numeric,
  effective_capital numeric,
  return_percent numeric,
  realized_pnl numeric,
  points_balance integer,
  points_lifetime_earned integer,
  points_redeemed integer,
  holdings_count integer,
  unpriced_count integer,
  trading_suspended boolean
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
    pr.avatar_url,
    coalesce(pf.cash_balance, 2000.00),
    coalesce(sum(h.shares * c.price), 0),
    coalesce(pf.cash_balance, 2000.00) + coalesce(sum(h.shares * c.price), 0),
    coalesce(pf.starting_capital, 2000.00)
      + coalesce(pf.redeemed_cash_total, 0)
      + coalesce(pf.admin_cash_adjustment_total, 0),
    case when coalesce(pf.starting_capital, 2000.00)
              + coalesce(pf.redeemed_cash_total, 0)
              + coalesce(pf.admin_cash_adjustment_total, 0) > 0
         then round(((coalesce(pf.cash_balance, 2000.00)
                      + coalesce(sum(h.shares * c.price), 0))
                     / (coalesce(pf.starting_capital, 2000.00)
                        + coalesce(pf.redeemed_cash_total, 0)
                        + coalesce(pf.admin_cash_adjustment_total, 0))
                     - 1) * 100, 2)
         else 0 end,
    coalesce(pf.realized_pnl, 0),
    coalesce((select sum(pl.points)::integer from public.point_ledger pl
               where pl.group_id = p_group and pl.user_id = gm.user_id), 0),
    coalesce((select sum(pl.points)::integer from public.point_ledger pl
               where pl.group_id = p_group and pl.user_id = gm.user_id
                 and pl.points > 0
                 and pl.activity_type <> 'admin_adjustment'), 0),
    coalesce((select -sum(pl.points)::integer from public.point_ledger pl
               where pl.group_id = p_group and pl.user_id = gm.user_id
                 and pl.activity_type = 'exchange_redemption'), 0),
    count(h.id)::integer,
    count(h.id) filter (where c.price is null)::integer,
    coalesce(pf.trading_suspended, false)
  from public.group_members gm
  left join public.profiles pr on pr.id = gm.user_id
  left join public.portfolios pf on pf.user_id = gm.user_id
  left join public.portfolio_holdings h on h.portfolio_id = pf.id
  left join public.market_data_cache c on c.symbol = h.symbol
  where gm.group_id = p_group
  group by gm.user_id, pr.display_name, pr.avatar_url,
           pf.cash_balance, pf.starting_capital, pf.redeemed_cash_total,
           pf.admin_cash_adjustment_total, pf.realized_pnl,
           pf.trading_suspended;
end;
$$;
revoke all on function public.exchange_leaderboards(uuid) from public, anon;
grant execute on function public.exchange_leaderboards(uuid) to authenticated;

-- Brotherhood comparison (phase3) now uses effective capital too.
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
    lb.user_id, lb.display_name, lb.cash_balance, lb.holdings_value,
    lb.total_value, lb.return_percent, lb.holdings_count,
    lb.unpriced_count
  from public.exchange_leaderboards(p_group) lb
  order by lb.return_percent desc;
end;
$$;
revoke all on function public.portfolio_comparison(uuid) from public, anon;
grant execute on function public.portfolio_comparison(uuid) to authenticated;

-- Snapshot return % against effective capital.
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
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null then raise exception 'Not a member of a group'; end if;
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
  if v_recent and v_today_exists and not coalesce(p_force, false) then
    return jsonb_build_object('inserted', false, 'reason', 'throttled');
  end if;
  select coalesce(starting_capital, 2000.00)
         + coalesce(redeemed_cash_total, 0)
         + coalesce(admin_cash_adjustment_total, 0)
    into v_start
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
-- 9. ADMIN (founding admin only). Corrections are audited
--    adjustment entries — history is never silently edited.
-- ------------------------------------------------------------
create or replace function public.exchange_admin_overview()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null or not public.is_founding_admin(v_group, v_user) then
    raise exception 'Founding admin only';
  end if;
  return jsonb_build_object(
    'members', (
      select coalesce(jsonb_agg(to_jsonb(lb) order by lb.total_value desc),
                      '[]'::jsonb)
        from public.exchange_leaderboards(v_group) lb),
    'holdings', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', h_user.id,
        'display_name', h_user.display_name,
        'symbol', h.symbol, 'shares', h.shares,
        'average_cost', h.average_cost,
        'position_id', h.position_id) order by h.symbol), '[]'::jsonb)
        from public.portfolio_holdings h
        join public.portfolios pf on pf.id = h.portfolio_id
        join public.group_members gm
          on gm.user_id = pf.user_id and gm.group_id = v_group
        join public.profiles h_user on h_user.id = pf.user_id),
    'transactions', (
      select coalesce(jsonb_agg(t order by t.created_at desc), '[]'::jsonb)
        from (
          select mt.id, mt.user_id, pr.display_name, mt.symbol, mt.side,
                 mt.shares, mt.price, mt.total, mt.realized_pnl,
                 mt.points_awarded, mt.position_id, mt.created_at
            from public.market_transactions mt
            join public.profiles pr on pr.id = mt.user_id
            join public.group_members gm
              on gm.user_id = mt.user_id and gm.group_id = v_group
           order by mt.created_at desc limit 100) t),
    'rewards', (
      select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb)
        from (
          select pl.id, pl.user_id, pr.display_name, pl.activity_type,
                 pl.points, pl.symbol, pl.note,
                 pl.related_transaction_id, pl.created_at
            from public.point_ledger pl
            join public.profiles pr on pr.id = pl.user_id
           where pl.group_id = v_group
             and pl.activity_type like 'exchange\_%'
           order by pl.created_at desc limit 100) r),
    'cash_ledger', (
      select coalesce(jsonb_agg(c order by c.created_at desc), '[]'::jsonb)
        from (
          select vc.id, vc.user_id, pr.display_name, vc.entry_type,
                 vc.points_delta, vc.cash_delta, vc.cash_balance_after,
                 vc.note, vc.created_at
            from public.virtual_cash_ledger vc
            join public.profiles pr on pr.id = vc.user_id
           where vc.group_id = v_group
           order by vc.created_at desc limit 100) c),
    'audit_log', (
      select coalesce(jsonb_agg(a order by a.created_at desc), '[]'::jsonb)
        from (
          select al.id, al.admin_id, al.target_user_id, al.action,
                 al.details, al.created_at
            from public.admin_audit_log al
           where al.group_id = v_group
           order by al.created_at desc limit 100) a),
    'totals', jsonb_build_object(
      'trade_count', (
        select count(*) from public.market_transactions mt
          join public.group_members gm
            on gm.user_id = mt.user_id and gm.group_id = v_group),
      'trade_volume', (
        select coalesce(sum(mt.total), 0)
          from public.market_transactions mt
          join public.group_members gm
            on gm.user_id = mt.user_id and gm.group_id = v_group),
      'points_redeemed', (
        select coalesce(sum(redeemed_points_total), 0)
          from public.portfolios pf
          join public.group_members gm
            on gm.user_id = pf.user_id and gm.group_id = v_group),
      'open_positions', (
        select count(*) from public.stock_positions sp
         where sp.group_id = v_group and sp.status = 'open')));
end;
$$;
revoke all on function public.exchange_admin_overview() from public, anon;
grant execute on function public.exchange_admin_overview() to authenticated;

create or replace function public.admin_set_trading_suspension(
  p_user uuid, p_suspended boolean, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := auth.uid();
  v_group uuid;
begin
  if v_admin is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null or not public.is_founding_admin(v_group, v_admin) then
    raise exception 'Founding admin only';
  end if;
  if not exists (select 1 from public.group_members
                  where group_id = v_group and user_id = p_user) then
    raise exception 'Target is not a member of this group';
  end if;
  update public.portfolios
     set trading_suspended = coalesce(p_suspended, false),
         suspension_reason = case when coalesce(p_suspended, false)
                                  then nullif(trim(coalesce(p_reason, '')), '')
                                  else null end,
         updated_at = now()
   where user_id = p_user;
  if not found then raise exception 'Portfolio not found'; end if;
  insert into public.admin_audit_log
    (group_id, admin_id, target_user_id, action, details)
  values (v_group, v_admin, p_user,
          case when coalesce(p_suspended, false)
               then 'trading_suspended' else 'trading_reinstated' end,
          jsonb_build_object('reason', p_reason));
  return jsonb_build_object('user_id', p_user,
    'trading_suspended', coalesce(p_suspended, false));
end;
$$;
revoke all on function public.admin_set_trading_suspension(uuid, boolean, text)
  from public, anon;
grant execute on function public.admin_set_trading_suspension(uuid, boolean, text)
  to authenticated;

create or replace function public.admin_adjust_exchange(
  p_user uuid,
  p_points_delta integer default 0,
  p_cash_delta numeric default 0,
  p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := auth.uid();
  v_group uuid;
  v_portfolio public.portfolios%rowtype;
  v_audit uuid;
  v_balance integer;
begin
  if v_admin is null then raise exception 'Not signed in'; end if;
  v_group := public.my_group();
  if v_group is null or not public.is_founding_admin(v_group, v_admin) then
    raise exception 'Founding admin only';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'A reason is required for an audited correction';
  end if;
  if coalesce(p_points_delta, 0) = 0 and coalesce(p_cash_delta, 0) = 0 then
    raise exception 'Enter a points or cash adjustment';
  end if;
  if not exists (select 1 from public.group_members
                  where group_id = v_group and user_id = p_user) then
    raise exception 'Target is not a member of this group';
  end if;
  select * into v_portfolio from public.portfolios
   where user_id = p_user for update;
  if not found then raise exception 'Portfolio not found'; end if;
  if v_portfolio.cash_balance + coalesce(p_cash_delta, 0) < 0 then
    raise exception 'Adjustment would make virtual cash negative';
  end if;
  v_balance := public.exchange_points_balance(v_group, p_user);
  if v_balance + coalesce(p_points_delta, 0) < 0 then
    raise exception 'Adjustment would make points balance negative';
  end if;

  insert into public.admin_audit_log
    (group_id, admin_id, target_user_id, action, details)
  values (v_group, v_admin, p_user, 'exchange_adjustment',
          jsonb_build_object(
            'points_delta', coalesce(p_points_delta, 0),
            'cash_delta', coalesce(p_cash_delta, 0),
            'reason', trim(p_reason),
            'cash_before', v_portfolio.cash_balance,
            'points_before', v_balance))
  returning id into v_audit;

  if coalesce(p_points_delta, 0) <> 0 then
    insert into public.point_ledger
      (group_id, user_id, activity_type, source_table, source_id,
       points, note, awarded_by)
    values (v_group, p_user, 'admin_adjustment', 'admin_audit_log',
            v_audit, p_points_delta,
            'Admin correction: ' || trim(p_reason), v_admin);
  end if;
  if coalesce(p_cash_delta, 0) <> 0 then
    insert into public.virtual_cash_ledger
      (portfolio_id, user_id, group_id, entry_type, points_delta,
       cash_delta, cash_balance_after, note, created_by)
    values (v_portfolio.id, p_user, v_group, 'admin_adjustment',
            coalesce(p_points_delta, 0), p_cash_delta,
            v_portfolio.cash_balance + p_cash_delta,
            'Admin correction: ' || trim(p_reason), v_admin);
    update public.portfolios
       set cash_balance = cash_balance + p_cash_delta,
           admin_cash_adjustment_total =
             admin_cash_adjustment_total + p_cash_delta,
           updated_at = now()
     where id = v_portfolio.id
     returning * into v_portfolio;
  end if;

  return jsonb_build_object(
    'audit_id', v_audit,
    'user_id', p_user,
    'cash_balance', v_portfolio.cash_balance,
    'points_balance', public.exchange_points_balance(v_group, p_user));
end;
$$;
revoke all on function public.admin_adjust_exchange(uuid, integer, numeric, text)
  from public, anon;
grant execute on function public.admin_adjust_exchange(uuid, integer, numeric, text)
  to authenticated;

-- ------------------------------------------------------------
-- 10. RLS + GRANTS. New tables: owner/admin read, RPC-only writes.
--     Sensitive existing tables: revoke direct client writes
--     (RLS already blocked them; this is least-privilege depth).
-- ------------------------------------------------------------
alter table public.stock_positions enable row level security;
alter table public.virtual_cash_ledger enable row level security;
alter table public.admin_audit_log enable row level security;

drop policy if exists stock_positions_select on public.stock_positions;
create policy stock_positions_select on public.stock_positions
  for select using (
    user_id = auth.uid()
    or public.is_founding_admin(group_id, auth.uid()));

drop policy if exists virtual_cash_ledger_select on public.virtual_cash_ledger;
create policy virtual_cash_ledger_select on public.virtual_cash_ledger
  for select using (
    user_id = auth.uid()
    or public.is_founding_admin(group_id, auth.uid()));

drop policy if exists admin_audit_log_select on public.admin_audit_log;
create policy admin_audit_log_select on public.admin_audit_log
  for select using (public.is_founding_admin(group_id, auth.uid()));

grant select on public.stock_positions to authenticated;
grant select on public.virtual_cash_ledger to authenticated;
grant select on public.admin_audit_log to authenticated;
revoke insert, update, delete on public.stock_positions from authenticated;
revoke insert, update, delete on public.virtual_cash_ledger from authenticated;
revoke insert, update, delete on public.admin_audit_log from authenticated;
revoke insert, update, delete on public.portfolios from authenticated;
revoke insert, update, delete on public.portfolio_holdings from authenticated;
revoke insert, update, delete on public.market_transactions from authenticated;
revoke insert, update, delete on public.point_ledger from authenticated;
revoke insert, update, delete on public.portfolio_snapshots from authenticated;
revoke insert, update, delete on public.market_data_cache from authenticated;
revoke insert, update, delete on public.market_watch_daily from authenticated;
