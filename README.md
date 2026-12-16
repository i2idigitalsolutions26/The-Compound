# THE COMPOUND

**Built From The Ground Up.** Roots. Ambition. Culture.
More Than A Lifestyle. It's a Legacy — Est. 2026.

A private digital headquarters for three lifelong friends: paper-trading
competition, game-day predictions, goals and accountability, faith, music
discovery and production, business building, and a League board keeping
score on all of it. Invitation-based. Paper trading only — no real money.

This is an independent brand. No i2i Digital Solutions branding anywhere.

## Stack

- **Cloudflare Pages** — hosts this folder as a static site (no build step).
- **Supabase** — Auth, Postgres with Row Level Security, Storage for Studio
  audio, and server-side functions for anything that must not be tampered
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
- **App shell** — desktop sidebar + mobile top bar/bottom nav, all ten
  sections (Dashboard, The Market, Game Day, The Grind, Faith, Release
  Radar, The Studio, Business, The League, Live). Dashboard greets the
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
- **The League** — championship board (all-time / weekly / monthly,
  antique gold for #1), points by category, recent ledger,
  achievements (Founding Member, First Rep, Seven Straight, Rooted,
  Century Club), Hall of Fame honest empty state.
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
- **Phase 3 — Competition**: The Market paper trading on real prices,
  Game Day schedules and lock-at-start predictions scored 10/20/50.
- **Phase 4 — Creative**: Release Radar, The Studio uploads/playback,
  Business ventures/milestones, Live events.
- **Phase 5 — Polish**: notifications, admin controls (The Office),
  integration health, mobile pass, security testing.

## Ground rules (from the master spec)

- Never fabricate prices, scores, releases, or Scripture. Missing data
  shows an honest unavailable state.
- Points, trades, and prediction scoring are server-side only; the client
  can never edit balances, outcomes, or history.
- Private journals and prayers stay private unless the member shares them.
- No i2i branding or neon lime, ever. Atlanta After Dark only.

*Different paths. One Compound.*
