# THE COMPOUND

**Built From The Ground Up.** A lifestyle built on brotherhood, culture, faith, and growth.
More Than A Lifestyle. It's a Legacy — Est. 2026.

A private digital headquarters for three lifelong friends: paper-trading
competition, game-day predictions, goals and accountability, faith,
workout accountability, business building, and a League board keeping
score on all of it. Invitation-based. Paper trading only — no real money.

This is an independent brand. No i2i Digital Solutions branding anywhere.

## Stack

- **Cloudflare Pages** — hosts this folder as a static site (no build step).
- **Supabase** — Auth, Postgres with Row Level Security, and
  server-side functions for anything that must not be tampered
  with (founding claim, invite redemption, later: trades and points).
- Plain HTML/CSS/JS + the Supabase JS client via CDN.

## What Phase 1 includes

- **Atlanta After Dark brand system** — exact palette (Midnight Black
  `#111111`, Graphite `#292929`, Atlanta Burgundy `#6B2638`, Antique Gold
  `#B89A70`, Warm Ivory `#F5F1E9`, Stone Gray `#A8A29E`), editorial serif
  headlines (Fraunces), clean sans UI (Inter), condensed stats type
  (Oswald), an architectural TC monogram (three structural columns = three
  founders) and a circular heritage seal, both inline SVG and
  single-color capable.
- **App shell** — desktop sidebar + mobile top bar/bottom nav, all sections (Dashboard, The Market, Game Day, The Season
  — admin-shared, hidden without access — The Grind, Faith, The
  Challenge, Business, The League, Live). Dashboard greets the
  member by name with honest empty states; unbuilt sections name the phase
  that builds them. No fabricated data anywhere.
- **Auth flows** wired to Supabase Auth: founding-member claim (first user
  in becomes founding admin), invite-code signup, login, logout, password
  recovery. Unauthenticated visitors see only the entry screen. If
  `config.js` still has placeholders, the site shows a "backend not
  connected yet" setup screen instead of a fake login.
- **Full database schema** (`supabase/schema.sql`) — Phase 1 tables
  (profiles, groups, group_members, invitations, preferences) plus the
  complete skeleton for every later phase, RLS on every table, seeded
  scoring rules, a trigger giving each new member a profile and a $2,000
  virtual-cash portfolio, and atomic founding-claim / invite functions.

## What Phase 2 includes

- **Dashboard** — personalized welcome, points/rank, today's goals,
  active streak, portfolio value (honest Phase 3 note until trading
  opens), League standings mini-board, daily Scripture preview, and
  the shared activity feed with comments and reactions (Respect /
  Amen / Let's Go).
- **The Grind** — create goals (category, frequency, target date,
  accountability partner), progress tracking, group challenges any
  founder can complete, streak tracking. Scoring is server-side:
  daily 10, weekly 25, monthly/long-term/custom 25 once on
  completion, seven-day streak bonus 50.
- **Faith** — daily Scripture fetched live from the public-domain
  World English Bible (bible-api.com; reference rotates daily, text
  always from the source, honest unavailable state on failure),
  mark-complete for 10 points once per day, private-by-default
  journals/reflections/favorite verses/milestones, and prayer
  intentions with shared toggle + answered tracking.
- **The League** — the one championship section (merged with
  Standings 2026-12-18, see Integrated Standings below): Overall
  Compound Standings + five leaderboards, weekly/monthly Points
  Race, points by category, recent ledger, achievements (Founding
  Member, First Rep, Seven Straight, Rooted, Century Club), Hall
  of Fame honest empty state.
- **Point integrity** (`supabase/phase2.sql`) — all awards go
  through security-definer functions (`complete_goal`,
  `complete_scripture`); clients cannot write `point_ledger`,
  `activity_feed`, completions, or achievements directly.
  Duplicate-proof via the ledger's unique source index plus
  per-day/per-period completion guards. "Today" is
  America/New_York.

### Phase 2 setup

Run `supabase/phase2.sql` once in the Supabase SQL Editor (or via
the Management API) after `schema.sql`. Idempotent — safe to
re-run. No new keys or config; deploy the updated frontend as
usual (assets are cache-busted with `?v=2`).

## What Phase 3 includes

- **The Market** — simulated paper trading on real quotes.
  Portfolio (cash from the $2,000 start, holdings with average
  cost, market value, unrealized P/L, total value, % return),
  buy/sell with order review, permanent transaction history,
  watchlists, investment research theses (10 points each,
  server-awarded), a weekly stock review (10 points once per
  ISO week), and a brotherhood comparison ranked by % return
  (names + totals only — holdings stay private). Trades execute
  through the `execute_trade` security-definer RPC, which
  re-validates cash/shares/quantity server-side and is
  idempotent per submission key.
- **Game Day** — real schedules and scores from ESPN's public
  scoreboard API (NBA, NFL, MLB, NHL, NCAA football and men's
  basketball seeded; the league selector is driven by the
  `leagues` table, so leagues can be added/deactivated without
  code changes). Predictions pick a winner with optional
  predicted score, lock at game start (RPC + RLS), can be
  edited before lock, and score server-side: correct winner
  10, margin within 5 = 20 total, exact score 50 total,
  highest only. Finals settle automatically when a member
  opens Game Day. Prediction history and a Game Day board
  (prediction points from the League ledger) included.
- **Dashboard** — portfolio card now shows real total value
  and % return from holdings at latest known quotes (labeled
  with quote as-of time; unpriced holdings flagged, never
  silently valued), plus an upcoming-games mini-list.
- **Integrity** (`supabase/phase3.sql`) — clients cannot write
  portfolios, holdings, transactions, predictions, research,
  reviews, events, or the quote cache directly; everything
  goes through RPCs. New achievements: First Position, Thesis
  Posted, Exact Call.

### Market data — honest sourcing notes

Checked 2026-12-16 from the browser's perspective:

- **Stooq** quote/history CSV: now behind a JavaScript
  bot-verification wall and sends no CORS headers — unusable
  client-side.
- **Yahoo Finance** chart API and **Nasdaq** quote API: return
  real data to curl but send no `Access-Control-Allow-Origin`
  header, so browsers block the fetch.
- **Twelve Data** (twelvedata.com): verified CORS-open
  (`Access-Control-Allow-Origin: *`) with working `quote`,
  `time_series`, and `symbol_search` endpoints. This is the
  Market's quote source. It needs a **free API key**: register
  at twelvedata.com, then paste the key into
  `assets/js/config.js` as `TWELVE_DATA_API_KEY`. The free
  tier's limits are plenty for three founders. The key is
  frontend-visible by design of the free tier and only reads
  public market data.
- **Without a key**, The Market shows an honest "market data
  not connected" state: no prices are shown, trading is
  disabled, and portfolio/watchlist/research still work from
  last cached quotes (labeled cached/stale). Prices are never
  fabricated.
- Quotes are **delayed/latest**, labeled with source and
  as-of time everywhere they appear — not a live tick feed.
- Known trust limit: the trade price comes from the client's
  quote fetch. The RPC re-validates cash, shares, quantity,
  and quote freshness server-side, but cannot re-price
  without a server-side market-data call. Acceptable for
  three founders; Phase 5 hardening could re-price via an
  Edge Function. Likewise, final scores are reported by the
  member whose Game Day load settles the event (fetched from
  ESPN client-side); the RPC validates lock/final state and
  awards exactly once.

### Phase 3b — portfolio graph + Stocks to Watch

- **Your Investments graph** (The Market) — SVG line/area chart
  of total portfolio value over time, seeded with the $2,000
  starting point at account creation, with start/current dates,
  values, and % change. Snapshots (`portfolio_snapshots`,
  private to the owner) record automatically when The Market
  loads with quotes — server-throttled to one per hour — and
  right after a trade completes. Until the first snapshot
  lands, an honest empty state explains the graph is building.
  The Dashboard portfolio card carries a mini sparkline from
  the same snapshots.
- **Stocks to Watch** (The Market) — today's top 5 movers from
  a fixed 8-symbol large-cap universe (AAPL, MSFT, NVDA, AMZN,
  GOOGL, META, JPM, COST — sized to the free tier's 8 credits/minute;
  a 12-symbol batch was verified live to 429 — V stood in for
  BRK.B, whose dot symbol is unreliable on the free tier),
  ranked by a transparent score built only from real Twelve
  Data quote fields: day % change, position in the 52-week
  range, and volume vs average volume. Each row shows price,
  day change, the data-derived reason, and Quote / + Watchlist
  actions. **This is a research list for paper trading, not
  financial advice; no returns are promised.**
- **Rate-limit design** — the scan is ONE batch quote request
  per group per day (America/New_York). The first founder to
  open The Market runs it; the result is cached in
  `market_watch_daily` via RPC (first-writer-wins) and shared
  by all three, so the free tier's ~8 credits/minute is spent
  once daily for the scan, not per person. If the scan fails
  or market data is disconnected, the last cached scan shows
  with its date, or an honest unavailable state — never
  invented picks.
- **Setup** — run `supabase/phase3b.sql` once after
  `phase3.sql` (idempotent), then deploy the frontend
  (assets cache-busted with `?v=6`).

### Phase 3 setup

1. Run `supabase/phase3.sql` once (SQL Editor or Management
   API) after `schema.sql` + `phase2.sql`. Idempotent.
2. Add the free Twelve Data key to `assets/js/config.js`
   (`TWELVE_DATA_API_KEY`) to turn on quotes and trading.
3. Deploy the updated frontend as usual (assets cache-busted
   with `?v=4`).

### Phase 3c — music removed, The Compound Challenge added

Owner decision 2026-12-16: all music functionality removed
(the Release Radar and Studio sections were never built beyond
Phase 4 empty states and schema skeleton; verified empty in
the live database before removal) and replaced with **The
Compound Challenge**, a workout accountability feature:

- **Check in** — "Did you work out today?" with workout type
  (Legs, Push, Pull, Shoulders, Arms, Full Body, Cardio,
  Sports Training, Other). One check-in per member per day
  (America/New_York), editable type same day, undo for today.
- **History + streaks** — own workout history, this-week dots
  (Monday–Sunday), current and longest consecutive-day streaks.
- **Leaderboard** — members ranked by total check-ins, current
  streak breaks ties, with this-week counts. No points are
  awarded for workouts; the board ranks consistency.
- **Feed** — check-ins post to the activity feed server-side;
  same-day type changes update the entry, undo removes it.
- **Dashboard** — a Challenge card shows today's status and
  streak.
- **Storage/API discipline** — one new table
  (`workout_checkins`), no Realtime, no photo/video uploads,
  reuses existing auth/profiles/group. The migration
  (`supabase/phase3c.sql`, idempotent) drops the eight empty
  music tables, the empty audio storage bucket, and the music
  scoring rules (guarded so ledger-referenced rules would
  survive), then creates the Challenge table, RLS, and RPCs.
  Run it once after `phase3b.sql`, then deploy the frontend
  (assets cache-busted with `?v=7`).

## What Phase 4 includes

- **Business** — ventures on a brotherhood board: each founder
  creates a venture (name, description, category/industry,
  stage Idea/Building/Launched/Growing, optional https website),
  edits and archives his own; everyone sees the board with owner
  names. Milestones per venture (title, optional target date,
  pending/done) with x/y progress. Completing a milestone banks
  **25 points once** through the `complete_milestone` RPC
  (ledger unique index makes re-awards impossible, even after a
  reopen) and posts to the feed. Clients cannot set
  `completed_at` directly.
- **Live** — scheduled live sessions: title, description,
  date/time, platform (YouTube/Twitch/Other), https stream link.
  Host edits/cancels his own; founders RSVP Going / Can't Make
  It (changeable until the event ends, enforced server-side);
  who's in shows by name. The featured event (live now, else
  next up) carries the embedded screen; other events open their
  screen on tap. **The stream runs on the platform** — The
  Compound holds the schedule, RSVPs, and screen; there is no
  native streaming. Embeds are built only from a host whitelist
  (`youtube.com`/`youtu.be` watch, shorts, live, and short
  links; `twitch.tv` channel and VOD links) — arbitrary URLs
  are never iframed and become a "Watch on …" link instead.
  "Live now" is an honest time label: start time to +3 hours.
  Event creation posts to the feed; no points for Live (none in
  the scoring spec).
- **Dashboard** — Business card (venture count, latest banked
  milestone) and Live card (next up / live now).
- **Data** — reuses the Phase 1 skeleton tables
  (`business_projects`, `business_milestones`, `live_events`,
  `live_event_attendees`) plus `category`/`website_url`/
  `platform` columns; `business_members` remains unused.
  No Realtime, no new APIs or keys.

### Phase 4 setup

Run `supabase/phase4.sql` once after `phase3c.sql`
(idempotent), then deploy the frontend (assets cache-busted
with `?v=8`).

### Phase 4b — The Season

- **The Season** — Northwestern Girls Basketball scores,
  record (computed from entered finals, with home/away
  split), results with W/L badges, and the upcoming
  schedule. Private by design: only the founding admin and
  members he grants (`season_viewers`) can see it — the nav
  item (after Game Day) is hidden for everyone else and RLS
  blocks their reads server-side. Access is checked on
  sign-in, so a newly granted member sees it at next login.
- **Admin editing** — the founding admin adds/edits/deletes
  games (date, opponent, home/away/neutral, location, tip
  time, scores; blank scores = upcoming, filled = final)
  and toggles each member's viewing access in the section.
  Granted viewers are read-only. No points, no feed
  entries, no Realtime.
- **Dashboard** — viewers (and the admin) get a Season card
  with the record and next game; nobody else sees it.
- **Seed** — `supabase/phase4b.sql` seeds the verified
  2026-27 results (5-1 entering Dec 16, 2026) and schedule
  only if the group has no games yet, so re-running never
  duplicates or overwrites edits. Run it once after
  `phase4.sql` (idempotent), then deploy the frontend
  (assets cache-busted with `?v=9`).

## Stock Market Exchange (merge build, 2026-12-18)

The Market is now **The Exchange** — a merge, not a reset. Existing
portfolios ($2,000 start), cash, holdings, transactions, and point
balances were preserved; nobody restarted at 20 points / $0.

- **Dashboard** — portfolio value, virtual cash, Compound Points,
  realized/unrealized P/L, return % (against effective capital:
  start + redeemed + admin cash adjustments, so redeeming points
  cannot inflate return), holdings, recent activity, search by
  ticker or company name, quick buy/sell with dollar-or-shares
  fractional entry and confirmation (sell shows estimated realized
  P/L). Simulated trading, delayed Twelve Data quotes with as-of
  timestamps.
- **Rewards** (server-side, duplicate-proof): one-time 20-point
  Exchange welcome on first visit; buy new position +2 (adds +0);
  profitable sell +5 (partial sales proportional —
  round(5 × fraction sold), minimum 1, cumulative cap 5 per
  position); loss sell +0, never deducted; hold 7d +2 / 30d +5;
  position profit 5% +3 / 10% +5; full profitable close +3 cycle
  bonus. Holding/profit milestones check on Exchange load and at
  trade time via RPC (no cron).
- **Redemption** — points and virtual cash are separate balances;
  redeem any amount 1:1 (20 pts = $20), irreversible, RPC-secured,
  no negative balances. Redeeming spends available points but does
  not erase League standing (standings exclude redemptions).
- **Rewards Center + Activity History** — available/lifetime/
  redeemed points, full reward history (date, activity, ticker,
  points, transaction id), unified trades/rewards/redemptions ledger.
- **Leaderboards** — Top Portfolio / Best Returns / Top Earners
  tabs from verified data; holdings detail stays private.
- **Admin** (founding admin only) — all member portfolios,
  balances, transactions, rewards, market totals, trading
  suspension toggle, and corrections only as audited adjustment
  entries (`admin_audit_log`); history is never silently edited.
- **Data** (`supabase/exchange.sql`, idempotent) — extends existing
  tables; adds `stock_positions` (lifecycle: opened_at, milestone
  flags, realized P/L), `virtual_cash_ledger`, `admin_audit_log`,
  suspension + realized/redeemed columns on `portfolios`, and
  symbol/transaction columns on `point_ledger`. Historical trades
  were backfilled into lifecycle positions with realized P/L and
  **no retroactive points**; open positions keep future milestone
  eligibility. Spec tables map onto existing ones (see header of
  exchange.sql). New tables: RLS + select grants, RPC-only writes.
- **Setup** — run `supabase/exchange.sql` once after phase4b.sql,
  deploy frontend (assets cache-busted `?v=11`).

## Integrated Standings (2026-12-18)

One **Overall Compound Score** (0–100) per member, computed
server-side (`supabase/standings.sql`), shown at the top of
**The League** (League and Standings merged into one section
2026-12-18 — single nav entry; the old all-time League board was
removed because it duplicated the Point Leader tab, while the
weekly/monthly Points Race, category breakdown, recent ledger,
achievements, and Hall of Fame were kept below the standings)
and on the Dashboard:

`Overall = Points × 50% + Stock × 30% + Consistency × 20%`
(weights admin-adjustable with a required reason + audit entry).

- **Points (50%)** — lifetime eligible points earned (positive
  ledger awards, excluding admin corrections) on a log curve
  capped at 500: `100 × ln(1+earned) / ln(1+500)`. Redeeming
  points never reduces lifetime earned, so redemption cannot
  lower the score.
- **Stock (30%)** — % return on effective capital (starting +
  redeemed + admin cash; holdings at latest cached quotes, so
  standings spend no Twelve Data credits), mapped −20% → 0,
  0% → 50, +20% → 100. Depositing virtual cash raises the
  denominator with the numerator, so it cannot inflate return.
- **Consistency (20%)** — active days in the trailing 28 days
  (America/New_York) vs a 20-day target, prorated for members
  who joined inside the window. An active day is a workout
  check-in, goal completion, Scripture completion, Game Day
  prediction, or completed business milestone — existing
  records only.

Separate boards: Overall Compound, Stock Market (best % return),
Top Investor (portfolio value), Point Leader (lifetime points),
Most Consistent. Daily snapshots (`standings_snapshots`,
idempotent per ET day, recorded on League/Dashboard load)
drive rank movement and previous rank; history is preserved.
Standings expose scores/ranks/totals only — holdings and cash
detail stay private. Admin (founding admin only) sees category
inputs, ranking history, unusual-change flags (≥15 overall
points vs previous snapshot), and weight/cap settings; score
corrections go through the existing audited Exchange adjustment,
never hand-edited scores. Run `supabase/standings.sql` once after
exchange.sql (idempotent; backfills today's snapshot), deploy
frontend `?v=12` (merged League layout `?v=13`, no schema change).

## Member Identity + Promotion Ladder (2026-12-18)

Every member gets a jersey and an earned position
(`supabase/identity.sql`, run after standings.sql, idempotent;
frontend `?v=14`):

- **My Jersey** — jersey number 0–99 (unique per group, friendly
  conflict error), accent color from the Atlanta After Dark
  palette, display title, and a short quote. Own profile only,
  RPC-written; earned fields cannot be self-assigned.
- **Compound avatar creator (primary)** — layered inline-SVG
  builder, no external assets: 6 skin tones, hairstyles (bald,
  buzz, waves, twists, locs, afro, fade), facial hair (clean,
  beard, goatee, mustache), jersey variants (burgundy, black,
  gold, ivory) with the member's jersey number rendered on the
  chest, accessories (chain, cap, shades, earrings — mixable),
  and backgrounds (heritage seal, skyline, court, columns,
  plain). Selections store as validated JSON (`avatar_config`)
  and render everywhere: League standings, feed, Challenge
  leaderboard, Dashboard, sidebar, and profile. Live preview
  in the picker, mobile-friendly chips/swatches.
- **Photo avatar (optional, secondary)** — private
  `compound-avatars` Storage bucket, JPEG/PNG/WebP, 2 MB max,
  path `<group>/<user>/avatar-*`; group members read via signed
  URLs, only the owner writes their folder, founding admin can
  delete on reset. A photo replaces the creator render until
  removed.
- **Promotion ladder** — Rookie → Prospect (overall 25 /
  lifetime 25 / 1 active day) → Starter (45/50/3) → Captain
  (65/60/3) → All-Star (78/150/10) → Legend (90/400/50). All
  three thresholds (overall score, lifetime points, all-time
  active days — same signals as consistency) must be met.
  Server-computed in `check_promotions()` on app load;
  promotions record once per rank (`promotion_events`),
  mirror as a 0-point ledger row, and post to the feed. No
  points bonus (it would feed back into the standings that
  earned it). **Highest rank earned is locked — no demotion**
  when the current score dips; progress to the next rank shows
  current-metric gaps. At launch TJ and Jerrell land at
  Captain, Brandon at Rookie.
- **Founder seal** — separate from rank, permanent for members
  holding the founding-member achievement, shown on the avatar.
- **Profile modal** — tap any avatar: jersey, rank, title/quote,
  overall + category bars, next-rank progress, badges, streak,
  ventures, promotion history, recent activity.
- **Admin** — identity correction/reset (jersey, title, quote,
  photo) with required reason + `admin_audit_log` entry; rank
  is computed and cannot be hand-edited.


## Setup (one time)

1. **Create the Supabase project.** supabase.com → New project → name it
   `the-compound` (its own project, separate from any business data).
   Save the database password somewhere safe.
2. **Run the schema.** Supabase Dashboard → SQL Editor → paste the entire
   contents of `supabase/schema.sql` → Run. It is safe to re-run.
3. **Connect the frontend.** Dashboard → Project Settings → API → copy the
   Project URL and the `anon` public key into `assets/js/config.js`.
   The anon key is safe in frontend code — Row Level Security protects the
   data. **Never** put the `service_role` key in this folder.
4. **Auth settings (recommended).** Dashboard → Authentication → Providers
   → Email: keep "Confirm email" on. Authentication → URL Configuration:
   set the Site URL to your Pages URL once deployed.
5. **Deploy to Cloudflare Pages.** Push this folder to a GitHub repo, then
   Cloudflare Dashboard → Workers & Pages → Create → **Pages** (use the
   "Continue to Pages" / "Get started" link — do **not** create a Worker)
   → Import an existing Git repository → pick the repo. Framework preset:
   None. Build command: *(leave empty)*. Output directory: `/` (root).
   The `_redirects` file handles SPA fallback.
6. **Claim founding admin.** Open the site, use "Claim Founding Spot,"
   confirm your email if asked, sign in, and claim. First one in is
   founding admin — do this before sending anyone the link.
7. **Invite the other two founders.** Generate one one-time code per
   founder (14-day expiry). Until The Office UI lands in a later phase,
   run this in the Supabase SQL Editor (replace the group id — find it in
   Table Editor → groups):

   ```sql
   select public.create_invite_code('<group-id>');
   ```

   Run it twice, send each founder his own code separately. They sign up
   under "Invite Code."
8. **Custom domain (optional, whenever).** Pages project → Custom domains
   → add your domain and follow the DNS prompts.

## Roadmap

- **Phase 1 — Foundation** *(this)*: brand, shell, auth, schema, RLS.
- **Phase 2 — Core** *(built)*: Dashboard feed/comments/reactions, The
  Grind goals and streaks, Faith daily Scripture/journals/prayers, The
  League point ledger and championship board.
- **Phase 3 — Competition** *(built)*: The Market paper trading on
  real quotes (Twelve Data; honest unavailable state without a
  key), Game Day ESPN schedules and lock-at-start predictions
  scored 10/20/50.
- **Phase 4 — Business + Live** *(built)*: Business
  ventures/milestones (25 points per milestone, once), Live
  events with RSVPs and whitelisted YouTube/Twitch embeds.
  (Music sections removed by owner decision 2026-12-16; The
  Compound Challenge workout accountability shipped in Phase 3c
  instead.)
- **Phase 5 — Polish/admin** *(remaining)*: notifications,
  admin controls (The Office — invite-code UI), integration
  health, mobile pass, security hardening (server-side
  re-pricing), custom domain if wanted.

## Ground rules (from the master spec)

- Never fabricate prices, scores, or Scripture. Missing data
  shows an honest unavailable state.
- Points, trades, and prediction scoring are server-side only; the client
  can never edit balances, outcomes, or history.
- Private journals and prayers stay private unless the member shares them.
- No i2i branding or neon lime, ever. Atlanta After Dark only.

*Different paths. One Compound.*
