// ============================================================
// THE COMPOUND — Phases 1-4
// Dashboard feed · The Grind · Faith · The League ·
// The Market paper trading · Game Day predictions ·
// The Compound Challenge workout accountability ·
// Business ventures/milestones · Live events/RSVPs ·
// The Season (admin-shared team scores/schedule).
// (Music sections removed by owner decision 2026-12-16.)
// Phase 1 foundation (brand, shell, auth) preserved.
// Points, trades, and prediction scoring are server-side only
// (supabase/phase2.sql + phase3.sql) — this client never
// writes the ledger, balances, or outcomes.
// ============================================================
"use strict";

const SECTIONS = [
  { id: "dashboard",    label: "Dashboard",    phase: 2, blurb: "The private headquarters: activity feed, daily focus, and the state of the brotherhood at a glance." },
  { id: "market",       label: "The Exchange", phase: 3, blurb: "The Compound Stock Market Exchange: simulated trading on real prices, Compound Points for verified trading activity, and a brotherhood leaderboard. No real money, ever." },
  { id: "gameday",      label: "Game Day",     phase: 3, blurb: "Real schedules, predictions that lock at game time, scored 10 / 20 / 50. No invented scores, ever." },
  { id: "season",       label: "The Season",   phase: 4, blurb: "Northwestern Girls Basketball — scores, record, and schedule, shared by the founding admin with selected members." },
  { id: "grind",        label: "The Grind",    phase: 2, blurb: "Goals, streaks, and accountability. Daily goals 10 points, weekly 25, seven-day streak 50." },
  { id: "faith",        label: "Faith",        phase: 2, blurb: "Daily Scripture from a licensed source, private journals, and prayer intentions you control." },
  { id: "challenge",    label: "The Challenge",phase: 3, blurb: "The Compound Challenge: check in your workout, protect the streak, climb the board." },
  { id: "business",     label: "Business",     phase: 4, blurb: "Ventures, milestones, and practical accountability for building something real." },
  { id: "league",       label: "The League",   phase: 2, blurb: "One championship board: Overall Compound Standings (points, stock performance, consistency), every leaderboard, achievements, and the permanent point ledger." },
  { id: "profile",      label: "My Jersey",    phase: 5, blurb: "Your jersey number, Compound avatar creator, and earned position on the promotion ladder: Rookie to Legend." },
  { id: "live",         label: "Live",         phase: 4, blurb: "Scheduled sessions, watch parties, and shared experiences with RSVPs." },
];
const LIVE_SECTIONS = ["dashboard", "market", "gameday", "season", "grind", "faith", "challenge", "business", "league", "profile", "live"];

const $ = (sel) => document.querySelector(sel);
const cfg = window.COMPOUND_CONFIG || {};
const configured =
  cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes("YOUR-PROJECT-REF") &&
  cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes("YOUR_");

let sb = null;
let currentUser = null;
let currentProfile = null;
let currentMembership = null;
let activeSection = "dashboard";
let seasonAccess = false; // founding admin, or granted in season_viewers
let leaguePeriod = "week";
let exchangeBoard = "portfolio";
let standingsBoard = "overall";

/* ---------------- small helpers ---------------- */
function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function groupId() { return currentMembership && currentMembership.group_id; }
function myName() {
  return (currentProfile && currentProfile.display_name) ||
    (currentUser && currentUser.email) || "Founder";
}
function todayET() {
  // Group timezone, matching the server functions.
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}
function fmtWhen(ts) {
  const d = new Date(ts);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + "m ago";
  if (mins < 1440) return Math.round(mins / 60) + "h ago";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function loadingHTML(label) {
  return `<div class="empty"><h3>${esc(label)}</h3><p>Pulling the real numbers…</p></div>`;
}
function errorHTML(err) {
  const msg = (err && err.message) || String(err);
  const hint = /function|rpc|schema cache/i.test(msg)
    ? " If a phase was just deployed, its supabase/phaseN.sql may still need to be run."
    : "";
  return `<div class="empty"><h3>Something didn't load</h3>
    <p>${esc(msg)}${hint}</p></div>`;
}
function toast(text, ok) {
  let el = $("#toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.className = "toast show" + (ok === false ? " error" : "");
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = "toast"; }, 4200);
}

/* ---------------- entry screen wiring ---------------- */
function showEntry(cardId) {
  $("#shell").classList.add("hidden");
  $("#entry").classList.remove("hidden");
  ["setup-card", "auth-card", "join-card"].forEach((id) =>
    $("#" + id).classList.toggle("hidden", id !== cardId));
}

document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b === btn));
    ["login", "claim", "invite"].forEach((t) =>
      $("#form-" + t).classList.toggle("hidden", t !== btn.dataset.tab));
  });
});

function setMsg(id, text, ok) {
  const el = $("#" + id);
  el.textContent = text || "";
  el.className = "form-msg " + (text ? (ok ? "ok" : "error") : "");
}
function busy(form, on) {
  form.querySelectorAll("button").forEach((b) => (b.disabled = on));
}

/* ---------------- auth flows (Phase 1, unchanged) ---------------- */
async function signUp(email, password, displayName) {
  const { data, error } = await sb.auth.signUp({
    email, password,
    options: { data: { display_name: displayName } },
  });
  if (error) throw error;
  return data; // session is null when email confirmation is required
}

async function afterAuth() {
  const { data: profile } = await sb
    .from("profiles").select("*").eq("id", currentUser.id).maybeSingle();
  currentProfile = profile;
  const { data: membership } = await sb
    .from("group_members")
    .select("*, groups(name)")
    .eq("user_id", currentUser.id)
    .order("joined_at", { ascending: true })
    .limit(1).maybeSingle();
  currentMembership = membership;
  if (membership) {
    await checkSeasonAccess();
    await loadIdentityRoster(true);
    renderShell();
  }
  else showEntry("join-card");
}

function wireAuthForms() {
  $("#form-login").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("login-msg", "");
    const { error } = await sb.auth.signInWithPassword({
      email: $("#login-email").value.trim(),
      password: $("#login-password").value,
    });
    busy(e.target, false);
    if (error) setMsg("login-msg", error.message);
  });

  $("#forgot-btn").addEventListener("click", async () => {
    const email = $("#login-email").value.trim();
    if (!email) return setMsg("login-msg", "Enter your email above first, then tap Forgot password.");
    const { error } = await sb.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname,
    });
    setMsg("login-msg", error ? error.message : "Password reset email sent — check your inbox.", !error);
  });

  $("#form-claim").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("claim-msg", "");
    try {
      const data = await signUp($("#claim-email").value.trim(), $("#claim-password").value, $("#claim-name").value.trim());
      if (!data.session) {
        setMsg("claim-msg", "Account created. Confirm your email, sign in, then tap “Claim Founding Admin.”", true);
      } else {
        const { error } = await sb.rpc("claim_founding_admin");
        if (error) throw error;
        await afterAuth();
      }
    } catch (err) { setMsg("claim-msg", err.message); }
    busy(e.target, false);
  });

  $("#form-invite").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("invite-msg", "");
    try {
      const code = $("#invite-code").value.trim().toUpperCase();
      const data = await signUp($("#invite-email").value.trim(), $("#invite-password").value, $("#invite-name").value.trim());
      if (!data.session) {
        setMsg("invite-msg", "Account created. Confirm your email, sign in, then redeem your invite code.", true);
      } else {
        const { error } = await sb.rpc("redeem_invite_code", { p_code: code });
        if (error) throw error;
        await afterAuth();
      }
    } catch (err) { setMsg("invite-msg", err.message); }
    busy(e.target, false);
  });

  $("#join-claim-btn").addEventListener("click", async () => {
    setMsg("join-msg", "");
    const { error } = await sb.rpc("claim_founding_admin");
    if (error) setMsg("join-msg", error.message);
    else await afterAuth();
  });
  $("#join-redeem-btn").addEventListener("click", async () => {
    setMsg("join-msg", "");
    const code = $("#join-code").value.trim().toUpperCase();
    if (!code) return setMsg("join-msg", "Enter your invite code first.");
    const { error } = await sb.rpc("redeem_invite_code", { p_code: code });
    if (error) setMsg("join-msg", error.message);
    else await afterAuth();
  });
  $("#join-signout-btn").addEventListener("click", () => sb.auth.signOut());
  document.querySelectorAll("[data-signout]").forEach((b) =>
    b.addEventListener("click", () => sb.auth.signOut()));
}

/* ---------------- shell rendering ---------------- */
function roleLabel(role) {
  return { founding_admin: "Founding Admin", admin: "Admin", member: "Founding Member" }[role] || "Member";
}

function isFoundingAdmin() {
  return !!(currentMembership && currentMembership.role === "founding_admin");
}
// The Season is private: founding admin always sees it; other
// members only when the admin granted them a season_viewers row.
// Checked on sign-in (afterAuth); RLS enforces it server-side
// regardless of what the nav shows. Pre-migration, non-admins
// simply don't see the section.
async function checkSeasonAccess() {
  if (isFoundingAdmin()) { seasonAccess = true; return seasonAccess; }
  try {
    const { data, error } = await sb.from("season_viewers")
      .select("user_id")
      .eq("group_id", groupId()).eq("user_id", currentUser.id)
      .maybeSingle();
    seasonAccess = !error && !!data;
  } catch (e) { seasonAccess = false; }
  return seasonAccess;
}

function renderShell() {
  $("#entry").classList.add("hidden");
  $("#shell").classList.remove("hidden");
  renderShellIdentity();

  const side = $("#side-nav"), bottom = $("#bottom-nav");
  side.innerHTML = ""; bottom.innerHTML = "";
  SECTIONS.filter((s) => s.id !== "season" || seasonAccess)
    .forEach((s, i) => {
    const b = document.createElement("button");
    b.innerHTML = `<span class="num">${String(i + 1).padStart(2, "0")}</span>${s.label}`;
    b.dataset.section = s.id;
    b.addEventListener("click", () => goTo(s.id));
    side.appendChild(b);
    const m = document.createElement("button");
    m.textContent = s.label.replace("The ", "");
    m.dataset.section = s.id;
    m.addEventListener("click", () => goTo(s.id));
    bottom.appendChild(m);
  });
  goTo(activeSection);
}

function goTo(id) {
  if (id === "season" && !seasonAccess) id = "dashboard";
  activeSection = id;
  document.querySelectorAll("[data-section]").forEach((b) =>
    b.classList.toggle("active", b.dataset.section === id));
  const main = $("#main");
  window.scrollTo({ top: 0 });
  const render = {
    dashboard: renderDashboard,
    market: renderMarket,
    gameday: renderGameDay,
    season: renderSeason,
    grind: renderGrind,
    faith: renderFaith,
    challenge: renderChallenge,
    business: renderBusiness,
    league: renderLeague,
    profile: renderProfile,
    live: renderLive,
  }[id];
  if (!render) {
    main.innerHTML = emptyStateHTML(SECTIONS.find((x) => x.id === id));
    return;
  }
  main.innerHTML = loadingHTML("Loading " +
    SECTIONS.find((x) => x.id === id).label);
  render(main).catch((err) => { main.innerHTML = errorHTML(err); });
}

function emptyStateHTML(s) {
  return `
    <div class="eyebrow">The Compound · Phase ${s.phase}</div>
    <h2 class="page-title">${s.label}</h2>
    <p class="page-sub">${s.blurb}</p>
    <div class="rule"></div>
    <div class="empty">
      <svg class="seal" aria-hidden="true"><use href="#tc-seal"/></svg>
      <h3>Coming in Phase ${s.phase}</h3>
      <p>This section is part of the foundation already — its database tables and security rules are in place. The experience itself is built in Phase ${s.phase}, with real data only.</p>
      <span class="phase-tag" style="display:inline-block;margin-top:16px;font-family:var(--condensed);letter-spacing:.18em;font-size:.64rem;color:var(--gold);border:1px solid rgba(184,154,112,.45);border-radius:99px;padding:3px 10px;text-transform:uppercase">Phase ${s.phase}</span>
    </div>`;
}

function pageHead(eyebrow, title, sub) {
  return `<div class="eyebrow">${esc(eyebrow)}</div>
    <h2 class="page-title">${esc(title)}</h2>
    <p class="page-sub">${esc(sub)}</p><div class="rule"></div>`;
}

/* ---------------- shared data ---------------- */
async function loadRoster() {
  const { data, error } = await sb.from("group_members")
    .select("user_id, role, joined_at, profiles(display_name)")
    .eq("group_id", groupId())
    .order("joined_at", { ascending: true });
  if (error) throw error;
  if (!Object.keys(identityByUser).length) await loadIdentityRoster(false);
  return (data || []).map((m) => {
    const ident = identityOf(m.user_id,
      (m.profiles && m.profiles.display_name) || "Founder");
    return {
      ...ident,
      user_id: m.user_id,
      role: m.role,
      name: ident.display_name
        || (m.profiles && m.profiles.display_name) || "Founder",
    };
  });
}
async function loadLedger(limit) {
  const { data, error } = await sb.from("point_ledger")
    .select("*").eq("group_id", groupId())
    .order("created_at", { ascending: false })
    .limit(limit || 500);
  if (error) throw error;
  return data || [];
}
function standings(roster, ledger, since) {
  const totals = {};
  roster.forEach((m) => { totals[m.user_id] = 0; });
  ledger.forEach((row) => {
    if (row.activity_type === "exchange_redemption") return;
    if (since && new Date(row.created_at) < since) return;
    if (totals[row.user_id] == null) totals[row.user_id] = 0;
    totals[row.user_id] += row.points;
  });
  return roster
    .map((m) => ({ ...m, points: totals[m.user_id] || 0 }))
    .sort((a, b) => b.points - a.points);
}
const ACTIVITY_LABELS = {
  daily_goal: "Daily goals", weekly_goal: "Weekly goals",
  seven_day_streak: "Streak bonuses", daily_scripture: "Daily Scripture",
  correct_winner: "Game Day picks", winner_margin_within_5: "Game Day picks",
  exact_score: "Game Day picks", business_milestone: "Business",
  weekly_stock_review: "The Exchange", research_thesis: "The Exchange",
  exchange_welcome: "The Exchange", exchange_buy: "The Exchange",
  exchange_sell_profit: "The Exchange", exchange_hold_7: "The Exchange",
  exchange_hold_30: "The Exchange", exchange_profit_5: "The Exchange",
  exchange_profit_10: "The Exchange", exchange_cycle_bonus: "The Exchange",
  exchange_redemption: "The Exchange", admin_adjustment: "Admin correction",
  rank_promotion: "Promotion",
};
const EXCHANGE_ACTIVITY_LABELS = {
  exchange_welcome: "Exchange welcome grant",
  exchange_buy: "Opened a new position",
  exchange_sell_profit: "Sold at a profit",
  exchange_hold_7: "Held a position 7 days",
  exchange_hold_30: "Held a position 30 days",
  exchange_profit_5: "Position reached 5% profit",
  exchange_profit_10: "Position reached 10% profit",
  exchange_cycle_bonus: "Profitable cycle bonus",
  exchange_redemption: "Redeemed points for virtual cash",
  admin_adjustment: "Audited admin correction",
  weekly_stock_review: "Weekly stock review",
  research_thesis: "Research thesis",
};

/* ---------------- daily Scripture (World English Bible) ----------------
   Public-domain translation, fetched live from bible-api.com.
   The reference rotates deterministically by day of year; the
   verse TEXT always comes from the source — never written here.
   On any failure we show an honest unavailable state. */
const SCRIPTURE_REFS = [
  "Joshua 1:9", "Psalms 46:1", "Proverbs 3:5", "Isaiah 40:31",
  "Jeremiah 29:11", "Micah 6:8", "Matthew 6:33", "John 3:16",
  "Romans 8:28", "Romans 12:2", "1 Corinthians 16:14", "Galatians 6:9",
  "Ephesians 4:32", "Philippians 4:13", "Colossians 3:23", "Hebrews 11:1",
  "James 1:5", "1 Peter 5:7", "Psalms 23:1", "Psalms 27:1",
  "Psalms 90:12", "Psalms 118:24", "Psalms 119:105", "Psalms 121:1",
  "Proverbs 16:3", "Proverbs 27:17", "Ecclesiastes 4:9", "Isaiah 41:10",
  "Lamentations 3:22", "Matthew 5:16", "Matthew 11:28", "Mark 10:27",
  "Luke 1:37", "John 15:13", "Acts 1:8", "Romans 5:8",
  "1 Corinthians 13:4", "2 Corinthians 5:7", "Galatians 5:22",
  "Ephesians 6:10", "Philippians 4:6", "2 Timothy 1:7", "Hebrews 12:1",
  "James 1:2", "1 John 4:19", "Genesis 1:1", "Deuteronomy 31:8",
  "Psalms 19:14", "Proverbs 4:23", "Isaiah 43:2", "Matthew 22:37",
  "John 14:6", "Romans 15:13", "1 Corinthians 10:31", "Colossians 3:17",
];
function todaysRef() {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const start = new Date(now.getFullYear(), 0, 0);
  const day = Math.floor((now - start) / 86400000);
  return SCRIPTURE_REFS[day % SCRIPTURE_REFS.length];
}
let scriptureCache = null;
async function fetchScripture() {
  if (scriptureCache && scriptureCache.date === todayET()) return scriptureCache;
  const ref = todaysRef();
  const res = await fetch(
    "https://bible-api.com/" + encodeURIComponent(ref) + "?translation=web");
  if (!res.ok) throw new Error("Scripture source unavailable (" + res.status + ")");
  const data = await res.json();
  if (!data.text || !data.reference) throw new Error("Scripture source returned no verse");
  scriptureCache = {
    date: todayET(),
    reference: data.reference,
    text: data.text.trim().replace(/\s+/g, " "),
    translation: data.translation_name || "World English Bible",
  };
  return scriptureCache;
}
function chapterRefOf(reference) {
  return reference.replace(/:\d+.*$/, "").trim();
}
function verseNumOf(reference) {
  const m = reference.match(/:(\d+)/);
  return m ? Number(m[1]) : null;
}
let chapterCache = null;
async function fetchChapter(reference) {
  const chapterRef = chapterRefOf(reference);
  if (chapterCache && chapterCache.chapterRef === chapterRef) return chapterCache;
  const res = await fetch(
    "https://bible-api.com/" + encodeURIComponent(chapterRef) + "?translation=web");
  if (!res.ok) throw new Error("Scripture source unavailable (" + res.status + ")");
  const data = await res.json();
  if (!data.verses || !data.verses.length) throw new Error("Scripture source returned no chapter");
  chapterCache = {
    chapterRef,
    reference: data.reference || chapterRef,
    translation: data.translation_name || "World English Bible",
    verses: data.verses.map((v) => ({
      verse: v.verse,
      text: String(v.text || "").trim().replace(/\s+/g, " "),
    })),
  };
  return chapterCache;
}
async function scriptureDoneToday() {
  const { data } = await sb.from("scripture_completions")
    .select("id").eq("user_id", currentUser.id)
    .eq("completed_on", todayET()).maybeSingle();
  return !!data;
}
function scriptureCardHTML(verse, done, compact) {
  if (!verse) {
    return `<article class="card scripture-card"><h3>Daily Scripture</h3>
      <p class="note" style="margin-top:10px">Today's verse couldn't be reached from its source just now. No placeholder text — check back in a bit.</p></article>`;
  }
  return `<article class="card scripture-card"><h3>Daily Scripture</h3>
    <blockquote class="verse">“${esc(verse.text)}”</blockquote>
    <div class="verse-ref">${esc(verse.reference)} · ${esc(verse.translation)} (public domain)</div>
    ${done
      ? `<div class="done-note">Completed today · +10 points banked</div>`
      : `<button class="btn small" data-action="complete-scripture">Mark Complete · +10</button>`}
    <button class="btn ghost small" data-action="read-chapter">Read Full Chapter · ${esc(chapterRefOf(verse.reference))}</button>
    ${compact ? `<button class="btn ghost small" data-action="goto" data-target="faith">Open Faith</button>` : ""}
    <div class="chapter-reader hidden" data-chapter-reader></div>
  </article>`;
}

/* ---------------- activity feed ---------------- */
const REACTIONS = [
  ["respect", "Respect"], ["amen", "Amen"], ["lets_go", "Let's Go"],
];
async function loadFeed() {
  const { data: feed, error } = await sb.from("activity_feed")
    .select("*").eq("group_id", groupId())
    .order("created_at", { ascending: false }).limit(30);
  if (error) throw error;
  const ids = (feed || []).map((f) => f.id);
  let comments = [], reactions = [];
  if (ids.length) {
    const c = await sb.from("comments").select("*")
      .eq("target_table", "activity_feed").in("target_id", ids)
      .order("created_at", { ascending: true });
    if (c.error) throw c.error;
    comments = c.data || [];
    const r = await sb.from("reactions").select("*")
      .eq("target_table", "activity_feed").in("target_id", ids);
    if (r.error) throw r.error;
    reactions = r.data || [];
  }
  return { feed: feed || [], comments, reactions };
}
function feedHTML(bundle, roster) {
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };
  const identOf = (id) => roster.find((x) => x.user_id === id)
    || identityOf(id, nameOf(id));
  if (!bundle.feed.length) {
    return `<div class="empty"><h3>The feed is quiet — for now</h3>
      <p>Complete a goal in The Grind or today's Scripture in Faith and it lands here for the brotherhood. Real activity only, nothing staged.</p></div>`;
  }
  return bundle.feed.map((item) => {
    const itemComments = bundle.comments.filter((c) => c.target_id === item.id);
    const itemReactions = bundle.reactions.filter((r) => r.target_id === item.id);
    const reactionBtns = REACTIONS.map(([key, label]) => {
      const mine = itemReactions.some((r) => r.reaction === key && r.user_id === currentUser.id);
      const count = itemReactions.filter((r) => r.reaction === key).length;
      return `<button class="chip${mine ? " on" : ""}" data-action="react"
        data-id="${item.id}" data-reaction="${key}">${label}${count ? " · " + count : ""}</button>`;
    }).join("");
    const commentRows = itemComments.map((c) => `
      <div class="comment">${memberButton(identOf(c.author_id), "xs")}<strong>${esc(nameOf(c.author_id))}</strong>
      <span>${esc(c.body)}</span><time>${fmtWhen(c.created_at)}</time></div>`).join("");
    const actor = identOf(item.actor_id);
    return `<article class="card feed-item">
      <div class="feed-head">${memberButton(actor, "sm")}
      <span class="feed-head-text"><strong>${esc(item.headline)}</strong>
      <small>${esc(memberIdentityLine(actor))}</small></span>
      <time>${fmtWhen(item.created_at)}</time></div>
      ${item.body ? `<p class="note">${esc(item.body)}</p>` : ""}
      <div class="feed-actions">${reactionBtns}
        <button class="chip" data-action="toggle-comments" data-id="${item.id}">
          Comments${itemComments.length ? " · " + itemComments.length : ""}</button>
      </div>
      <div class="comments hidden" id="comments-${item.id}">
        ${commentRows || `<p class="note">No comments yet.</p>`}
        <form class="comment-form" data-comment-form="${item.id}">
          <input type="text" maxlength="4000" placeholder="Say something…" required>
          <button class="btn small" type="submit">Post</button>
        </form>
      </div>
    </article>`;
  }).join("");
}

/* ---------------- Member identity + promotion ladder ----------------
   Compound-unique layered avatar creator (primary): skin tone,
   hairstyle, facial hair, numbered jersey, accessories, and
   background, stored as JSON and rendered as inline SVG — no
   external assets. Photo upload is optional/secondary. Rank is
   earned server-side and locked at the highest level reached. */
const ACCENT_COLORS = [
  ["#B89A70", "Antique Gold"], ["#8A3249", "Burgundy Bright"],
  ["#6B2638", "Atlanta Burgundy"], ["#F5F1E9", "Warm Ivory"],
  ["#A8A29E", "Stone Gray"], ["#B08D57", "Copper"],
];
const SKIN_TONES = [
  ["tone_1", "#F1C27D"], ["tone_2", "#E0AC69"], ["tone_3", "#C68642"],
  ["tone_4", "#8D5524"], ["tone_5", "#6B3F1D"], ["tone_6", "#4A2A14"],
];
const HAIRSTYLES = [
  ["bald", "Bald"], ["buzz", "Buzz"], ["waves", "Waves"],
  ["twists", "Twists"], ["locs", "Locs"], ["afro", "Afro"],
  ["fade", "Fade"],
];
const FACIAL_HAIR = [
  ["none", "Clean"], ["beard", "Beard"], ["goatee", "Goatee"],
  ["mustache", "Mustache"],
];
const JERSEY_STYLES = [
  ["burgundy", "Burgundy"], ["black", "Black"],
  ["gold", "Gold"], ["ivory", "Ivory"],
];
const AVATAR_ACCESSORIES = [
  ["chain", "Chain"], ["cap", "Cap"], ["shades", "Shades"],
  ["earrings", "Earrings"],
];
const AVATAR_BACKGROUNDS = [
  ["seal", "Heritage Seal"], ["skyline", "Skyline"],
  ["court", "Court"], ["columns", "Columns"], ["plain", "Plain"],
];
const DEFAULT_AVATAR_CONFIG = {
  skin_tone: "tone_4", hairstyle: "twists", facial_hair: "beard",
  jersey_style: "burgundy", accessories: [], background: "seal",
};
let identityByUser = {};
let identityLadder = [];
let signedAvatarUrls = {};
let profileDraft = null;
let adminIdentityTarget = null;

function avatarConfigOf(m) {
  const cfg = (m && m.avatar_config) || {};
  return {
    ...DEFAULT_AVATAR_CONFIG, ...cfg,
    accessories: Array.isArray(cfg.accessories) ? cfg.accessories : [],
  };
}
function identityOf(userId, fallbackName) {
  return identityByUser[userId] || {
    user_id: userId, display_name: fallbackName || "Founder",
    jersey_number: null, accent_color: "#B89A70",
    avatar_config: { ...DEFAULT_AVATAR_CONFIG }, avatar_path: null,
    rank_name: "Rookie", highest_rank_level: 0, is_founder: false,
  };
}
function jerseyLabel(m) {
  return m && m.jersey_number != null ? "#" + m.jersey_number : "No # yet";
}
function rankLabel(m) {
  return (m && m.rank_name) || "Rookie";
}

function avatarSVG(m) {
  const cfg = avatarConfigOf(m);
  const skin = (SKIN_TONES.find(([k]) => k === cfg.skin_tone)
    || SKIN_TONES[3])[1];
  const accent = (m && m.accent_color) || "#B89A70";
  const jersey = {
    burgundy: ["#6B2638", "#F5F1E9", "#B89A70"],
    black: ["#171717", "#F5F1E9", "#B89A70"],
    gold: ["#B89A70", "#171717", "#6B2638"],
    ivory: ["#F5F1E9", "#6B2638", "#B89A70"],
  }[cfg.jersey_style] || ["#6B2638", "#F5F1E9", "#B89A70"];
  const hair = "#14100d";
  const num = m && m.jersey_number != null ? String(m.jersey_number) : "TC";
  const acc = new Set(cfg.accessories);

  let bg = `<rect width="100" height="100" fill="#1c1c1c"/>`;
  if (cfg.background === "seal") {
    bg += `<circle cx="50" cy="46" r="38" fill="none" stroke="${accent}" stroke-width="1.6" opacity=".75"/>
      <circle cx="50" cy="46" r="32" fill="none" stroke="${accent}" stroke-width=".8" opacity=".5"/>
      <path d="M42 24v44M50 24v44M58 24v44" stroke="${accent}" stroke-width="2.4" opacity=".28"/>`;
  } else if (cfg.background === "skyline") {
    bg += `<g fill="#292929"><rect x="2" y="38" width="13" height="62"/><rect x="17" y="24" width="11" height="76"/><rect x="72" y="30" width="12" height="70"/><rect x="86" y="44" width="12" height="56"/></g>
      <g fill="${accent}" opacity=".8"><rect x="20" y="30" width="2.4" height="3"/><rect x="24" y="38" width="2.4" height="3"/><rect x="76" y="38" width="2.4" height="3"/><rect x="6" y="46" width="2.4" height="3"/><rect x="90" y="52" width="2.4" height="3"/></g>
      <circle cx="50" cy="18" r="7" fill="${accent}" opacity=".85"/>`;
  } else if (cfg.background === "court") {
    bg += `<rect width="100" height="100" fill="#3a1620"/>
      <circle cx="50" cy="52" r="30" fill="none" stroke="#F5F1E9" stroke-width="1.4" opacity=".55"/>
      <path d="M0 52h100M50 0v100" stroke="#F5F1E9" stroke-width="1.2" opacity=".4"/>`;
  } else if (cfg.background === "columns") {
    bg += `<g fill="${accent}" opacity=".22"><rect x="12" y="0" width="7" height="100"/><rect x="30" y="0" width="7" height="100"/><rect x="63" y="0" width="7" height="100"/><rect x="81" y="0" width="7" height="100"/></g>`;
  }

  let hairSVG = "";
  if (cfg.hairstyle === "bald") {
    hairSVG = `<path d="M40 24a13 10 0 0 1 12-5" fill="none" stroke="#ffffff" stroke-width="2" opacity=".28" stroke-linecap="round"/>`;
  } else if (cfg.hairstyle === "buzz") {
    hairSVG = `<path d="M33 36a17 19 0 0 1 34 0l-2-9a16 13 0 0 0-30 0z" fill="${hair}"/>`;
  } else if (cfg.hairstyle === "waves") {
    hairSVG = `<path d="M32 38a18 20 0 0 1 36 0l-3-12a17 14 0 0 0-30 0z" fill="${hair}"/>
      <path d="M38 27q6-4 12 0t12 0M39 32q5-3 11 0t11 0" fill="none" stroke="#3a2c22" stroke-width="1.6"/>`;
  } else if (cfg.hairstyle === "fade") {
    hairSVG = `<path d="M34 34a16 18 0 0 1 32 0l-2-13a15 12 0 0 0-28 0z" fill="${hair}"/>
      <path d="M33 34v8M67 34v8" stroke="${hair}" stroke-width="3" opacity=".45"/>`;
  } else if (cfg.hairstyle === "afro") {
    hairSVG = `<g fill="${hair}"><circle cx="50" cy="20" r="17"/><circle cx="35" cy="28" r="12"/><circle cx="65" cy="28" r="12"/><circle cx="42" cy="14" r="11"/><circle cx="59" cy="14" r="11"/></g>`;
  } else if (cfg.hairstyle === "twists") {
    hairSVG = `<path d="M32 36a18 19 0 0 1 36 0l-3-11a16 13 0 0 0-30 0z" fill="${hair}"/>
      <g stroke="${hair}" stroke-width="3.4" stroke-linecap="round">
      <path d="M35 28l-3 17"/><path d="M42 23l-2 15"/><path d="M50 21v15"/>
      <path d="M58 23l2 15"/><path d="M65 28l3 17"/></g>`;
  } else if (cfg.hairstyle === "locs") {
    hairSVG = `<path d="M32 36a18 19 0 0 1 36 0l-3-11a16 13 0 0 0-30 0z" fill="${hair}"/>
      <g stroke="${hair}" stroke-width="3.8" stroke-linecap="round">
      <path d="M34 27l-4 34"/><path d="M40 22l-3 30"/><path d="M60 22l3 30"/>
      <path d="M66 27l4 34"/></g>`;
  }

  let facialSVG = "";
  if (cfg.facial_hair === "beard") {
    facialSVG = `<path d="M35 42q1 18 15 19t15-19q-3 10-8 12q-7 3-14 0q-5-2-8-12z" fill="${hair}"/>
      <ellipse cx="50" cy="52" rx="5" ry="2.4" fill="${skin}"/>`;
  } else if (cfg.facial_hair === "goatee") {
    facialSVG = `<path d="M43 50q7 4 14 0q-1 11-7 11t-7-11z" fill="${hair}"/>
      <path d="M43 49q7-3 14 0q-7 3-14 0z" fill="${hair}"/>`;
  } else if (cfg.facial_hair === "mustache") {
    facialSVG = `<path d="M41 50q9-5 18 0q-9 4-18 0z" fill="${hair}"/>`;
  }

  const shadesSVG = acc.has("shades")
    ? `<g><rect x="34" y="38" width="13" height="8" rx="3" fill="#111"/><rect x="53" y="38" width="13" height="8" rx="3" fill="#111"/><path d="M47 41h6M34 40l-4-2M66 40l4-2" stroke="#111" stroke-width="2"/></g>`
    : `<circle cx="43" cy="41" r="1.7" fill="#17120e"/><circle cx="57" cy="41" r="1.7" fill="#17120e"/>
       <path d="M39 37q4-2 8 0M53 37q4-2 8 0" fill="none" stroke="${hair}" stroke-width="1.6" stroke-linecap="round"/>`;
  const capSVG = acc.has("cap")
    ? `<path d="M31 31a19 15 0 0 1 38 0z" fill="#111"/><path d="M28 32h44l4 5H24z" fill="${accent}"/>
       <text x="50" y="27" text-anchor="middle" font-family="Oswald,sans-serif" font-size="8" fill="${accent}">TC</text>`
    : "";
  const chainSVG = acc.has("chain")
    ? `<path d="M39 66q11 13 22 0" fill="none" stroke="#D8B878" stroke-width="2.6"/>
       <circle cx="50" cy="78" r="3.4" fill="none" stroke="#D8B878" stroke-width="1.8"/>`
    : "";
  const earringsSVG = acc.has("earrings")
    ? `<circle cx="32.5" cy="45" r="2" fill="#E8D9B0"/><circle cx="67.5" cy="45" r="2" fill="#E8D9B0"/>`
    : "";

  return `<svg viewBox="0 0 100 100" role="img" aria-label="${esc((m && m.display_name) || "Member")} avatar" preserveAspectRatio="xMidYMid slice">
    ${bg}
    <path d="M14 100q3-27 24-32h24q21 5 24 32z" fill="${jersey[0]}"/>
    <path d="M14 100q3-27 24-32l4 7q-15 5-18 25zM86 100q-3-27-24-32l-4 7q15 5 18 25z" fill="${jersey[2]}" opacity=".9"/>
    <path d="M39 66q11 9 22 0l-3 7q-8 5-16 0z" fill="${jersey[2]}"/>
    <rect x="43" y="55" width="14" height="14" rx="5" fill="${skin}"/>
    <ellipse cx="33" cy="42" rx="4" ry="6" fill="${skin}"/>
    <ellipse cx="67" cy="42" rx="4" ry="6" fill="${skin}"/>
    <ellipse cx="50" cy="40" rx="17" ry="20" fill="${skin}"/>
    ${hairSVG}${facialSVG}
    <path d="M50 43v5q-2 2 1 2" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="1.3" stroke-linecap="round"/>
    ${cfg.facial_hair === "none"
      ? `<path d="M44 53q6 4 12 0" fill="none" stroke="#5b3428" stroke-width="1.8" stroke-linecap="round"/>` : ""}
    ${shadesSVG}${earringsSVG}${capSVG}
    <text x="50" y="96" text-anchor="middle" font-family="Oswald,sans-serif"
      font-weight="600" font-size="${num.length > 2 ? 13 : 19}"
      fill="${jersey[1]}" stroke="rgba(0,0,0,.25)" stroke-width=".4">${esc(num)}</text>
    ${chainSVG}
  </svg>`;
}

function avatarHTML(m, size) {
  const photo = m && m.avatar_path && signedAvatarUrls[m.avatar_path];
  const inner = photo
    ? `<img src="${esc(signedAvatarUrls[m.avatar_path])}" alt="">`
    : avatarSVG(m || {});
  return `<span class="member-avatar ${size || ""}"
    style="--member-accent:${esc((m && m.accent_color) || "#B89A70")}">
    ${inner}${m && m.is_founder
      ? `<span class="founder-seal" title="Founder">◆</span>` : ""}
  </span>`;
}
function memberIdentityLine(m) {
  if (!m) return "";
  return `${jerseyLabel(m)} · ${rankLabel(m)}${m.is_founder ? " · Founder" : ""}${m.display_title ? " · " + esc(m.display_title) : ""}`;
}
function memberButton(m, size) {
  if (!m) return "";
  return `<button type="button" class="avatar-btn" data-action="open-profile"
    data-id="${m.user_id}" aria-label="Open ${esc(m.display_name || "member")} profile">
    ${avatarHTML(m, size)}</button>`;
}

async function loadIdentityRoster(checkPromos) {
  try {
    if (checkPromos) {
      const { data: promo } = await sb.rpc("check_promotions");
      const mine = ((promo && promo.promotions) || [])
        .find((p) => p.user_id === currentUser.id);
      if (mine) setTimeout(() => toast(
        `Promotion earned — you are now a ${mine.rank_name}.`), 400);
    }
    const { data, error } = await sb.rpc("member_identities_roster");
    if (error) throw error;
    identityLadder = data.ladder || [];
    identityByUser = {};
    (data.members || []).forEach((m) => { identityByUser[m.user_id] = m; });
    const paths = (data.members || [])
      .map((m) => m.avatar_path).filter(Boolean);
    signedAvatarUrls = {};
    if (paths.length) {
      const { data: signed } = await sb.storage
        .from("compound-avatars").createSignedUrls(paths, 3600);
      (signed || []).forEach((s) => {
        if (s.signedUrl) signedAvatarUrls[s.path] = s.signedUrl;
      });
    }
  } catch (e) {
    identityByUser = identityByUser || {};
  }
  return identityByUser;
}

function rankProgressHTML(m) {
  const level = Number(m.highest_rank_level || 0);
  if (level >= 5) {
    return `<p class="note">Legend status reached. The highest rank in The Compound.</p>`;
  }
  const next = identityLadder.find((r) => r.level === level + 1);
  if (!next) return "";
  const t = next.thresholds;
  const gaps = [];
  if (Number(m.overall_score) < t.overall)
    gaps.push(`${(t.overall - Number(m.overall_score)).toFixed(1)} overall pts`);
  if (Number(m.lifetime_points) < t.lifetime)
    gaps.push(`${t.lifetime - Number(m.lifetime_points)} lifetime pts`);
  if (Number(m.active_days_all) < t.active_days)
    gaps.push(`${t.active_days - Number(m.active_days_all)} active days`);
  const pct = Math.min(100, Math.max(0,
    (Number(m.overall_score) / t.overall) * 100));
  return `<div class="rank-progress">
    <div class="score-bar-row"><span>Next: ${esc(next.name)}</span>
      <span class="score-bar"><span style="width:${pct}%"></span></span>
      <strong>${Number(m.overall_score).toFixed(1)}/${t.overall}</strong></div>
    <p class="note small">${gaps.length
      ? "Needs " + gaps.join(" · ") + "."
      : "Thresholds met — promotion records on next load."}
      Rank is locked once earned; it never demotes.</p></div>`;
}

function ladderHTML(currentLevel) {
  return `<div class="ladder">${identityLadder.map((r) => `
    <div class="ladder-row${r.level === currentLevel ? " current" : ""}${r.level < currentLevel ? " earned" : ""}">
      <span class="ladder-rank">${esc(r.name)}</span>
      <span class="note small">Overall ${r.thresholds.overall} ·
        ${r.thresholds.lifetime} lifetime pts ·
        ${r.thresholds.active_days} active days</span>
      ${r.level === currentLevel ? `<span class="tag gold">You</span>`
        : r.level < currentLevel ? `<span class="tag dim">Earned</span>` : ""}
    </div>`).join("")}</div>`;
}

async function openMemberProfile(userId) {
  closeMemberProfile();
  const overlay = document.createElement("div");
  overlay.id = "profile-overlay";
  overlay.innerHTML = `<div class="profile-modal">${loadingHTML("Loading profile")}</div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeMemberProfile();
  });
  try {
    const { data: profileData, error } = await sb.rpc("member_profile",
      { p_user: userId });
    if (error) throw error;
    const m = (profileData && profileData.identity) || identityOf(userId);
    const data = profileData || {};
    data.workouts = data.workouts
      || { total: 0, goal_streak: 0, goal_longest: 0 };
    identityLadder = data.ladder || identityLadder;
    const bar = (label, score) => `
      <div class="score-bar-row"><span>${label}</span>
        <span class="score-bar"><span style="width:${Math.min(100, Number(score))}%"></span></span>
        <strong>${Number(score).toFixed(1)}</strong></div>`;
    overlay.querySelector(".profile-modal").innerHTML = `
      <button type="button" class="profile-close" data-action="close-profile"
        aria-label="Close profile">×</button>
      <div class="profile-hero" style="--member-accent:${esc(m.accent_color || "#B89A70")}">
        ${avatarHTML(m, "xl")}
        <div>
          <div class="eyebrow">${esc(memberIdentityLine(m))}</div>
          <h3>${esc(m.display_name)}</h3>
          ${m.quote ? `<p class="profile-quote">“${esc(m.quote)}”</p>` : ""}
          <p class="note">#${m.rank} overall · ${Number(m.overall_score).toFixed(1)}
            · ${m.lifetime_points} lifetime points
            · ${m.active_days_all} active days</p>
        </div>
      </div>
      ${bar("Points", m.points_score)}${bar("Stock", m.stock_score)}
      ${bar("Consistency", m.consistency_score)}
      ${rankProgressHTML(m)}
      <h4>Badges</h4>
      <div class="badge-row">${(data.badges || []).length
        ? data.badges.map((b) => `<span class="tag gold" title="${esc(b.description)}">${esc(b.name)}</span>`).join("")
        : `<span class="note small">No badges yet.</span>`}</div>
      <div class="grid two profile-grid">
        <div><h4>Streak & Workouts</h4>
          <p class="note">${data.workouts.total} workouts ·
            ${data.workouts.goal_streak}-day goal streak
            (longest ${data.workouts.goal_longest})</p></div>
        <div><h4>Ventures</h4>
          <p class="note">${(data.ventures || []).length
            ? data.ventures.map((v) => esc(v.name)).join(" · ")
            : "No ventures on the board yet."}</p></div>
      </div>
      <h4>Promotion History</h4>
      <div class="board">${(data.promotions || []).length
        ? data.promotions.map((p) => `<div class="board-row">
            <span class="who"><strong>${esc(p.rank_name)}</strong>
            <small>Overall ${Number(p.overall_score).toFixed(1)} ·
              ${new Date(p.created_at).toLocaleDateString("en-US",
                { month: "short", day: "numeric", year: "numeric" })}</small></span></div>`).join("")
        : `<p class="note small">No promotions recorded yet. Rookie season.</p>`}</div>
      <h4>Recent Activity</h4>
      <div class="board">${(data.recent_activity || []).length
        ? data.recent_activity.map((a) => `<div class="board-row">
            <span class="who"><strong>${esc(a.headline)}</strong>
            <small>${fmtWhen(a.created_at)}</small></span></div>`).join("")
        : `<p class="note small">No feed activity yet.</p>`}</div>
      ${userId === currentUser.id
        ? `<button class="btn small" data-action="edit-profile">Edit My Jersey</button>`
        : ""}`;
  } catch (err) {
    overlay.querySelector(".profile-modal").innerHTML =
      `<button type="button" class="profile-close" data-action="close-profile">×</button>`
      + errorHTML(err);
  }
}
function closeMemberProfile() {
  const el = $("#profile-overlay");
  if (el) el.remove();
}

function optionChips(options, current, field) {
  return options.map(([key, label]) => `
    <button type="button" class="chip${current === key ? " on" : ""}"
      data-action="avatar-option" data-field="${field}"
      data-value="${key}">${label}</button>`).join("");
}

async function renderProfile(main) {
  await loadIdentityRoster(true);
  const me = identityOf(currentUser.id, myName());
  if (!profileDraft || profileDraft.user_id !== currentUser.id) {
    profileDraft = {
      user_id: currentUser.id,
      jersey_number: me.jersey_number,
      accent_color: me.accent_color || "#B89A70",
      avatar_icon: me.avatar_icon || "seal",
      avatar_pattern: me.avatar_pattern || "columns",
      display_title: me.display_title || "",
      quote: me.quote || "",
      avatar_path: me.avatar_path || null,
      avatar_config: avatarConfigOf(me),
      display_name: me.display_name,
      is_founder: me.is_founder,
    };
  }
  const d = profileDraft;
  const cfg = d.avatar_config;
  const preview = { ...me, ...d };
  const roster = Object.values(identityByUser)
    .sort((a, b) => a.rank - b.rank);
  if (!adminIdentityTarget && roster.length)
    adminIdentityTarget = roster[0].user_id;
  const adminTarget = identityByUser[adminIdentityTarget] || me;

  main.innerHTML = `
    ${pageHead("The Compound · Identity", "My Jersey",
      "Your number, your look, your earned position. Rank is computed server-side from overall score, lifetime points, and active days — and once earned, it never demotes.")}
    <div class="grid two profile-editor-grid">
      <article class="card profile-preview-card">
        <h3>Live Preview</h3>
        <div id="avatar-preview">${avatarHTML(preview, "xl")}</div>
        <div class="big" id="profile-preview-name">${esc(me.display_name)}</div>
        <p class="note" id="profile-preview-line">${esc(memberIdentityLine(preview))}</p>
        <p class="note small">Photo upload is optional — the creator is your
          Compound identity everywhere. A photo, if added, replaces the
          creator render until removed.</p>
      </article>
      <form id="identity-form" class="card form-card">
        <h3>Avatar Creator</h3>
        <label>Skin tone</label>
        <div class="swatch-row">${SKIN_TONES.map(([key, hex]) => `
          <button type="button" class="swatch${cfg.skin_tone === key ? " on" : ""}"
            style="background:${hex}" data-action="avatar-option"
            data-field="skin_tone" data-value="${key}"
            aria-label="Skin tone ${key}"></button>`).join("")}</div>
        <label>Hairstyle</label>
        <div class="chip-row">${optionChips(HAIRSTYLES, cfg.hairstyle, "hairstyle")}</div>
        <label>Facial hair</label>
        <div class="chip-row">${optionChips(FACIAL_HAIR, cfg.facial_hair, "facial_hair")}</div>
        <label>Jersey</label>
        <div class="chip-row">${optionChips(JERSEY_STYLES, cfg.jersey_style, "jersey_style")}</div>
        <label>Accessories</label>
        <div class="chip-row">${AVATAR_ACCESSORIES.map(([key, label]) => `
          <button type="button" class="chip${cfg.accessories.includes(key) ? " on" : ""}"
            data-action="avatar-accessory" data-value="${key}">${label}</button>`).join("")}</div>
        <label>Background</label>
        <div class="chip-row">${optionChips(AVATAR_BACKGROUNDS, cfg.background, "background")}</div>
        <label>Accent color</label>
        <div class="swatch-row">${ACCENT_COLORS.map(([hex, label]) => `
          <button type="button" class="swatch${d.accent_color === hex ? " on" : ""}"
            style="background:${hex}" data-action="accent-option"
            data-value="${hex}" aria-label="${label}"></button>`).join("")}</div>
        <div class="form-grid">
          <div><label for="identity-jersey">Jersey number (0–99, unique)</label>
            <input id="identity-jersey" type="number" min="0" max="99" step="1"
              value="${d.jersey_number == null ? "" : d.jersey_number}"
              placeholder="Pick your number"></div>
          <div><label for="identity-title">Display title</label>
            <input id="identity-title" type="text" maxlength="40"
              value="${esc(d.display_title)}" placeholder="e.g. The Closer"></div>
        </div>
        <label for="identity-quote">Quote</label>
        <input id="identity-quote" type="text" maxlength="120"
          value="${esc(d.quote)}" placeholder="One line that sounds like you">
        <label for="identity-photo">Photo avatar (optional, JPG/PNG/WebP, max 2 MB)</label>
        <input id="identity-photo" type="file"
          accept="image/jpeg,image/png,image/webp">
        ${d.avatar_path
          ? `<button type="button" class="btn ghost small" data-action="remove-photo">Remove Photo — Use Creator</button>`
          : ""}
        <button class="btn small" type="submit">Save My Jersey</button>
        <p class="form-msg" id="identity-msg" role="status"></p>
      </form>
    </div>
    <article class="card" style="margin-top:16px">
      <h3>Your Position — ${esc(rankLabel(me))}</h3>
      ${rankProgressHTML(me)}
      ${ladderHTML(Number(me.highest_rank_level || 0))}
      <p class="note small">All three thresholds must be met. Promotions
        record automatically, post to the feed, and lock forever.
        Founder seal is separate from rank.</p>
    </article>
    ${isFoundingAdmin() ? `
    <form id="admin-identity-form" class="card form-card" style="margin-top:16px">
      <h3>Admin Identity Correction</h3>
      <p class="note small">Audited, reason required. Rank is computed and
        cannot be edited here.</p>
      <label for="admin-identity-member">Member</label>
      <select id="admin-identity-member">${roster.map((m) => `
        <option value="${m.user_id}"${m.user_id === adminIdentityTarget ? " selected" : ""}>
          ${esc(m.display_name)} · ${jerseyLabel(m)} · ${rankLabel(m)}</option>`).join("")}</select>
      <div class="form-grid">
        <div><label for="admin-identity-jersey">Jersey number</label>
          <input id="admin-identity-jersey" type="number" min="0" max="99"
            value="${adminTarget.jersey_number == null ? "" : adminTarget.jersey_number}"></div>
        <div><label for="admin-identity-title">Display title</label>
          <input id="admin-identity-title" type="text" maxlength="40"
            value="${esc(adminTarget.display_title || "")}"></div>
      </div>
      <label for="admin-identity-quote">Quote</label>
      <input id="admin-identity-quote" type="text" maxlength="120"
        value="${esc(adminTarget.quote || "")}">
      <label class="check-row"><input id="admin-identity-reset-avatar"
        type="checkbox"> Reset photo avatar to creator</label>
      <label for="admin-identity-reason">Reason (required, audit log)</label>
      <input id="admin-identity-reason" type="text" maxlength="300" required>
      <button class="btn small" type="submit">Save Correction</button>
      <p class="form-msg" id="admin-identity-msg" role="status"></p>
    </form>` : ""}`;

  const refreshPreview = () => {
    const p = { ...me, ...profileDraft };
    $("#avatar-preview").innerHTML = avatarHTML(p, "xl");
    $("#profile-preview-line").textContent = memberIdentityLine(p);
  };
  main._refreshIdentityPreview = refreshPreview;
  ["identity-jersey", "identity-title", "identity-quote"].forEach((id) => {
    $("#" + id).addEventListener("input", (e) => {
      if (id === "identity-jersey")
        profileDraft.jersey_number =
          e.target.value === "" ? null : Number(e.target.value);
      if (id === "identity-title") profileDraft.display_title = e.target.value;
      if (id === "identity-quote") profileDraft.quote = e.target.value;
      refreshPreview();
    });
  });

  $("#identity-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    busy(form, true); setMsg("identity-msg", "");
    try {
      const fileInput = $("#identity-photo");
      const file = fileInput.files && fileInput.files[0];
      let path = profileDraft.avatar_path;
      if (file) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
          throw new Error("Photo must be JPG, PNG, or WebP.");
        if (file.size > 2097152)
          throw new Error("Photo must be 2 MB or smaller.");
        const ext = file.type === "image/png" ? "png"
          : file.type === "image/webp" ? "webp" : "jpg";
        path = `${groupId()}/${currentUser.id}/avatar-${Date.now()}.${ext}`;
        const { error: upErr } = await sb.storage
          .from("compound-avatars")
          .upload(path, file, { contentType: file.type, upsert: false });
        if (upErr) throw upErr;
      }
      const oldPath = me.avatar_path;
      const { data, error } = await sb.rpc("update_my_identity", {
        p_jersey_number: profileDraft.jersey_number,
        p_accent_color: profileDraft.accent_color,
        p_avatar_icon: profileDraft.avatar_icon,
        p_avatar_pattern: profileDraft.avatar_pattern,
        p_display_title: profileDraft.display_title,
        p_quote: profileDraft.quote,
        p_avatar_path: path,
        p_avatar_config: profileDraft.avatar_config,
      });
      if (error) {
        if (file && path) {
          try { await sb.storage.from("compound-avatars").remove([path]); }
          catch (err) { /* orphan cleanup best-effort */ }
        }
        throw error;
      }
      if (oldPath && oldPath !== path) {
        try { await sb.storage.from("compound-avatars").remove([oldPath]); }
        catch (err) { /* best-effort */ }
      }
      profileDraft = null;
      await loadIdentityRoster(false);
      renderShellIdentity();
      toast("Jersey saved. That's you now.");
      goTo("profile");
    } catch (err) {
      setMsg("identity-msg", err.message || String(err));
      busy(form, false);
    }
  });

  const adminForm = $("#admin-identity-form");
  if (adminForm) {
    $("#admin-identity-member").addEventListener("change", (e) => {
      adminIdentityTarget = e.target.value;
      goTo("profile");
    });
    adminForm.addEventListener("submit", async (e) => {
      e.preventDefault(); busy(adminForm, true);
      try {
        const target = identityByUser[adminIdentityTarget];
        const jerseyVal = $("#admin-identity-jersey").value;
        const { data, error } = await sb.rpc("admin_update_identity", {
          p_user: adminIdentityTarget,
          p_jersey_number: jerseyVal === "" ? null : Number(jerseyVal),
          p_accent_color: target.accent_color,
          p_avatar_icon: target.avatar_icon || "seal",
          p_avatar_pattern: target.avatar_pattern || "columns",
          p_display_title: $("#admin-identity-title").value,
          p_quote: $("#admin-identity-quote").value,
          p_reset_avatar: $("#admin-identity-reset-avatar").checked,
          p_avatar_config: avatarConfigOf(target),
          p_reason: $("#admin-identity-reason").value,
        });
        if (error) throw error;
        if (data.removed_avatar_path) {
          try {
            await sb.storage.from("compound-avatars")
              .remove([data.removed_avatar_path]);
          } catch (err) { /* best-effort */ }
        }
        await loadIdentityRoster(false);
        toast("Identity correction saved and audited.");
        goTo("profile");
      } catch (err) {
        setMsg("admin-identity-msg", err.message || String(err));
        busy(adminForm, false);
      }
    });
  }
}

function renderShellIdentity() {
  const me = identityOf(currentUser.id, myName());
  const chip = $("#member-chip");
  if (chip) {
    chip.innerHTML = `
      <button type="button" class="member-chip-btn" data-action="open-profile"
        data-id="${currentUser.id}">
        ${avatarHTML(me, "sm")}
        <span><span class="name">${esc(me.display_name || myName())}</span>
        <span class="role">${esc(memberIdentityLine(me))}</span></span>
      </button>`;
  }
  const nameEl = $("#member-name");
  if (nameEl) nameEl.textContent = me.display_name || myName();
  const roleEl = $("#member-role");
  if (roleEl) roleEl.textContent = memberIdentityLine(me);
}


/* ---------------- Dashboard ---------------- */
async function renderDashboard(main) {
  const [roster, ledger, goalsRes, streakRes, portfolioRes, feedBundle] =
    await Promise.all([
      loadRoster(),
      loadLedger(),
      sb.from("goals").select("*").eq("owner_id", currentUser.id)
        .eq("status", "active").order("created_at", { ascending: true }),
      sb.from("goal_streaks").select("*").eq("user_id", currentUser.id).maybeSingle(),
      sb.from("portfolios").select("*").eq("user_id", currentUser.id).maybeSingle(),
      loadFeed(),
    ]);
  if (goalsRes.error) throw goalsRes.error;
  const goals = goalsRes.data || [];
  const board = standings(roster, ledger);
  const myIdx = board.findIndex((m) => m.user_id === currentUser.id);
  const myPoints = myIdx >= 0 ? board[myIdx].points : 0;
  const streak = streakRes.data || { current_streak: 0, longest_streak: 0 };
  const cash = portfolioRes.data ? Number(portfolioRes.data.cash_balance) : 2000;

  // Phase 3: real portfolio value from holdings at latest quotes
  // (cached first, refreshed when a market-data key is configured).
  let dashHoldings = [];
  if (portfolioRes.data) {
    const h = await sb.from("portfolio_holdings").select("*")
      .eq("portfolio_id", portfolioRes.data.id);
    dashHoldings = h.data || [];
  }
  const dashSymbols = dashHoldings.map((h) => h.symbol);
  let dashQuotes = await loadCachedQuotes(dashSymbols);
  if (marketConnected && dashSymbols.length) {
    const stale = staleQuoteSymbols(dashSymbols, dashQuotes, 5 * 60000, 4);
    if (stale.length && tdCanSpendBackground(stale.length)) {
      dashQuotes = { ...dashQuotes, ...(await fetchQuotes(stale)) };
    }
  }
  const dashSummary = portfolioSummary(portfolioRes.data, dashHoldings, dashQuotes);
  const quoteAges = Object.values(dashQuotes)
    .map((q) => q.asOf).filter(Boolean).sort();
  const quotesAsOf = quoteAges.length ? quoteAges[quoteAges.length - 1] : null;

  const dashSnapshots = await loadSnapshots(60);
  const dashSpark = sparklineSVG(
    portfolioPoints(portfolioRes.data, dashSnapshots));

  const { data: upcomingGames } = await sb.from("sporting_events")
    .select("*, leagues(name)")
    .eq("status", "scheduled")
    .gte("starts_at", new Date().toISOString())
    .order("starts_at", { ascending: true }).limit(3);

  const { data: completions } = await sb.from("goal_completions")
    .select("goal_id").eq("user_id", currentUser.id)
    .eq("completed_on", todayET());
  const doneToday = new Set((completions || []).map((c) => c.goal_id));
  const dailyGoals = goals.filter((g) => g.frequency === "daily");
  const goalsDoneToday = dailyGoals.filter((g) => doneToday.has(g.id)).length;

  let challengeToday = null, challengeStreak = 0, challengeReady = true;
  try {
    const { data: myCheckins, error: checkinErr } = await sb
      .from("workout_checkins").select("workout_date, workout_type")
      .eq("user_id", currentUser.id)
      .order("workout_date", { ascending: false }).limit(120);
    if (checkinErr) throw checkinErr;
    challengeToday = (myCheckins || []).find(
      (c) => c.workout_date === todayET()) || null;
    challengeStreak = workoutStreaks(
      (myCheckins || []).map((c) => c.workout_date)).current;
  } catch (e) { challengeReady = false; }

  // Phase 4 dashboard cards — degrade quietly until phase4.sql runs.
  let bizVentures = null, bizLatestMilestone = null;
  try {
    const { data: ventures, error: bizErr } = await sb
      .from("business_projects").select("id, name, status")
      .eq("group_id", groupId()).neq("status", "archived");
    if (bizErr) throw bizErr;
    bizVentures = ventures || [];
    if (bizVentures.length) {
      const { data: ms } = await sb.from("business_milestones")
        .select("title, completed_at, business_id")
        .in("business_id", bizVentures.map((v) => v.id))
        .not("completed_at", "is", null)
        .order("completed_at", { ascending: false }).limit(1);
      if (ms && ms.length) {
        const owner = bizVentures.find((v) => v.id === ms[0].business_id);
        bizLatestMilestone = { title: ms[0].title,
          venture: owner ? owner.name : "" };
      }
    }
  } catch (e) { bizVentures = null; }

  let nextLive = null, liveReady = true;
  try {
    const { data: lives, error: liveErr } = await sb
      .from("live_events").select("id, title, starts_at, platform, status")
      .eq("group_id", groupId()).eq("status", "scheduled")
      .gte("starts_at", new Date(Date.now() - 3 * 3600000).toISOString())
      .order("starts_at", { ascending: true }).limit(1);
    if (liveErr) throw liveErr;
    nextLive = (lives && lives[0]) || null;
  } catch (e) { liveReady = false; }

  let seasonCard = "";
  if (seasonAccess) {
    try {
      const sGames = await loadSeasonGames();
      const sRec = seasonRecord(sGames);
      const sNext = seasonNextGame(sGames);
      seasonCard = `<article class="card"><h3>The Season</h3>
        <div class="big">${sRec.label}</div>
        <p class="note">Northwestern Girls Basketball${sNext
          ? ` · Next: ${esc(seasonMatchup(sNext))}, ${fmtSeasonDate(sNext.game_date)}${sNext.tip_time ? " · " + esc(sNext.tip_time) : ""}`
          : " · No upcoming games listed."}</p>
        <button class="btn ghost small" data-action="goto" data-target="season">Open The Season</button></article>`;
    } catch (e) { seasonCard = ""; }
  }

  let overallCard = "";
  try {
    await sb.rpc("record_standings_snapshot");
    const { data: st, error: stErr } = await sb.rpc("compound_standings",
      { p_group: groupId() });
    if (stErr) throw stErr;
    const members = (st && st.members) || [];
    const me = members.find((m) => m.user_id === currentUser.id);
    const stockSorted = [...members].sort((a, b) =>
      Number(b.return_percent) - Number(a.return_percent));
    const stockRank = stockSorted.findIndex(
      (m) => m.user_id === currentUser.id) + 1;
    const above = me && me.rank > 1
      ? members.find((m) => m.rank === me.rank - 1) : null;
    const bar = (label, score, weight) => `
      <div class="score-bar-row"><span>${label} · ${Math.round(weight * 100)}%</span>
        <span class="score-bar"><span style="width:${Math.min(100, Number(score))}%"></span></span>
        <strong>${Number(score).toFixed(1)}</strong></div>`;
    const myIdent = identityOf(currentUser.id, myName());
    const movement = me && me.rank_movement == null
      ? `<span class="standing-move">First snapshot on record</span>`
      : me && me.rank_movement > 0
        ? `<span class="standing-move gain">▲ ${me.rank_movement} · was #${me.previous_rank}</span>`
        : me && me.rank_movement < 0
          ? `<span class="standing-move loss">▼ ${-me.rank_movement} · was #${me.previous_rank}</span>`
          : me ? `<span class="standing-move">— Held #${me.previous_rank}</span>` : "";
    if (me) overallCard = `<article class="card championship standing-hero">
      <div class="standing-hero-top">
        <div class="standing-hero-id">${memberButton(myIdent, "xl")}
          <div class="standing-hero-name">
            <h3>Overall Compound Standing</h3>
            <div class="standing-hero-who">${esc(myName())}</div>
            <p class="standing-hero-line">${esc(memberIdentityLine(myIdent))}</p>
            ${movement}
          </div>
        </div>
        <div class="standing-hero-numbers">
          <div class="standing-rank"><small>Rank</small>#${me.rank}</div>
          <div class="standing-score"><small>Overall Score</small>${Number(me.overall_score).toFixed(1)}</div>
        </div>
      </div>
      <div class="standing-hero-meta">
        <span>Stock rank <strong>#${stockRank}</strong> · ${fmtPct(me.return_percent)} return</span>
        <span><strong>${me.lifetime_points}</strong> lifetime points</span>
        <span>Consistency <strong>${Number(me.consistency_score).toFixed(0)}</strong> · ${me.active_days} active days</span>
        <span>${above
          ? `<strong>${(Number(above.overall_score) - Number(me.overall_score)).toFixed(1)} pts</strong> behind #${above.rank} ${esc(above.display_name)}`
          : `<strong>Top of The Compound.</strong>`}</span>
      </div>
      <div class="standing-hero-bars">
        ${bar("Points", me.points_score, st.weights.points)}
        ${bar("Stock", me.stock_score, st.weights.stock)}
        ${bar("Consistency", me.consistency_score, st.weights.consistency)}
      </div>
      ${rankProgressHTML({ ...myIdent, ...me,
        active_days_all: myIdent.active_days_all })}
      <div class="standing-hero-actions">
        <button class="btn ghost small" data-action="goto" data-target="league">Full League Standings</button>
        <button class="btn ghost small" data-action="goto" data-target="profile">Edit My Jersey</button>
      </div>
    </article>`;
  } catch (e) { overallCard = ""; }

  let verse = null, verseDone = false;
  try { verse = await fetchScripture(); } catch (e) { verse = null; }
  verseDone = await scriptureDoneToday();

  const first = myName().split(" ")[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const today = new Date().toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric",
  });
  const groupName = (currentMembership.groups && currentMembership.groups.name) || "The Compound";

  const boardRows = board.map((m, i) => `
    <div class="board-row${i === 0 ? " first" : ""}${m.user_id === currentUser.id ? " me" : ""}">
      <span class="rank">${i + 1}</span>${memberButton(m, "sm")}
      <span class="who">${esc(m.name)}<small>${esc(memberIdentityLine(m))}</small></span>
      <span class="pts">${m.points} pts</span></div>`).join("");

  const goalRows = dailyGoals.length
    ? dailyGoals.map((g) => `
      <div class="goal-row"><span>${esc(g.title)}</span>
      ${doneToday.has(g.id)
        ? `<span class="done-note">Done · +10</span>`
        : `<button class="btn small" data-action="complete-goal" data-id="${g.id}">Complete</button>`}
      </div>`).join("")
    : `<p class="note">No daily goals yet. Set the first one in The Grind.</p>
       <button class="btn small" data-action="goto" data-target="grind">Open The Grind</button>`;

  main.innerHTML = `
    ${overallCard}
    <div class="eyebrow">${esc(groupName)} · Private Headquarters</div>
    <h2 class="page-title">${greeting}, ${esc(first)}.</h2>
    <p class="page-sub">A lifestyle built on brotherhood, culture, faith, and growth. More Than A Lifestyle. It's a Legacy — three friends building from the ground up. This is home base.</p>
    <div class="welcome-meta">
      <span><strong>${today}</strong></span>
      <span>More Than A Lifestyle. It's a Legacy</span><span>Est. 2026</span>
      <span>${roleLabel(currentMembership.role)}</span>
    </div>
    <div class="rule"></div>
    <div class="grid">
      <article class="card"><h3>Points</h3><div class="big">${myPoints}</div>
        <p class="note">Rank #${myIdx + 1} of ${board.length} in The League. Every point is ledger-backed.</p></article>
      <article class="card"><h3>Today's Goals</h3><div class="big">${goalsDoneToday}/${dailyGoals.length}</div>
        <p class="note">Daily goals completed today.</p></article>
      <article class="card"><h3>Active Streak</h3><div class="big">${streak.current_streak} day${streak.current_streak === 1 ? "" : "s"}</div>
        <p class="note">Longest: ${streak.longest_streak} days. Seven straight earns a 50-point bonus.</p></article>
      <article class="card"><h3>Portfolio</h3><div class="big">${fmtMoney(dashSummary.total)}</div>
        <p class="note"><span class="${gainClass(dashSummary.returnPercent)}">${fmtPct(dashSummary.returnPercent)}</span>
          vs ${fmtMoney(dashSummary.start)} start · ${fmtMoney(dashSummary.cash)} cash${dashSummary.unpriced
            ? ` · ${dashSummary.unpriced} holding(s) unpriced` : ""}${quotesAsOf
            ? ` · quotes as of ${new Date(quotesAsOf).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
            : ""}</p>
        ${dashSpark}
        <button class="btn ghost small" data-action="goto" data-target="market">Open The Exchange</button></article>
      <article class="card"><h3>The Challenge</h3>
        ${challengeReady
          ? `<div class="big">${challengeToday ? esc(challengeToday.workout_type) + " ✓" : "Not yet"}</div>
             <p class="note">${challengeToday ? "Checked in today." : "No workout check-in yet today."}
               ${challengeStreak}-day streak.</p>`
          : `<div class="big">—</div><p class="note">Challenge opens once its database update runs.</p>`}
        <button class="btn ghost small" data-action="goto" data-target="challenge">Open The Challenge</button></article>
      <article class="card"><h3>Business</h3>
        ${bizVentures === null
          ? `<div class="big">—</div><p class="note">Business opens once its database update runs.</p>`
          : `<div class="big">${bizVentures.length} venture${bizVentures.length === 1 ? "" : "s"}</div>
             <p class="note">${bizLatestMilestone
               ? `Latest milestone: ${esc(bizLatestMilestone.title)}${bizLatestMilestone.venture ? " · " + esc(bizLatestMilestone.venture) : ""}`
               : bizVentures.length
                 ? "No milestones banked yet. First one is worth 25 points."
                 : "No ventures on the board yet. Build something real."}</p>`}
        <button class="btn ghost small" data-action="goto" data-target="business">Open Business</button></article>
      <article class="card"><h3>Live</h3>
        ${!liveReady
          ? `<div class="big">—</div><p class="note">Live opens once its database update runs.</p>`
          : nextLive
            ? `<div class="big">${isLiveNow(nextLive) ? "LIVE NOW" : "Next Up"}</div>
               <p class="note"><strong>${esc(nextLive.title)}</strong> · ${fmtEventTime(nextLive.starts_at)} · ${esc(platformLabel(nextLive.platform))}</p>`
            : `<div class="big">Quiet</div>
               <p class="note">No live sessions scheduled. Put one on the calendar.</p>`}
        <button class="btn ghost small" data-action="goto" data-target="live">Open Live</button></article>
      ${seasonCard}
    </div>
    <div class="grid two">
      <article class="card"><h3>The League — Points</h3>
        <div class="board" style="margin-top:14px">${boardRows}</div>
        <button class="btn ghost small" data-action="goto" data-target="league">Open The League</button>
      </article>
      <article class="card"><h3>Today's Focus</h3>
        <div style="margin-top:12px">${goalRows}</div>
      </article>
    </div>
    <div class="grid two">
      <article class="card"><h3>Upcoming Games</h3>
        <div class="board" style="margin-top:14px">
          ${(upcomingGames && upcomingGames.length)
            ? upcomingGames.map((g) => `<div class="board-row">
                <span class="who"><strong>${esc(g.away_label)} @ ${esc(g.home_label)}</strong>
                <small>${esc((g.leagues && g.leagues.name) || "")} · ${fmtGameTime(g.starts_at)}</small></span></div>`).join("")
            : `<p class="note">No synced games yet. Open Game Day to pull the real slate from ESPN.</p>`}
        </div>
        <button class="btn ghost small" data-action="goto" data-target="gameday">Open Game Day</button>
      </article>
      ${scriptureCardHTML(verse, verseDone, true)}
    </div>
    <div class="rule"></div>
    <h3 class="section-title">The Feed</h3>
    <div class="feed">${feedHTML(feedBundle, roster)}</div>`;
}

/* ---------------- The Grind ---------------- */
const GOAL_CATEGORIES = [
  ["fitness", "Fitness"], ["career", "Career"], ["business", "Business"],
  ["financial", "Financial discipline"], ["faith", "Faith"],
  ["personal", "Personal development"], ["creativity", "Creativity"],
  ["family", "Family"], ["other", "Other"],
];
const GOAL_FREQUENCIES = [
  ["daily", "Daily · 10 pts"], ["weekly", "Weekly · 25 pts"],
  ["monthly", "Monthly · 25 pts on completion"],
  ["long_term", "Long-term · 25 pts on completion"],
  ["custom", "Custom · 25 pts on completion"],
];
const catLabel = (v) => (GOAL_CATEGORIES.find(([k]) => k === v) || [v, v])[1];
const freqLabel = (v) => ({
  daily: "Daily", weekly: "Weekly", monthly: "Monthly",
  long_term: "Long-term", custom: "Custom",
}[v] || v);

async function renderGrind(main) {
  const [roster, goalsRes, challengesRes, streakRes] = await Promise.all([
    loadRoster(),
    sb.from("goals").select("*").eq("owner_id", currentUser.id)
      .order("created_at", { ascending: false }),
    sb.from("goals").select("*").eq("is_group_challenge", true)
      .eq("group_id", groupId()).eq("status", "active")
      .order("created_at", { ascending: false }),
    sb.from("goal_streaks").select("*").eq("user_id", currentUser.id).maybeSingle(),
  ]);
  if (goalsRes.error) throw goalsRes.error;
  if (challengesRes.error) throw challengesRes.error;
  const goals = goalsRes.data || [];
  const challenges = challengesRes.data || [];
  const streak = streakRes.data || { current_streak: 0, longest_streak: 0, last_completed_on: null };
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };

  const { data: completions } = await sb.from("goal_completions")
    .select("goal_id, user_id, completed_on")
    .gte("completed_on", todayET());
  const doneToday = new Set((completions || [])
    .filter((c) => c.user_id === currentUser.id).map((c) => c.goal_id));
  const challengeDoneBy = {};
  (completions || []).forEach((c) => {
    (challengeDoneBy[c.goal_id] = challengeDoneBy[c.goal_id] || []).push(nameOf(c.user_id));
  });

  const partnerOptions = roster
    .filter((m) => m.user_id !== currentUser.id)
    .map((m) => `<option value="${m.user_id}">${esc(m.name)}</option>`).join("");
  const catOptions = GOAL_CATEGORIES
    .map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  const freqOptions = GOAL_FREQUENCIES
    .map(([v, l]) => `<option value="${v}">${l}</option>`).join("");

  const goalCard = (g, isChallenge) => {
    const done = doneToday.has(g.id);
    const mine = g.owner_id === currentUser.id;
    return `<article class="card goal-card">
      <div class="goal-head"><strong>${esc(g.title)}</strong>
        <span class="tag">${freqLabel(g.frequency)}</span>
        <span class="tag dim">${esc(catLabel(g.category))}</span>
        ${g.is_group_challenge ? `<span class="tag gold">Group Challenge</span>` : ""}
      </div>
      ${g.description ? `<p class="note">${esc(g.description)}</p>` : ""}
      <p class="note small">
        ${isChallenge ? `Set by ${esc(nameOf(g.owner_id))} · ` : ""}
        ${g.target_date ? `Target ${esc(g.target_date)} · ` : ""}
        ${g.accountability_partner_id ? `Accountability: ${esc(nameOf(g.accountability_partner_id))} · ` : ""}
        Status: ${esc(g.status)}
      </p>
      ${isChallenge && challengeDoneBy[g.id]
        ? `<p class="note small">Completed today by ${esc(challengeDoneBy[g.id].join(", "))}</p>` : ""}
      ${mine && g.status === "active" ? `
      <div class="progress-row">
        <input type="range" min="0" max="100" step="5" value="${g.progress_percent}"
          data-progress="${g.id}" aria-label="Progress percent">
        <span class="progress-val" id="progress-val-${g.id}">${g.progress_percent}%</span>
        <button class="chip" data-action="save-progress" data-id="${g.id}">Save</button>
      </div>` : `
      <div class="progress-bar"><span style="width:${g.progress_percent}%"></span></div>`}
      <div class="goal-actions">
        ${g.status === "active"
          ? (done
            ? `<span class="done-note">Completed today</span>`
            : `<button class="btn small" data-action="complete-goal" data-id="${g.id}">Mark Complete</button>`)
          : `<span class="done-note">Closed</span>`}
        ${mine && g.status === "active"
          ? `<button class="chip" data-action="archive-goal" data-id="${g.id}">Archive</button>` : ""}
      </div>
    </article>`;
  };

  const active = goals.filter((g) => g.status === "active");
  const closed = goals.filter((g) => g.status !== "active");

  main.innerHTML = `
    ${pageHead("The Compound · The Grind", "The Grind",
      "Goals, streaks, and accountability. Daily goals earn 10 points, weekly 25, and seven straight days earns a 50-point bonus — all scored server-side.")}
    <div class="grid">
      <article class="card"><h3>Current Streak</h3>
        <div class="big">${streak.current_streak} day${streak.current_streak === 1 ? "" : "s"}</div>
        <p class="note">Longest: ${streak.longest_streak} days${streak.last_completed_on ? ` · Last completion ${esc(streak.last_completed_on)}` : ""}</p></article>
      <article class="card"><h3>Active Goals</h3><div class="big">${active.length}</div>
        <p class="note">${doneToday.size} completed today.</p></article>
    </div>
    <div class="rule"></div>
    <h3 class="section-title">Set a Goal</h3>
    <form id="goal-form" class="card form-card">
      <label for="goal-title">Title</label>
      <input id="goal-title" type="text" maxlength="160" required placeholder="e.g. Train before work">
      <label for="goal-desc">Description (optional)</label>
      <textarea id="goal-desc" rows="2" maxlength="1000"></textarea>
      <div class="form-grid">
        <div><label for="goal-category">Category</label>
          <select id="goal-category">${catOptions}</select></div>
        <div><label for="goal-frequency">Frequency</label>
          <select id="goal-frequency">${freqOptions}</select></div>
        <div><label for="goal-target">Target date (optional)</label>
          <input id="goal-target" type="date"></div>
        <div><label for="goal-partner">Accountability partner (optional)</label>
          <select id="goal-partner"><option value="">None</option>${partnerOptions}</select></div>
      </div>
      <label class="check-row"><input type="checkbox" id="goal-challenge">
        Make it a group challenge — the other founders can complete it too</label>
      <button class="btn" type="submit">Add Goal</button>
      <p class="form-msg" id="goal-msg" role="status"></p>
    </form>
    <div class="rule"></div>
    <h3 class="section-title">Group Challenges</h3>
    ${challenges.length
      ? `<div class="stack">${challenges.map((g) => goalCard(g, true)).join("")}</div>`
      : `<div class="empty"><h3>No group challenges yet</h3>
         <p>Set a goal above and check “group challenge” to put the whole brotherhood on it.</p></div>`}
    <div class="rule"></div>
    <h3 class="section-title">Your Goals</h3>
    ${active.length
      ? `<div class="stack">${active.map((g) => goalCard(g, false)).join("")}</div>`
      : `<div class="empty"><h3>No active goals</h3>
         <p>Discipline is the rent. Set your first goal above — daily goals are worth 10 points each.</p></div>`}
    ${closed.length ? `<div class="rule"></div>
      <h3 class="section-title">Completed & Archived</h3>
      <div class="stack">${closed.map((g) => goalCard(g, false)).join("")}</div>` : ""}`;

  $("#goal-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("goal-msg", "");
    const isChallenge = $("#goal-challenge").checked;
    const { error } = await sb.from("goals").insert({
      owner_id: currentUser.id,
      group_id: groupId(),
      title: $("#goal-title").value.trim(),
      description: $("#goal-desc").value.trim() || null,
      category: $("#goal-category").value,
      frequency: $("#goal-frequency").value,
      target_date: $("#goal-target").value || null,
      accountability_partner_id: $("#goal-partner").value || null,
      is_group_challenge: isChallenge,
    });
    busy(e.target, false);
    if (error) { setMsg("goal-msg", error.message); return; }
    toast(isChallenge ? "Group challenge set." : "Goal set. Now go earn it.");
    goTo("grind");
  });
  main.querySelectorAll("[data-progress]").forEach((range) => {
    range.addEventListener("input", () => {
      const out = $("#progress-val-" + range.dataset.progress);
      if (out) out.textContent = range.value + "%";
    });
  });
}

/* ---------------- Faith ---------------- */
async function renderFaith(main) {
  const [roster, journalsRes, prayersRes] = await Promise.all([
    loadRoster(),
    sb.from("faith_journals").select("*")
      .order("created_at", { ascending: false }).limit(50),
    sb.from("prayer_intentions").select("*")
      .order("created_at", { ascending: false }).limit(50),
  ]);
  if (journalsRes.error) throw journalsRes.error;
  if (prayersRes.error) throw prayersRes.error;
  const journals = journalsRes.data || [];
  const prayers = prayersRes.data || [];
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };
  let verse = null;
  try { verse = await fetchScripture(); } catch (e) { verse = null; }
  const verseDone = await scriptureDoneToday();

  const journalCard = (j) => {
    const mine = j.user_id === currentUser.id;
    return `<article class="card faith-entry">
      <div class="goal-head"><strong>${esc(j.title || "Untitled")}</strong>
        <span class="tag dim">${esc(j.entry_type.replace("_", " "))}</span>
        <span class="tag ${j.shared ? "gold" : "dim"}">${j.shared ? "Shared" : "Private"}</span>
      </div>
      ${j.verse_reference ? `<p class="verse-ref">${esc(j.verse_reference)}</p>` : ""}
      <p class="entry-body">${esc(j.body)}</p>
      <p class="note small">${esc(nameOf(j.user_id))} · ${fmtWhen(j.created_at)}</p>
      ${mine ? `<div class="goal-actions">
        <button class="chip" data-action="toggle-journal-shared" data-id="${j.id}" data-shared="${j.shared}">
          ${j.shared ? "Make Private" : "Share with Group"}</button>
        <button class="chip" data-action="delete-journal" data-id="${j.id}">Delete</button>
      </div>` : ""}
    </article>`;
  };
  const prayerCard = (p) => {
    const mine = p.user_id === currentUser.id;
    return `<article class="card faith-entry${p.answered ? " answered" : ""}">
      <div class="goal-head"><strong>${esc(p.title)}</strong>
        <span class="tag ${p.shared ? "gold" : "dim"}">${p.shared ? "Shared" : "Private"}</span>
        ${p.answered ? `<span class="tag gold">Answered</span>` : ""}
      </div>
      ${p.body ? `<p class="entry-body">${esc(p.body)}</p>` : ""}
      <p class="note small">${esc(nameOf(p.user_id))} · ${fmtWhen(p.created_at)}${p.answered_at ? ` · Answered ${esc(String(p.answered_at).slice(0, 10))}` : ""}</p>
      ${mine ? `<div class="goal-actions">
        <button class="chip" data-action="toggle-prayer-answered" data-id="${p.id}" data-answered="${p.answered}">
          ${p.answered ? "Reopen" : "Mark Answered"}</button>
        <button class="chip" data-action="toggle-prayer-shared" data-id="${p.id}" data-shared="${p.shared}">
          ${p.shared ? "Make Private" : "Share with Group"}</button>
        <button class="chip" data-action="delete-prayer" data-id="${p.id}">Delete</button>
      </div>` : ""}
    </article>`;
  };

  main.innerHTML = `<div class="faith-wrap">
    ${pageHead("The Compound · Faith", "Faith",
      "Scripture, reflection, and prayer. Private by default — you choose what the brotherhood sees. Consistency over competition.")}
    <div class="grid">${scriptureCardHTML(verse, verseDone, false)}</div>
    <div class="rule"></div>
    <h3 class="section-title">Journal & Reflections</h3>
    <form id="journal-form" class="card form-card">
      <div class="form-grid">
        <div><label for="journal-type">Type</label>
          <select id="journal-type">
            <option value="journal">Journal</option>
            <option value="reflection">Reflection</option>
            <option value="favorite_verse">Favorite verse</option>
            <option value="milestone">Faith milestone</option>
          </select></div>
        <div><label for="journal-title">Title (optional)</label>
          <input id="journal-title" type="text" maxlength="160"></div>
        <div><label for="journal-verse">Verse reference (optional)</label>
          <input id="journal-verse" type="text" maxlength="80" placeholder="e.g. Colossians 3:23"></div>
      </div>
      <label for="journal-body">Entry</label>
      <textarea id="journal-body" rows="4" maxlength="8000" required></textarea>
      <label class="check-row"><input type="checkbox" id="journal-shared">
        Share with the group (otherwise only you can see it)</label>
      <button class="btn" type="submit">Save Entry</button>
      <p class="form-msg" id="journal-msg" role="status"></p>
    </form>
    <div class="stack" style="margin-top:16px">
      ${journals.length ? journals.map(journalCard).join("")
        : `<div class="empty"><h3>No entries yet</h3>
           <p>Your journal starts private. Write the first one above.</p></div>`}
    </div>
    <div class="rule"></div>
    <h3 class="section-title">Prayer Intentions</h3>
    <form id="prayer-form" class="card form-card">
      <label for="prayer-title">Intention</label>
      <input id="prayer-title" type="text" maxlength="160" required>
      <label for="prayer-body">Details (optional)</label>
      <textarea id="prayer-body" rows="3" maxlength="4000"></textarea>
      <label class="check-row"><input type="checkbox" id="prayer-shared">
        Share with the group so they can pray with you</label>
      <button class="btn" type="submit">Add Intention</button>
      <p class="form-msg" id="prayer-msg" role="status"></p>
    </form>
    <div class="stack" style="margin-top:16px">
      ${prayers.length ? prayers.map(prayerCard).join("")
        : `<div class="empty"><h3>No prayer intentions yet</h3>
           <p>Add one above — private unless you choose to share it.</p></div>`}
    </div>
  </div>`;

  $("#journal-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("journal-msg", "");
    const { error } = await sb.from("faith_journals").insert({
      user_id: currentUser.id,
      group_id: groupId(),
      entry_type: $("#journal-type").value,
      title: $("#journal-title").value.trim() || null,
      verse_reference: $("#journal-verse").value.trim() || null,
      body: $("#journal-body").value.trim(),
      shared: $("#journal-shared").checked,
    });
    busy(e.target, false);
    if (error) { setMsg("journal-msg", error.message); return; }
    toast("Entry saved.");
    goTo("faith");
  });
  $("#prayer-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("prayer-msg", "");
    const { error } = await sb.from("prayer_intentions").insert({
      user_id: currentUser.id,
      group_id: groupId(),
      title: $("#prayer-title").value.trim(),
      body: $("#prayer-body").value.trim() || null,
      shared: $("#prayer-shared").checked,
    });
    busy(e.target, false);
    if (error) { setMsg("prayer-msg", error.message); return; }
    toast("Prayer intention added.");
    goTo("faith");
  });
}


/* ---------------- The Compound Challenge ----------------
   Workout accountability. One check-in per member per day
   (America/New_York), written through security-definer RPCs
   (supabase/phase3c.sql) that also post to the feed.
   Leaderboard ranks workouts — no points are awarded here. */
const WORKOUT_TYPES = ["Legs", "Push", "Pull", "Shoulders", "Arms",
  "Full Body", "Cardio", "Sports Training", "Other"];

function dateKey(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
    "-" + String(d.getDate()).padStart(2, "0");
}
function shiftDateKey(key, days) {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return dateKey(dt);
}
function workoutStreaks(dateKeys) {
  const set = new Set(dateKeys);
  const today = todayET();
  let cursor = set.has(today) ? today : shiftDateKey(today, -1);
  let current = 0;
  while (set.has(cursor)) { current++; cursor = shiftDateKey(cursor, -1); }
  let longest = 0, run = 0, prev = null;
  [...set].sort().forEach((k) => {
    run = prev && shiftDateKey(prev, 1) === k ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = k;
  });
  return { current, longest };
}
function weekKeys() {
  // Monday-start week containing today (ET).
  const [y, m, d] = todayET().split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const dow = (dt.getDay() + 6) % 7; // Mon=0
  const monday = dateKey(new Date(y, m - 1, d - dow));
  return Array.from({ length: 7 }, (_, i) => shiftDateKey(monday, i));
}
async function loadCheckins() {
  const { data, error } = await sb.from("workout_checkins")
    .select("user_id, workout_date, workout_type")
    .eq("group_id", groupId())
    .order("workout_date", { ascending: false })
    .limit(2000);
  if (error) throw error;
  return data || [];
}
function challengeStandings(roster, checkins) {
  const wk = new Set(weekKeys());
  return roster.map((m) => {
    const mine = checkins.filter((c) => c.user_id === m.user_id);
    const streaks = workoutStreaks(mine.map((c) => c.workout_date));
    return {
      ...m,
      total: mine.length,
      currentStreak: streaks.current,
      longestStreak: streaks.longest,
      thisWeek: mine.filter((c) => wk.has(c.workout_date)).length,
    };
  }).sort((a, b) => b.total - a.total || b.currentStreak - a.currentStreak);
}

async function renderChallenge(main) {
  const [roster, checkins] = await Promise.all([loadRoster(), loadCheckins()]);
  const today = todayET();
  const mine = checkins.filter((c) => c.user_id === currentUser.id);
  const todayRow = mine.find((c) => c.workout_date === today) || null;
  const streaks = workoutStreaks(mine.map((c) => c.workout_date));
  const wk = weekKeys();
  const myWeek = new Set(mine.map((c) => c.workout_date));
  const board = challengeStandings(roster, checkins);

  const typeChips = WORKOUT_TYPES.map((t) => `
    <button type="button" class="chip workout-type${todayRow && todayRow.workout_type === t ? " on" : ""}"
      data-action="workout-type" data-type="${esc(t)}">${esc(t)}</button>`).join("");

  const weekDots = wk.map((k, i) => `
    <div class="week-dot${myWeek.has(k) ? " done" : ""}${k === today ? " today" : ""}">
      <span>${"MTWTFSS"[i]}</span></div>`).join("");

  const historyRows = mine.slice(0, 30).map((c) => `
    <div class="board-row">
      <span class="who"><strong>${esc(c.workout_type)}</strong>
      <small>${new Date(c.workout_date + "T12:00:00").toLocaleDateString("en-US",
        { weekday: "short", month: "short", day: "numeric", year: "numeric" })}</small></span>
      ${c.workout_date === today ? `<span class="done-note">Today</span>` : ""}
    </div>`).join("");

  const boardRows = board.map((m, i) => `
    <div class="board-row${i === 0 && m.total > 0 ? " first" : ""}${m.user_id === currentUser.id ? " me" : ""}">
      <span class="rank">${i + 1}</span>${memberButton(m, "sm")}
      <span class="who">${esc(m.name)}
        <small>${esc(memberIdentityLine(m))} · ${m.currentStreak}-day streak · ${m.thisWeek} this week</small></span>
      <span class="pts">${m.total}<small>workouts</small></span></div>`).join("");

  main.innerHTML = `
    ${pageHead("The Compound Challenge", "Did You Work Out Today?",
      "Check in, protect the streak, and keep the brotherhood honest. More Than A Lifestyle. It's a Legacy.")}
    <div class="grid">
      <article class="card challenge-checkin"><h3>Today's Check-In</h3>
        ${todayRow
          ? `<div class="big">${esc(todayRow.workout_type)} ✓</div>
             <p class="note">Checked in for today. Change the type below if plans shifted.</p>`
          : `<div class="big">Not yet</div>
             <p class="note">Pick today's workout and check in.</p>`}
        <div class="workout-types" data-selected="${todayRow ? esc(todayRow.workout_type) : ""}">${typeChips}</div>
        <button class="btn small" data-action="workout-checkin">
          ${todayRow ? "Update Check-In" : "Check In"}</button>
        ${todayRow ? `<button class="btn ghost small" data-action="workout-undo">Undo Today</button>` : ""}
        <p class="form-msg" id="challenge-msg" role="status"></p>
      </article>
      <article class="card"><h3>Your Streak</h3>
        <div class="big">${streaks.current} day${streaks.current === 1 ? "" : "s"}</div>
        <p class="note">Longest streak: ${streaks.longest} day${streaks.longest === 1 ? "" : "s"} ·
          ${mine.length} total workout${mine.length === 1 ? "" : "s"}.</p>
        <div class="week-dots">${weekDots}</div>
        <p class="note small">This week, Monday to Sunday.</p>
      </article>
    </div>
    <div class="grid two">
      <article class="card"><h3>Challenge Leaderboard</h3>
        <div class="board" style="margin-top:14px">${boardRows}</div>
        <p class="note small">Ranked by total check-ins; current streak breaks ties.</p>
      </article>
      <article class="card"><h3>Your History</h3>
        <div class="board" style="margin-top:14px">
          ${historyRows || `<p class="note">No workouts logged yet. First check-in starts the record.</p>`}
        </div>
      </article>
    </div>`;
}

/* ---------------- Business (Phase 4) ----------------
   Ventures are owner-run and brotherhood-visible. Milestone
   completion is RPC-only (25 points, once, feed entry). */
const VENTURE_STAGES = [
  ["idea", "Idea"], ["building", "Building"],
  ["launched", "Launched"], ["growing", "Growing"],
];
const stageLabel = (v) =>
  (VENTURE_STAGES.find(([k]) => k === v) || [v, v])[1];

async function renderBusiness(main) {
  const [roster, venturesRes] = await Promise.all([
    loadRoster(),
    sb.from("business_projects").select("*")
      .eq("group_id", groupId())
      .order("created_at", { ascending: true }),
  ]);
  if (venturesRes.error) throw venturesRes.error;
  const ventures = venturesRes.data || [];
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };

  let milestones = [];
  if (ventures.length) {
    const { data, error } = await sb.from("business_milestones")
      .select("*")
      .in("business_id", ventures.map((v) => v.id))
      .order("created_at", { ascending: true });
    if (error) throw error;
    milestones = data || [];
  }
  const msOf = (id) => milestones.filter((m) => m.business_id === id);

  const stageOptions = VENTURE_STAGES
    .map(([v, l]) => `<option value="${v}">${l}</option>`).join("");

  const ventureCard = (v) => {
    const mine = v.owner_id === currentUser.id;
    const archived = v.status === "archived";
    const ms = msOf(v.id);
    const done = ms.filter((m) => m.completed_at).length;
    const pct = ms.length ? Math.round((100 * done) / ms.length) : 0;
    const msRows = ms.map((m) => `
      <div class="board-row">
        <span class="who"><strong>${esc(m.title)}</strong>
          <small>${m.completed_at
            ? "Done " + new Date(m.completed_at).toLocaleDateString("en-US",
                { month: "short", day: "numeric", year: "numeric" })
            : m.target_date ? "Target " + esc(m.target_date) : "Pending"}</small></span>
        ${mine && !archived
          ? (m.completed_at
            ? `<span class="done-note">Done · +25</span>
               <button class="chip" data-action="reopen-milestone" data-id="${m.id}">Reopen</button>`
            : `<button class="btn small" data-action="complete-milestone" data-id="${m.id}">Complete · +25</button>
               <button class="chip" data-action="delete-milestone" data-id="${m.id}">Delete</button>`)
          : (m.completed_at ? `<span class="done-note">Done</span>` : "")}
      </div>`).join("");
    return `<article class="card venture-card${archived ? " archived" : ""}">
      <div class="goal-head"><strong>${esc(v.name)}</strong>
        <span class="tag${archived ? " dim" : " gold"}">${archived ? "Archived" : esc(stageLabel(v.status))}</span>
        ${v.category ? `<span class="tag dim">${esc(v.category)}</span>` : ""}
      </div>
      <p class="note small">By ${esc(nameOf(v.owner_id))}${mine ? " (you)" : ""}${
        v.website_url
          ? ` · <a href="${esc(v.website_url)}" target="_blank" rel="noopener noreferrer">Visit site</a>`
          : ""}</p>
      ${v.description ? `<p class="note">${esc(v.description)}</p>` : ""}
      <div class="progress-bar"><span style="width:${pct}%"></span></div>
      <p class="note small">${done}/${ms.length} milestones${ms.length ? ` · ${pct}%` : ""}</p>
      <div class="board" style="margin-top:8px">
        ${msRows || `<p class="note small">No milestones yet${mine && !archived ? " — set the first target below." : "."}</p>`}
      </div>
      ${mine && !archived ? `
      <form class="milestone-form" data-venture="${v.id}">
        <input type="text" maxlength="160" required
          placeholder="New milestone — e.g. First paying client"
          aria-label="Milestone title">
        <input type="date" aria-label="Target date (optional)">
        <button class="btn small" type="submit">Add Milestone</button>
      </form>
      <div class="goal-actions">
        <button class="chip" data-action="edit-venture" data-id="${v.id}">Edit Venture</button>
        <button class="chip" data-action="archive-venture" data-id="${v.id}">Archive</button>
      </div>` : ""}
      ${mine && archived ? `
      <div class="goal-actions">
        <button class="chip" data-action="restore-venture" data-id="${v.id}">Restore</button>
      </div>` : ""}
    </article>`;
  };

  const active = ventures.filter((v) => v.status !== "archived");
  const archived = ventures.filter((v) => v.status === "archived");

  main.innerHTML = `
    ${pageHead("The Compound · Business", "Business",
      "Ventures, milestones, and practical accountability for building something real. Completing a milestone banks 25 points — once, server-scored.")}
    <div class="grid">
      <article class="card"><h3>Ventures on the Board</h3>
        <div class="big">${active.length}</div>
        <p class="note">Across the brotherhood. Yours: ${active.filter((v) => v.owner_id === currentUser.id).length}.</p></article>
      <article class="card"><h3>Milestones Banked</h3>
        <div class="big">${milestones.filter((m) => m.completed_at).length}</div>
        <p class="note">25 League points each, permanent in the ledger.</p></article>
    </div>
    <div class="rule"></div>
    <h3 class="section-title" id="venture-form-title">Start a Venture</h3>
    <form id="venture-form" class="card form-card">
      <input type="hidden" id="venture-id" value="">
      <label for="venture-name">Venture name</label>
      <input id="venture-name" type="text" maxlength="120" required
        placeholder="e.g. Davis Media Group">
      <label for="venture-desc">Description (optional)</label>
      <textarea id="venture-desc" rows="2" maxlength="1000"
        placeholder="What are you building, and for who?"></textarea>
      <div class="form-grid">
        <div><label for="venture-category">Category / industry (optional)</label>
          <input id="venture-category" type="text" maxlength="80"
            placeholder="e.g. Media, Real estate, Apparel"></div>
        <div><label for="venture-stage">Stage</label>
          <select id="venture-stage">${stageOptions}</select></div>
        <div><label for="venture-website">Website (optional, https)</label>
          <input id="venture-website" type="url" maxlength="300"
            placeholder="https://…"></div>
      </div>
      <button class="btn" type="submit" id="venture-submit">Add Venture</button>
      <button class="btn ghost" type="button" id="venture-cancel-edit"
        style="display:none">Cancel Edit</button>
      <p class="form-msg" id="venture-msg" role="status"></p>
    </form>
    <div class="rule"></div>
    <h3 class="section-title">The Brotherhood Board</h3>
    ${active.length
      ? `<div class="stack">${active.map(ventureCard).join("")}</div>`
      : `<div class="empty"><h3>No ventures yet</h3>
         <p>Every empire in this room starts as a name on this board. Put yours up.</p></div>`}
    ${archived.length ? `<div class="rule"></div>
      <h3 class="section-title">Archived</h3>
      <div class="stack">${archived.map(ventureCard).join("")}</div>` : ""}`;

  const resetVentureForm = () => {
    $("#venture-form").reset();
    $("#venture-id").value = "";
    $("#venture-form-title").textContent = "Start a Venture";
    $("#venture-submit").textContent = "Add Venture";
    $("#venture-cancel-edit").style.display = "none";
    setMsg("venture-msg", "");
  };
  main._editVenture = (id) => {
    const v = ventures.find((x) => x.id === id);
    if (!v) return;
    $("#venture-id").value = v.id;
    $("#venture-name").value = v.name || "";
    $("#venture-desc").value = v.description || "";
    $("#venture-category").value = v.category || "";
    $("#venture-stage").value =
      VENTURE_STAGES.some(([k]) => k === v.status) ? v.status : "idea";
    $("#venture-website").value = v.website_url || "";
    $("#venture-form-title").textContent = "Edit Venture";
    $("#venture-submit").textContent = "Save Changes";
    $("#venture-cancel-edit").style.display = "";
    $("#venture-form").scrollIntoView({ behavior: "smooth", block: "start" });
    $("#venture-name").focus();
  };
  $("#venture-cancel-edit").addEventListener("click", resetVentureForm);

  $("#venture-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("venture-msg", "");
    const website = $("#venture-website").value.trim();
    if (website && !/^https:\/\//i.test(website)) {
      busy(e.target, false);
      setMsg("venture-msg", "Website must start with https://");
      return;
    }
    const payload = {
      name: $("#venture-name").value.trim(),
      description: $("#venture-desc").value.trim() || null,
      category: $("#venture-category").value.trim() || null,
      status: $("#venture-stage").value,
      website_url: website || null,
      updated_at: new Date().toISOString(),
    };
    const editId = $("#venture-id").value;
    const { error } = editId
      ? await sb.from("business_projects").update(payload)
          .eq("id", editId).eq("owner_id", currentUser.id)
      : await sb.from("business_projects").insert({
          ...payload, owner_id: currentUser.id, group_id: groupId(),
          shared: true,
        });
    busy(e.target, false);
    if (error) { setMsg("venture-msg", error.message); return; }
    toast(editId ? "Venture updated." : "Venture on the board. Now build it.");
    goTo("business");
  });

  main.querySelectorAll(".milestone-form").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); busy(form, true);
      const [titleInput, dateInput] = form.querySelectorAll("input");
      const { error } = await sb.from("business_milestones").insert({
        business_id: form.dataset.venture,
        title: titleInput.value.trim(),
        target_date: dateInput.value || null,
      });
      busy(form, false);
      if (error) { toast(error.message, false); return; }
      toast("Milestone set. 25 points when it falls.");
      goTo("business");
    });
  });
}

/* ---------------- The Season (Phase 4b) ----------------
   Northwestern Girls Basketball scores, record, and schedule.
   Private by design: only the founding admin and members he
   grants (season_viewers) can see it — nav hides it otherwise
   and RLS blocks reads server-side. Admin edits; viewers
   read-only. No points, no feed. */
function seasonIsFinal(g) {
  return g.our_score != null && g.their_score != null;
}
function seasonRecord(games) {
  const rec = { w: 0, l: 0, t: 0, homeW: 0, homeL: 0, awayW: 0, awayL: 0 };
  (games || []).filter(seasonIsFinal).forEach((g) => {
    const won = Number(g.our_score) > Number(g.their_score);
    const lost = Number(g.our_score) < Number(g.their_score);
    if (won) rec.w++; else if (lost) rec.l++; else rec.t++;
    if (g.home_away === "home") { if (won) rec.homeW++; else if (lost) rec.homeL++; }
    if (g.home_away === "away") { if (won) rec.awayW++; else if (lost) rec.awayL++; }
  });
  rec.label = rec.w + "-" + rec.l + (rec.t ? "-" + rec.t : "");
  return rec;
}
function seasonNextGame(games) {
  const open = (games || []).filter((g) => !seasonIsFinal(g))
    .slice().sort((a, b) => a.game_date.localeCompare(b.game_date));
  return open.find((g) => g.game_date >= todayET()) || open[0] || null;
}
function fmtSeasonDate(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric",
  });
}
function seasonMatchup(g) {
  if (g.home_away === "away") return "at " + g.opponent;
  if (g.home_away === "neutral") return g.opponent;
  return "vs " + g.opponent;
}
async function loadSeasonGames() {
  const { data, error } = await sb.from("season_games")
    .select("*").eq("group_id", groupId())
    .order("game_date", { ascending: true });
  if (error) throw error;
  return data || [];
}

async function renderSeason(main) {
  const admin = isFoundingAdmin();
  const games = await loadSeasonGames();
  const rec = seasonRecord(games);
  const finals = games.filter(seasonIsFinal)
    .slice().sort((a, b) => b.game_date.localeCompare(a.game_date));
  const upcoming = games.filter((g) => !seasonIsFinal(g))
    .slice().sort((a, b) => a.game_date.localeCompare(b.game_date));
  const next = seasonNextGame(games);

  let accessCard = "";
  if (admin) {
    const roster = await loadRoster();
    const { data: viewers, error: vErr } = await sb.from("season_viewers")
      .select("user_id").eq("group_id", groupId());
    if (vErr) throw vErr;
    const granted = new Set((viewers || []).map((v) => v.user_id));
    const rows = roster
      .filter((m) => m.role !== "founding_admin")
      .map((m) => `
        <div class="board-row">
          <span class="who"><strong>${esc(m.name)}</strong>
            <small>${granted.has(m.user_id) ? "Can view The Season" : "No access"}</small></span>
          <button class="chip${granted.has(m.user_id) ? " on" : ""}"
            data-action="toggle-season-viewer" data-id="${m.user_id}"
            data-granted="${granted.has(m.user_id) ? "1" : ""}">
            ${granted.has(m.user_id) ? "Revoke" : "Grant Access"}</button>
        </div>`).join("");
    accessCard = `
      <div class="rule"></div>
      <h3 class="section-title">Who Can See This</h3>
      <article class="card">
        <p class="note">Only you and the members you grant can see The Season.
          Everyone else doesn't even get the nav item.</p>
        <div class="board" style="margin-top:10px">
          ${rows || `<p class="note small">No other members yet — grant access here once the founders join.</p>`}
        </div>
      </article>`;
  }

  const resultRow = (g) => {
    const won = Number(g.our_score) > Number(g.their_score);
    const tied = Number(g.our_score) === Number(g.their_score);
    return `<div class="board-row season-row">
      <span class="season-badge ${won ? "win" : tied ? "tie" : "loss-badge"}">${won ? "W" : tied ? "T" : "L"}</span>
      <span class="who"><strong>${esc(seasonMatchup(g))}</strong>
        <small>${fmtSeasonDate(g.game_date)}${g.location ? " · " + esc(g.location) : ""}</small></span>
      <span class="season-score">${g.our_score}–${g.their_score}</span>
      ${admin ? `<button class="chip" data-action="edit-game" data-id="${g.id}">Edit</button>
                 <button class="chip" data-action="delete-game" data-id="${g.id}">Delete</button>` : ""}
    </div>`;
  };
  const upcomingRow = (g) => `
    <div class="board-row season-row">
      <span class="who"><strong>${esc(seasonMatchup(g))}</strong>
        <small>${fmtSeasonDate(g.game_date)}${g.tip_time ? " · " + esc(g.tip_time) : ""}${g.location ? " · " + esc(g.location) : ""}${g.game_date < todayET() ? " · score pending" : ""}</small></span>
      ${admin ? `<button class="chip" data-action="edit-game" data-id="${g.id}">Edit</button>
                 <button class="chip" data-action="delete-game" data-id="${g.id}">Delete</button>` : ""}
    </div>`;

  main.innerHTML = `
    ${pageHead("The Compound · The Season", "Northwestern Girls Basketball",
      "Scores, record, and schedule — shared with the members selected to see it.")}
    <div class="grid">
      <article class="card championship"><h3>Record</h3>
        <div class="big">${rec.label}</div>
        <p class="note">Home ${rec.homeW}-${rec.homeL} · Away ${rec.awayW}-${rec.awayL}</p></article>
      <article class="card"><h3>Next Game</h3>
        ${next
          ? `<div class="big" style="font-size:1.5rem">${esc(seasonMatchup(next))}</div>
             <p class="note">${fmtSeasonDate(next.game_date)}${next.tip_time ? " · " + esc(next.tip_time) : ""}${next.location ? " · " + esc(next.location) : ""}</p>`
          : `<div class="big">—</div><p class="note">No upcoming games on the schedule.</p>`}
      </article>
    </div>
    <div class="rule"></div>
    <h3 class="section-title">Schedule</h3>
    <article class="card"><div class="board">
      ${upcoming.length ? upcoming.map(upcomingRow).join("")
        : `<p class="note">No upcoming games listed.</p>`}
    </div></article>
    <div class="rule"></div>
    <h3 class="section-title">Results</h3>
    <article class="card"><div class="board">
      ${finals.length ? finals.map(resultRow).join("")
        : `<p class="note">No finals entered yet.</p>`}
    </div></article>
    ${admin ? `
    <div class="rule"></div>
    <h3 class="section-title" id="game-form-title">Add a Game</h3>
    <form id="game-form" class="card form-card">
      <input type="hidden" id="game-id" value="">
      <div class="form-grid">
        <div><label for="game-date">Date</label>
          <input id="game-date" type="date" required></div>
        <div><label for="game-opponent">Opponent</label>
          <input id="game-opponent" type="text" maxlength="120" required
            placeholder="e.g. Bellefontaine"></div>
        <div><label for="game-home-away">Home / Away</label>
          <select id="game-home-away">
            <option value="home">Home</option>
            <option value="away">Away</option>
            <option value="neutral">Neutral / Showcase</option>
          </select></div>
        <div><label for="game-tip">Tip time (optional)</label>
          <input id="game-tip" type="text" maxlength="30" placeholder="e.g. 7:00 PM"></div>
        <div><label for="game-location">Location (optional)</label>
          <input id="game-location" type="text" maxlength="160"
            placeholder="e.g. Northwestern HS"></div>
      </div>
      <div class="form-grid">
        <div><label for="game-our">Our score (blank = upcoming)</label>
          <input id="game-our" type="number" min="0" max="300" inputmode="numeric"></div>
        <div><label for="game-their">Their score</label>
          <input id="game-their" type="number" min="0" max="300" inputmode="numeric"></div>
      </div>
      <button class="btn" type="submit" id="game-submit">Add Game</button>
      <button class="btn ghost" type="button" id="game-cancel-edit"
        style="display:none">Cancel Edit</button>
      <p class="form-msg" id="game-msg" role="status"></p>
    </form>` : ""}
    ${accessCard}`;

  if (!admin) return;
  const resetGameForm = () => {
    $("#game-form").reset();
    $("#game-id").value = "";
    $("#game-form-title").textContent = "Add a Game";
    $("#game-submit").textContent = "Add Game";
    $("#game-cancel-edit").style.display = "none";
    setMsg("game-msg", "");
  };
  main._editGame = (id) => {
    const g = games.find((x) => x.id === id);
    if (!g) return;
    $("#game-id").value = g.id;
    $("#game-date").value = g.game_date;
    $("#game-opponent").value = g.opponent || "";
    $("#game-home-away").value = g.home_away || "home";
    $("#game-tip").value = g.tip_time || "";
    $("#game-location").value = g.location || "";
    $("#game-our").value = g.our_score == null ? "" : g.our_score;
    $("#game-their").value = g.their_score == null ? "" : g.their_score;
    $("#game-form-title").textContent = "Edit Game";
    $("#game-submit").textContent = "Save Changes";
    $("#game-cancel-edit").style.display = "";
    $("#game-form").scrollIntoView({ behavior: "smooth", block: "start" });
    $("#game-opponent").focus();
  };
  $("#game-cancel-edit").addEventListener("click", resetGameForm);
  $("#game-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("game-msg", "");
    const our = $("#game-our").value.trim();
    const their = $("#game-their").value.trim();
    if ((our === "") !== (their === "")) {
      busy(e.target, false);
      setMsg("game-msg", "Enter both scores for a final, or leave both blank for an upcoming game.");
      return;
    }
    const payload = {
      game_date: $("#game-date").value,
      opponent: $("#game-opponent").value.trim(),
      home_away: $("#game-home-away").value,
      tip_time: $("#game-tip").value.trim() || null,
      location: $("#game-location").value.trim() || null,
      our_score: our === "" ? null : Number(our),
      their_score: their === "" ? null : Number(their),
    };
    const editId = $("#game-id").value;
    const { error } = editId
      ? await sb.from("season_games").update(payload).eq("id", editId)
      : await sb.from("season_games").insert({ ...payload, group_id: groupId() });
    busy(e.target, false);
    if (error) { setMsg("game-msg", error.message); return; }
    toast(editId ? "Game updated." : "Game added to The Season.");
    goTo("season");
  });
}

/* ---------------- Live (Phase 4) ----------------
   The stream runs on the platform; The Compound holds the
   schedule, the RSVPs, and the screen. Embeds are built ONLY
   from a host whitelist — arbitrary URLs are never iframed. */
const LIVE_PLATFORMS = [
  ["youtube", "YouTube"], ["twitch", "Twitch"], ["other", "Other"],
];
const platformLabel = (v) =>
  (LIVE_PLATFORMS.find(([k]) => k === v) || [v, "Live"])[1];
const LIVE_WINDOW_MS = 3 * 3600000;

function isLiveNow(ev, now) {
  const t = (now || Date.now());
  const start = new Date(ev.starts_at).getTime();
  const end = ev.ends_at ? new Date(ev.ends_at).getTime()
    : start + LIVE_WINDOW_MS;
  return ev.status === "scheduled" && t >= start && t < end;
}
function eventEnded(ev, now) {
  const t = (now || Date.now());
  const start = new Date(ev.starts_at).getTime();
  const end = ev.ends_at ? new Date(ev.ends_at).getTime()
    : start + LIVE_WINDOW_MS;
  return t >= end;
}
function fmtEventTime(ts) {
  return new Date(ts).toLocaleString("en-US", {
    weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit",
  });
}

/* Parse a stream URL into an embeddable form.
   Returns { platform, embedUrl } for whitelisted YouTube/Twitch
   shapes, { platform: "other", url } for any other https URL
   (link out only), or null for non-https / unparseable input.
   parentHost is required by Twitch embeds. Pure — Node-tested. */
function parseStreamUrl(raw, parentHost) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch (e) { return null; }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  const seg = u.pathname.split("/").filter(Boolean);

  if (host === "youtube.com" || host === "www.youtube.com" ||
      host === "m.youtube.com") {
    let id = null;
    if (seg[0] === "watch") id = u.searchParams.get("v");
    else if (["shorts", "live", "embed", "v"].includes(seg[0])) id = seg[1];
    if (id && /^[\w-]{6,}$/.test(id)) {
      return { platform: "youtube",
        embedUrl: "https://www.youtube.com/embed/" + id };
    }
    return { platform: "other", url: u.href };
  }
  if (host === "youtu.be") {
    const id = seg[0];
    if (id && /^[\w-]{6,}$/.test(id)) {
      return { platform: "youtube",
        embedUrl: "https://www.youtube.com/embed/" + id };
    }
    return { platform: "other", url: u.href };
  }
  if (host === "twitch.tv" || host === "www.twitch.tv") {
    const parent = encodeURIComponent(parentHost || "localhost");
    if (seg[0] === "videos" && /^\d+$/.test(seg[1] || "")) {
      return { platform: "twitch",
        embedUrl: "https://player.twitch.tv/?video=" + seg[1] +
          "&parent=" + parent };
    }
    if (seg.length === 1 && /^[\w]{3,}$/.test(seg[0]) &&
        !["directory", "settings", "subscriptions", "wallet",
          "drops", "inventory"].includes(seg[0].toLowerCase())) {
      return { platform: "twitch",
        embedUrl: "https://player.twitch.tv/?channel=" +
          encodeURIComponent(seg[0]) + "&parent=" + parent };
    }
    return { platform: "other", url: u.href };
  }
  return { platform: "other", url: u.href };
}

function embedHTML(ev) {
  const parsed = parseStreamUrl(ev.event_url, window.location.hostname);
  if (parsed && parsed.embedUrl) {
    return `<div class="embed-wrap">
      <iframe src="${esc(parsed.embedUrl)}" title="${esc(ev.title)}"
        allow="accelerometer; autoplay; encrypted-media; picture-in-picture"
        allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>
    </div>`;
  }
  if (ev.event_url) {
    return `<a class="btn small" href="${esc(ev.event_url)}" target="_blank"
      rel="noopener noreferrer">Watch on ${esc(platformLabel(ev.platform))}</a>`;
  }
  return `<p class="note small">No stream link posted yet — check back before showtime.</p>`;
}

async function renderLive(main) {
  const [roster, eventsRes] = await Promise.all([
    loadRoster(),
    sb.from("live_events").select("*")
      .eq("group_id", groupId())
      .order("starts_at", { ascending: true })
      .limit(100),
  ]);
  if (eventsRes.error) throw eventsRes.error;
  const events = eventsRes.data || [];
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };

  let rsvps = [];
  if (events.length) {
    const { data, error } = await sb.from("live_event_attendees")
      .select("*")
      .in("event_id", events.map((e) => e.id));
    if (error) throw error;
    rsvps = data || [];
  }
  const rsvpsOf = (id) => rsvps.filter((r) => r.event_id === id);

  const now = Date.now();
  const upcoming = events.filter((e) =>
    e.status === "scheduled" && !eventEnded(e, now));
  const past = events.filter((e) =>
    e.status === "cancelled" || eventEnded(e, now))
    .sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at));
  const featured = upcoming.find((e) => isLiveNow(e, now)) || upcoming[0] || null;

  const eventCard = (ev, isFeatured) => {
    const mine = ev.host_id === currentUser.id;
    const live = isLiveNow(ev, now);
    const ended = eventEnded(ev, now);
    const cancelled = ev.status === "cancelled";
    const rows = rsvpsOf(ev.id);
    const going = rows.filter((r) => r.rsvp === "going");
    const declined = rows.filter((r) => r.rsvp === "declined");
    const myRsvp = rows.find((r) => r.user_id === currentUser.id);
    const canRsvp = !cancelled && !ended;
    return `<article class="card live-card${live ? " live-now" : ""}">
      <div class="goal-head"><strong>${esc(ev.title)}</strong>
        ${live ? `<span class="tag live-tag">● Live Now</span>` : ""}
        ${cancelled ? `<span class="tag dim">Cancelled</span>`
          : ended ? `<span class="tag dim">Ended</span>`
          : `<span class="tag gold">${esc(platformLabel(ev.platform))}</span>`}
      </div>
      <p class="note small">${fmtEventTime(ev.starts_at)} · Hosted by ${esc(nameOf(ev.host_id))}${mine ? " (you)" : ""}</p>
      ${ev.description ? `<p class="note">${esc(ev.description)}</p>` : ""}
      <p class="note small">${going.length} going${
        going.length ? ": " + esc(going.map((r) => nameOf(r.user_id)).join(", ")) : ""}${
        declined.length ? ` · Can't make it: ${esc(declined.map((r) => nameOf(r.user_id)).join(", "))}` : ""}</p>
      ${isFeatured && !cancelled ? embedHTML(ev) : ""}
      ${!isFeatured && !cancelled && ev.event_url ? `
        <div data-embed-slot="${ev.id}"></div>
        <div class="goal-actions">
          <button class="chip" data-action="toggle-embed" data-id="${ev.id}">
            ${ended ? "Watch Replay" : "Open Screen"}</button>
        </div>` : ""}
      <div class="goal-actions">
        ${canRsvp ? `
          <button class="btn small${myRsvp && myRsvp.rsvp === "going" ? "" : " ghost"}"
            data-action="rsvp" data-id="${ev.id}" data-rsvp="going">
            ${myRsvp && myRsvp.rsvp === "going" ? "You're In ✓" : "I'm Going"}</button>
          <button class="chip${myRsvp && myRsvp.rsvp === "declined" ? " on" : ""}"
            data-action="rsvp" data-id="${ev.id}" data-rsvp="declined">Can't Make It</button>` : ""}
        ${mine && !cancelled && !ended ? `
          <button class="chip" data-action="edit-live" data-id="${ev.id}">Edit</button>
          <button class="chip" data-action="cancel-live" data-id="${ev.id}">Cancel Event</button>` : ""}
      </div>
    </article>`;
  };

  const platformOptions = LIVE_PLATFORMS
    .map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  const restUpcoming = upcoming.filter((e) => !featured || e.id !== featured.id);

  main.innerHTML = `
    ${pageHead("The Compound · Live", "Live",
      "Scheduled sessions and watch parties. The stream runs on YouTube or Twitch — The Compound holds the schedule, the RSVPs, and the screen.")}
    ${featured ? `
      <h3 class="section-title">${isLiveNow(featured, now) ? "Live Now" : "Next Up"}</h3>
      <div class="stack">${eventCard(featured, true)}</div>
      <div class="rule"></div>` : ""}
    <h3 class="section-title" id="live-form-title">Schedule a Live</h3>
    <form id="live-form" class="card form-card">
      <input type="hidden" id="live-id" value="">
      <label for="live-title">Title</label>
      <input id="live-title" type="text" maxlength="160" required
        placeholder="e.g. Friday Night Watch Party">
      <label for="live-desc">Description (optional)</label>
      <textarea id="live-desc" rows="2" maxlength="1000"
        placeholder="What's the occasion?"></textarea>
      <div class="form-grid">
        <div><label for="live-starts">Date & time</label>
          <input id="live-starts" type="datetime-local" required></div>
        <div><label for="live-platform">Platform</label>
          <select id="live-platform">${platformOptions}</select></div>
        <div><label for="live-url">Stream link (https)</label>
          <input id="live-url" type="url" maxlength="500"
            placeholder="https://youtube.com/watch?v=…"></div>
      </div>
      <p class="note small" style="margin-top:10px">YouTube and Twitch links play
        right here in The Compound. Anything else becomes a watch link.</p>
      <button class="btn" type="submit" id="live-submit">Schedule Live</button>
      <button class="btn ghost" type="button" id="live-cancel-edit"
        style="display:none">Cancel Edit</button>
      <p class="form-msg" id="live-msg" role="status"></p>
    </form>
    <div class="rule"></div>
    <h3 class="section-title">Upcoming</h3>
    ${restUpcoming.length
      ? `<div class="stack">${restUpcoming.map((e) => eventCard(e, false)).join("")}</div>`
      : `<div class="empty"><h3>${featured ? "That's the whole slate" : "Nothing scheduled"}</h3>
         <p>${featured
           ? "One live on the calendar. Add another above."
           : "No live sessions on the calendar. Schedule the first one above."}</p></div>`}
    ${past.length ? `<div class="rule"></div>
      <h3 class="section-title">Archive</h3>
      <div class="stack">${past.slice(0, 20).map((e) => eventCard(e, false)).join("")}</div>` : ""}`;

  const resetLiveForm = () => {
    $("#live-form").reset();
    $("#live-id").value = "";
    $("#live-form-title").textContent = "Schedule a Live";
    $("#live-submit").textContent = "Schedule Live";
    $("#live-cancel-edit").style.display = "none";
    setMsg("live-msg", "");
  };
  main._editLive = (id) => {
    const ev = events.find((x) => x.id === id);
    if (!ev) return;
    $("#live-id").value = ev.id;
    $("#live-title").value = ev.title || "";
    $("#live-desc").value = ev.description || "";
    const d = new Date(ev.starts_at);
    const pad = (n) => String(n).padStart(2, "0");
    $("#live-starts").value =
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
      `T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    $("#live-platform").value = ev.platform || "other";
    $("#live-url").value = ev.event_url || "";
    $("#live-form-title").textContent = "Edit Live Event";
    $("#live-submit").textContent = "Save Changes";
    $("#live-cancel-edit").style.display = "";
    $("#live-form").scrollIntoView({ behavior: "smooth", block: "start" });
    $("#live-title").focus();
  };
  main._toggleEmbed = (id, btn) => {
    const ev = events.find((x) => x.id === id);
    const slot = document.querySelector(`[data-embed-slot="${id}"]`);
    if (!ev || !slot) return;
    if (slot.innerHTML) {
      slot.innerHTML = "";
      btn.textContent = eventEnded(ev) ? "Watch Replay" : "Open Screen";
    } else {
      slot.innerHTML = embedHTML(ev);
      btn.textContent = "Close Screen";
    }
  };
  $("#live-cancel-edit").addEventListener("click", resetLiveForm);

  $("#live-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("live-msg", "");
    const url = $("#live-url").value.trim();
    if (url && !parseStreamUrl(url, window.location.hostname)) {
      busy(e.target, false);
      setMsg("live-msg", "Stream link must be a valid https:// URL.");
      return;
    }
    const starts = new Date($("#live-starts").value);
    if (isNaN(starts.getTime())) {
      busy(e.target, false);
      setMsg("live-msg", "Pick a valid date and time.");
      return;
    }
    const editId = $("#live-id").value;
    let error;
    if (editId) {
      ({ error } = await sb.from("live_events").update({
        title: $("#live-title").value.trim(),
        description: $("#live-desc").value.trim() || null,
        starts_at: starts.toISOString(),
        platform: $("#live-platform").value,
        event_url: url || null,
        updated_at: new Date().toISOString(),
      }).eq("id", editId).eq("host_id", currentUser.id));
    } else {
      ({ error } = await sb.rpc("create_live_event", {
        p_title: $("#live-title").value.trim(),
        p_description: $("#live-desc").value.trim() || null,
        p_starts_at: starts.toISOString(),
        p_platform: $("#live-platform").value,
        p_event_url: url || null,
      }));
    }
    busy(e.target, false);
    if (error) { setMsg("live-msg", error.message); return; }
    toast(editId ? "Live event updated." : "Live scheduled. The brotherhood has been notified in the feed.");
    goTo("live");
  });
}

/* ---------------- The League (merged with Standings 2026-12-18) ----------------
   One championship section: Overall Compound Standings + the five
   leaderboards on top, then the weekly/monthly Points Race, points
   by category, recent ledger, achievements, Hall of Fame, How
   Scoring Works, and Standings Admin. The old all-time League
   board duplicated the Point Leader tab, so it was removed —
   all-time points rank once, on that tab. No schema change. */
async function standingsSection() {
  let st = null, stError = null;
  try {
    await sb.rpc("record_standings_snapshot");
    const { data, error } = await sb.rpc("compound_standings",
      { p_group: groupId() });
    if (error) throw error;
    st = data;
  } catch (e) { stError = e; }

  let admin = null;
  if (isFoundingAdmin() && st) {
    try {
      const { data, error } = await sb.rpc("standings_admin_overview");
      if (!error) admin = data;
    } catch (e) { admin = null; }
  }

  if (!st) {
    return { top: `<div class="empty"><h3>Overall standings not connected yet</h3>
       <p>Run <code>supabase/standings.sql</code>, then reload.
       ${stError ? esc(stError.message) : ""}</p></div>`,
      how: "", admin: "", bind: () => {} };
  }

  const members = st.members || [];
  const me = members.find((m) => m.user_id === currentUser.id);
  const medal = (i) => i === 0 ? " medal-gold"
    : i === 1 ? " medal-silver" : i === 2 ? " medal-bronze" : "";
  const move = (m) => m.rank_movement == null
    ? `<small>— new</small>`
    : m.rank_movement > 0 ? `<small class="gain">▲ ${m.rank_movement} (was #${m.previous_rank})</small>`
    : m.rank_movement < 0 ? `<small class="loss">▼ ${-m.rank_movement} (was #${m.previous_rank})</small>`
    : `<small>— held #${m.previous_rank}</small>`;
  const avatar = (m) => memberButton(
    { ...identityOf(m.user_id, m.display_name), ...m,
      avatar_config: (identityByUser[m.user_id] || {}).avatar_config,
      avatar_path: (identityByUser[m.user_id] || {}).avatar_path,
      jersey_number: (identityByUser[m.user_id] || {}).jersey_number,
      accent_color: (identityByUser[m.user_id] || {}).accent_color,
      rank_name: (identityByUser[m.user_id] || {}).rank_name,
      is_founder: (identityByUser[m.user_id] || {}).is_founder,
      display_title: (identityByUser[m.user_id] || {}).display_title }, "md");

  const boards = {
    overall: { label: "Overall Compound",
      sort: (a, b) => a.rank - b.rank,
      value: (m) => Number(m.overall_score).toFixed(1),
      detail: (m) => `Points ${Number(m.points_score).toFixed(1)} · Stock ${Number(m.stock_score).toFixed(1)} · Consistency ${Number(m.consistency_score).toFixed(1)}` },
    stock: { label: "Stock Market",
      sort: (a, b) => Number(b.return_percent) - Number(a.return_percent),
      value: (m) => fmtPct(m.return_percent),
      detail: (m) => `Stock score ${Number(m.stock_score).toFixed(1)} · return on effective capital` },
    investor: { label: "Top Investor",
      sort: (a, b) => Number(b.portfolio_value) - Number(a.portfolio_value),
      value: (m) => fmtMoney(m.portfolio_value),
      detail: (m) => `${fmtPct(m.return_percent)} return · totals only, holdings private` },
    points: { label: "Point Leader",
      sort: (a, b) => Number(b.lifetime_points) - Number(a.lifetime_points),
      value: (m) => m.lifetime_points + " pts",
      detail: (m) => `Points score ${Number(m.points_score).toFixed(1)} · lifetime earned, redemptions never subtract` },
    consistent: { label: "Most Consistent",
      sort: (a, b) => Number(b.consistency_score) - Number(a.consistency_score)
        || Number(b.active_days) - Number(a.active_days),
      value: (m) => Number(m.consistency_score).toFixed(0),
      detail: (m) => `${m.active_days} active days in ${st.consistency_window_days} · target ${m.consistency_target}` },
  };
  const board = boards[standingsBoard] || boards.overall;
  const rows = [...members].sort(board.sort).map((m, i) => `
    <div class="board-row big-row${medal(i)}${m.user_id === currentUser.id ? " me" : ""}">
      <span class="rank">${i + 1}</span>${avatar(m)}
      <span class="who">${esc(m.display_name)}
        <small>${esc(memberIdentityLine(identityOf(m.user_id, m.display_name)))}</small>
        <small>${board.detail(m)}</small>
        ${standingsBoard === "overall" ? move(m) : ""}</span>
      <span class="pts">${board.value(m)}</span>
    </div>`).join("");
  const tabBtn = (key) => `<button class="chip${standingsBoard === key ? " on" : ""}"
    data-action="standings-board" data-board="${key}">${boards[key].label}</button>`;

  const w = st.weights;
  const adminHTML = !isFoundingAdmin() ? "" : `
    <div class="rule"></div>
    <h3 class="section-title">Standings Admin</h3>
    ${!admin ? `<div class="empty"><h3>Admin data unavailable</h3>
      <p>Run supabase/standings.sql, then reload.</p></div>` : `
    <article class="card"><h3>Calculation Inputs</h3>
      <div class="board" style="margin-top:14px">
      ${admin.members.map((m) => `
        <div class="board-row"><span class="who"><strong>#${m.rank} ${esc(m.display_name)}</strong>
          <small>${m.lifetime_points} lifetime pts → ${Number(m.points_score).toFixed(1)}
            · ${fmtPct(m.return_percent)} return → ${Number(m.stock_score).toFixed(1)}
            · ${m.active_days}/${m.consistency_target} active days → ${Number(m.consistency_score).toFixed(1)}
            · overall ${Number(m.overall_score).toFixed(1)}${m.previous_overall_score != null
              ? ` (${Number(m.overall_change) >= 0 ? "+" : ""}${Number(m.overall_change).toFixed(1)} vs ${esc(admin.previous_snapshot_date || "prev")})` : ""}
            ${m.unusual_change ? ` · <strong class="loss">UNUSUAL CHANGE — review</strong>` : ""}</small></span>
          <span class="pts">${Number(m.overall_score).toFixed(1)}</span></div>`).join("")}
      </div>
      <p class="note small">Corrections go through the Exchange admin audited
        adjustment form — scores themselves are never hand-edited.</p>
    </article>
    <form id="standings-settings-form" class="card form-card" style="margin-top:16px">
      <h3>Scoring Weights & Caps</h3>
      <div class="form-grid">
        <div><label for="st-w-points">Points weight</label>
          <input id="st-w-points" type="number" step="0.01" min="0" max="1" value="${admin.settings.weight_points}"></div>
        <div><label for="st-w-stock">Stock weight</label>
          <input id="st-w-stock" type="number" step="0.01" min="0" max="1" value="${admin.settings.weight_stock}"></div>
        <div><label for="st-w-cons">Consistency weight</label>
          <input id="st-w-cons" type="number" step="0.01" min="0" max="1" value="${admin.settings.weight_consistency}"></div>
        <div><label for="st-cap">Points cap</label>
          <input id="st-cap" type="number" step="1" min="1" value="${admin.settings.points_cap}"></div>
        <div><label for="st-band">Stock band (±%)</label>
          <input id="st-band" type="number" step="1" min="1" value="${admin.settings.stock_band_percent}"></div>
        <div><label for="st-target">Consistency target days</label>
          <input id="st-target" type="number" step="1" min="1" value="${admin.settings.consistency_target_days}"></div>
      </div>
      <label for="st-reason">Reason (required, recorded in audit log)</label>
      <input id="st-reason" type="text" maxlength="300" required>
      <button class="btn small" type="submit">Save Scoring Settings</button>
      <p class="form-msg" id="st-settings-msg" role="status"></p>
    </form>
    <div class="grid two">
      <article class="card"><h3>Ranking History</h3>
        <div class="board" style="margin-top:14px">
        ${admin.history.slice(0, 30).map((h) => `
          <div class="board-row"><span class="who"><strong>#${h.rank} ${esc(h.display_name)}</strong>
            <small>${esc(h.snapshot_date)} · P ${Number(h.points_score).toFixed(0)}
              · S ${Number(h.stock_score).toFixed(0)}
              · C ${Number(h.consistency_score).toFixed(0)}</small></span>
            <span class="pts">${Number(h.overall_score).toFixed(1)}</span></div>`).join("")
          || `<p class="note">First snapshot records today.</p>`}
        </div></article>
      <article class="card"><h3>Audit Log</h3>
        <div class="board" style="margin-top:14px">
        ${admin.audit_log.slice(0, 20).map((a) => `
          <div class="board-row"><span class="who"><strong>${esc(a.action)}</strong>
            <small>${esc(JSON.stringify(a.details))} · ${fmtWhen(a.created_at)}</small></span></div>`).join("")
          || `<p class="note">No scoring changes recorded.</p>`}
        </div></article>
    </div>`}`;

  const topHTML = `
    ${me ? `<article class="card championship"><h3>Your Standing</h3>
      <div class="identity-inline">${memberButton(identityOf(currentUser.id, myName()), "md")}
      <div><div class="big">#${me.rank} of ${members.length} · ${Number(me.overall_score).toFixed(1)}</div>
      <p class="note">${esc(memberIdentityLine(identityOf(currentUser.id, myName())))}</p></div></div>
      <p class="note">Points ${Number(me.points_score).toFixed(1)} · Stock ${Number(me.stock_score).toFixed(1)}
        (${fmtPct(me.return_percent)}) · Consistency ${Number(me.consistency_score).toFixed(1)}
        · ${me.lifetime_points} lifetime points</p></article>` : ""}
    <div class="period-row" style="margin-top:16px">
      ${Object.keys(boards).map(tabBtn).join("")}
    </div>
    <article class="card championship"><h3>${board.label}</h3>
      <div class="board" style="margin-top:14px">${rows}</div>
      <p class="note small">Movement vs previous snapshot${st.previous_snapshot_date
        ? ` (${esc(st.previous_snapshot_date)})` : " — first snapshot today"}.
        Holdings and cash detail stay private.</p>
    </article>`;
  const howHTML = `
    <article class="card" style="margin-top:16px"><h3>How Scoring Works</h3>
      <p class="note"><strong>Overall = Points × ${Math.round(w.points * 100)}%
        + Stock × ${Math.round(w.stock * 100)}%
        + Consistency × ${Math.round(w.consistency * 100)}%</strong>, each 0–100.</p>
      <p class="note"><strong>Points:</strong> lifetime earned on a log curve
        capped at ${st.points_cap} — early points matter most, and redeeming
        points for virtual cash never lowers your score.</p>
      <p class="note"><strong>Stock:</strong> % return on effective capital
        (start + redeemed + admin cash), mapped −${Number(st.stock_band_percent)}% → 0,
        0% → 50, +${Number(st.stock_band_percent)}% → 100. Depositing virtual
        cash cannot inflate it. Holdings valued at latest cached quotes.</p>
      <p class="note"><strong>Consistency:</strong> active days in the last
        ${st.consistency_window_days} days vs a ${st.consistency_target_days}-day
        target (prorated for new members). An active day is a workout
        check-in, goal completion, Scripture completion, Game Day
        prediction, or completed business milestone.</p>
    </article>`;

  const bind = () => {
  const form = $("#standings-settings-form");
  if (form) form.addEventListener("submit", async (e) => {
    e.preventDefault(); busy(form, true);
    try {
      const { error } = await sb.rpc("admin_set_standings_settings", {
        p_weight_points: Number($("#st-w-points").value),
        p_weight_stock: Number($("#st-w-stock").value),
        p_weight_consistency: Number($("#st-w-cons").value),
        p_points_cap: Number($("#st-cap").value),
        p_stock_band_percent: Number($("#st-band").value),
        p_consistency_target_days: Number($("#st-target").value),
        p_reason: $("#st-reason").value,
      });
      if (error) throw error;
      toast("Scoring settings saved and audited.");
      goTo("league");
    } catch (err) {
      setMsg("st-settings-msg", err.message || String(err));
      busy(form, false);
    }
  });
  };
  return { top: topHTML, how: howHTML, admin: adminHTML, bind };
}


async function leagueSection() {
  const [roster, ledger, achRes, memberAchRes, streaksRes] = await Promise.all([
    loadRoster(),
    loadLedger(1000),
    sb.from("achievements").select("*").order("name"),
    sb.from("member_achievements").select("*").eq("group_id", groupId()),
    sb.from("goal_streaks").select("*"),
  ]);
  if (achRes.error) throw achRes.error;
  if (memberAchRes.error) throw memberAchRes.error;
  const achievements = achRes.data || [];
  const earned = memberAchRes.data || [];
  const streaks = {};
  (streaksRes.data || []).forEach((s) => { streaks[s.user_id] = s; });
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };

  const now = new Date();
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const since = leaguePeriod === "month" ? monthStart : weekStart;
  const board = standings(roster, ledger, since);

  const periodBtn = (key, label) =>
    `<button class="chip${leaguePeriod === key ? " on" : ""}"
      data-action="league-period" data-period="${key}">${label}</button>`;

  const boardRows = board.map((m, i) => {
    const s = streaks[m.user_id];
    return `<div class="board-row big-row${i === 0 ? " first" : ""}${m.user_id === currentUser.id ? " me" : ""}">
      <span class="rank">${i + 1}</span>${memberButton(m, "md")}
      <span class="who">${esc(m.name)}<small>${esc(memberIdentityLine(m))}${s ? ` · ${s.current_streak}-day streak` : ""}</small></span>
      <span class="pts">${m.points} pts</span></div>`;
  }).join("");

  // Category breakdown for the signed-in member (all-time).
  const byCategory = {};
  ledger.filter((r) => r.user_id === currentUser.id).forEach((r) => {
    const label = ACTIVITY_LABELS[r.activity_type] || r.activity_type;
    byCategory[label] = (byCategory[label] || 0) + r.points;
  });
  const categoryRows = Object.entries(byCategory)
    .sort((a, b) => b[1] - a[1])
    .map(([label, pts]) => `<div class="board-row"><span class="who">${esc(label)}</span>
      <span class="pts">${pts} pts</span></div>`).join("");

  const achCards = achievements.map((a) => {
    const holders = earned.filter((e) => e.achievement_id === a.id)
      .map((e) => nameOf(e.user_id));
    const mine = earned.some((e) => e.achievement_id === a.id && e.user_id === currentUser.id);
    return `<article class="card achievement${mine ? " earned" : " locked"}">
      <h3>${esc(a.name)}</h3>
      <p class="note">${esc(a.description)}</p>
      <p class="note small">${holders.length
        ? "Held by " + esc(holders.join(", "))
        : "Not yet unlocked by anyone."}</p>
    </article>`;
  }).join("");

  const recentRows = ledger.slice(0, 15).map((r) => `
    <div class="board-row"><span class="who">${esc(nameOf(r.user_id))}
      <small>${esc(ACTIVITY_LABELS[r.activity_type] || r.activity_type)}${r.note ? " · " + esc(r.note) : ""} · ${fmtWhen(r.created_at)}</small></span>
      <span class="pts">${r.points > 0 ? "+" : ""}${r.points}</span></div>`).join("");

  const pointsHTML = `
    <div class="rule"></div>
    <h3 class="section-title">Points Race</h3>
    <div class="period-row">${periodBtn("week", "This Week")}${periodBtn("month", "This Month")}</div>
    <article class="card championship"><h3>${leaguePeriod === "month" ? "This Month" : "This Week"}</h3>
      <div class="board" style="margin-top:14px">${boardRows}</div>
      ${board.every((m) => m.points === 0)
        ? `<p class="note" style="margin-top:12px">No points on the board yet in this period. First goal or Scripture completion takes the lead.</p>` : ""}
    </article>
    <p class="note small">All-time points live on the Point Leader board above — one ranking, shown once.</p>`;
  const restHTML = `
    <div class="grid two">
      <article class="card"><h3>Your Points by Category</h3>
        <div class="board" style="margin-top:14px">
          ${categoryRows || `<p class="note">Nothing banked yet. The Grind and Faith are open.</p>`}
        </div></article>
      <article class="card"><h3>Recent Ledger</h3>
        <div class="board" style="margin-top:14px">
          ${recentRows || `<p class="note">The ledger is empty — every future award will appear here with its source.</p>`}
        </div></article>
    </div>
    <div class="rule"></div>
    <h3 class="section-title">Achievements</h3>
    ${achievements.length
      ? `<div class="grid">${achCards}</div>`
      : `<div class="empty"><h3>No achievements defined yet</h3>
         <p>They seed with supabase/phase2.sql.</p></div>`}
    <div class="rule"></div>
    <h3 class="section-title">Hall of Fame</h3>
    <div class="empty"><h3>History starts now</h3>
      <p>Season champions and milestone moments will be enshrined here as the brotherhood makes them. Nothing to display yet — and nothing invented.</p></div>`;
  return { points: pointsHTML, rest: restHTML };
}


async function renderLeague(main) {
  const [standingsPart, leaguePart] = await Promise.all([
    standingsSection(), leagueSection(),
  ]);
  main.innerHTML = `
    ${pageHead("The Compound · The League", "The League",
      "One championship board. Overall standings combine points, stock performance, and consistency; every point comes from the permanent ledger — server-awarded, duplicate-proof, auditable.")}
    ${standingsPart.top}
    ${leaguePart.points}
    ${leaguePart.rest}
    ${standingsPart.how}
    ${standingsPart.admin}`;
  standingsPart.bind();
}

/* ---------------- The Market (Phase 3) ----------------
   Paper trading on real quotes. Quote source: Twelve Data
   (twelvedata.com) — verified CORS-open (Access-Control-Allow-
   Origin: *) with quote / time_series / symbol_search endpoints.
   Stooq, Yahoo, and Nasdaq were checked 2026-12-16 and are
   CORS-blocked or bot-walled from the browser, so they cannot
   be used client-side. A free Twelve Data key goes in
   config.js (TWELVE_DATA_API_KEY); without it, quotes show an
   honest unavailable state and trading stays disabled.
   Prices are NEVER fabricated. Every quote is labeled with its
   source and as-of time; cached quotes are labeled stale. */
const TD_KEY = (cfg.TWELVE_DATA_API_KEY || "").trim();
const marketConnected = TD_KEY.length > 0;
let marketQuote = null; // last searched quote {symbol,name,price,...}

function fmtMoney(n) {
  const v = Number(n) || 0;
  return (v < 0 ? "-$" : "$") + Math.abs(v).toLocaleString("en-US",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtPrice(n) {
  return "$" + Number(n).toLocaleString("en-US",
    { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}
function fmtPct(n) {
  const v = Number(n) || 0;
  return (v > 0 ? "+" : "") + v.toFixed(2) + "%";
}
function gainClass(n) { return Number(n) > 0 ? "gain" : Number(n) < 0 ? "loss" : ""; }
function validSymbol(s) { return /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s); }

/* Twelve Data free tier: 8 credits/minute, charged per symbol.
   Background work (daily scan, holdings/watchlist refresh, chart)
   must never spend the last credits a founder needs to get a
   trade quote — that starved a live buy on 2026-12-18. Reserve
   2 credits/minute for user-initiated quotes. */
const tdSpendLog = [];
function tdSpentLastMinute() {
  const cutoff = Date.now() - 60000;
  while (tdSpendLog.length && tdSpendLog[0] < cutoff) tdSpendLog.shift();
  return tdSpendLog.length;
}
function tdCanSpendBackground(credits) {
  return tdSpentLastMinute() + credits <= 6;
}
async function tdFetch(path, credits) {
  const n = Math.max(1, credits || 1);
  for (let i = 0; i < n; i++) tdSpendLog.push(Date.now());
  const res = await fetch("https://api.twelvedata.com/" + path +
    (path.includes("?") ? "&" : "?") + "apikey=" + encodeURIComponent(TD_KEY));
  if (!res.ok) throw new Error("Market data source unavailable (" + res.status + ")");
  const data = await res.json();
  if (data && data.status === "error") {
    throw new Error(data.message || "Market data source returned an error");
  }
  return data;
}
function normalizeQuote(symbol, d) {
  const price = Number(d.close);
  if (!price || price <= 0) return null;
  const ts = d.last_quote_at ? Number(d.last_quote_at) * 1000
    : d.timestamp ? Number(d.timestamp) * 1000 : null;
  return {
    symbol,
    name: d.name || null,
    price,
    change: d.change != null ? Number(d.change) : null,
    changePercent: d.percent_change != null ? Number(d.percent_change) : null,
    previousClose: d.previous_close != null ? Number(d.previous_close) : null,
    fiftyTwoWeek: d.fifty_two_week ? {
      low: Number(d.fifty_two_week.low) || null,
      high: Number(d.fifty_two_week.high) || null,
    } : null,
    volume: d.volume != null ? Number(d.volume) : null,
    averageVolume: d.average_volume != null ? Number(d.average_volume) : null,
    asOf: ts ? new Date(ts).toISOString() : null,
    provider: "Twelve Data",
  };
}
async function fetchQuote(symbol) {
  if (!marketConnected) throw new Error("Market data is not connected yet");
  const data = await tdFetch("quote?symbol=" + encodeURIComponent(symbol), 1);
  const q = normalizeQuote(symbol, data);
  if (!q) throw new Error("No quote found for " + symbol);
  cacheQuote(q);
  return q;
}
async function fetchQuotes(symbols) {
  // Batch where possible; returns {SYMBOL: quote}. Best-effort:
  // failures leave symbols unpriced rather than inventing prices.
  const out = {};
  if (!marketConnected || !symbols.length) return out;
  try {
    const data = await tdFetch("quote?symbol=" +
      symbols.map(encodeURIComponent).join(","), symbols.length);
    if (symbols.length === 1) {
      const q = normalizeQuote(symbols[0], data);
      if (q) out[symbols[0]] = q;
    } else {
      symbols.forEach((s) => {
        if (data[s] && data[s].status !== "error") {
          const q = normalizeQuote(s, data[s]);
          if (q) out[s] = q;
        }
      });
    }
  } catch (e) { /* honest: unpriced */ }
  Object.values(out).forEach(cacheQuote);
  return out;
}
function cacheQuote(q) {
  sb.rpc("cache_quote", {
    p_symbol: q.symbol,
    p_company_name: q.name,
    p_price: q.price,
    p_change_amount: q.change,
    p_change_percent: q.changePercent,
    p_provider: q.provider,
    p_as_of: q.asOf,
  }).then(() => {}, () => {});
}
async function fetchHistory(symbol) {
  const data = await tdFetch("time_series?symbol=" +
    encodeURIComponent(symbol) + "&interval=1day&outputsize=90", 1);
  const values = (data.values || [])
    .map((v) => ({ date: v.datetime, close: Number(v.close) }))
    .filter((v) => v.close > 0)
    .reverse();
  if (!values.length) throw new Error("No price history for " + symbol);
  return values;
}
function chartSVG(points) {
  const w = 640, h = 180, pad = 8;
  const closes = points.map((p) => p.close);
  const min = Math.min(...closes), max = Math.max(...closes);
  const span = max - min || 1;
  const step = (w - pad * 2) / Math.max(points.length - 1, 1);
  const coords = points.map((p, i) =>
    (pad + i * step).toFixed(1) + "," +
    (h - pad - ((p.close - min) / span) * (h - pad * 2)).toFixed(1)).join(" ");
  const up = closes[closes.length - 1] >= closes[0];
  return `<svg class="price-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"
      role="img" aria-label="Price history chart">
    <polyline points="${coords}" fill="none"
      stroke="${up ? "#93c47d" : "#e08a97"}" stroke-width="2"/></svg>
    <div class="chart-meta"><span>${esc(points[0].date)} · ${fmtPrice(closes[0])}</span>
    <span>${esc(points[points.length - 1].date)} · ${fmtPrice(closes[closes.length - 1])}</span></div>`;
}
function quoteCardHTML(q, holding) {
  const change = q.change == null ? "" :
    `<span class="${gainClass(q.change)}">${q.change > 0 ? "+" : ""}${Number(q.change).toFixed(2)} (${fmtPct(q.changePercent)})</span>`;
  return `<article class="card quote-card">
    <div class="goal-head"><strong>${esc(q.symbol)}</strong>
      ${q.name ? `<span class="note">${esc(q.name)}</span>` : ""}
      <span class="tag dim">Paper Trading</span></div>
    <div class="big">${fmtPrice(q.price)} ${change}</div>
    <p class="note small">Latest quote via ${esc(q.provider)}${q.asOf
      ? " · as of " + new Date(q.asOf).toLocaleString("en-US",
          { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
      : ""} · delayed data, not a live feed</p>
    ${holding ? `<p class="note">You hold ${Number(holding.shares)} shares · avg cost ${fmtPrice(holding.average_cost)} · position value ${fmtMoney(Number(holding.shares) * q.price)}</p>` : ""}
    <div class="trade-row">
      <div><label for="trade-shares">Shares (fractional ok)</label>
        <input id="trade-shares" type="number" min="0" step="any" value="1"></div>
      <div><label for="trade-dollars">Or dollar amount</label>
        <input id="trade-dollars" type="number" min="0" step="any"
          placeholder="${fmtMoney(q.price)}"></div>
      <button class="btn small" data-action="trade" data-side="buy">Buy</button>
      <button class="btn ghost small" data-action="trade" data-side="sell">Sell</button>
      <button class="chip" data-action="watch-add-symbol" data-symbol="${esc(q.symbol)}">+ Watchlist</button>
    </div>
    <p class="note small" id="trade-estimate"></p>
    <div id="chart-slot"><p class="note small">Loading price history…</p></div>
  </article>`;
}

async function loadPortfolioBundle() {
  const { data: portfolio, error } = await sb.from("portfolios")
    .select("*").eq("user_id", currentUser.id).maybeSingle();
  if (error) throw error;
  let holdings = [];
  if (portfolio) {
    const h = await sb.from("portfolio_holdings").select("*")
      .eq("portfolio_id", portfolio.id).order("symbol");
    if (h.error) throw h.error;
    holdings = h.data || [];
  }
  return { portfolio, holdings };
}
function staleQuoteSymbols(symbols, cached, maxAgeMs, cap) {
  // Only refresh symbols with no cached quote or a cache older
  // than maxAgeMs, holdings first (caller order), capped so a
  // page load can never burn the whole minute's credits.
  const now = Date.now();
  return symbols.filter((sym) => {
    const q = cached[sym];
    if (!q || !q.asOf) return true;
    const t = Date.parse(q.asOf);
    return !isFinite(t) || now - t > maxAgeMs;
  }).slice(0, cap);
}
async function loadCachedQuotes(symbols) {
  const out = {};
  if (!symbols.length) return out;
  const { data } = await sb.from("market_data_cache").select("*")
    .in("symbol", symbols);
  (data || []).forEach((row) => {
    if (row.price != null) {
      out[row.symbol] = {
        symbol: row.symbol, name: row.company_name,
        price: Number(row.price),
        change: row.change_amount != null ? Number(row.change_amount) : null,
        changePercent: row.change_percent != null ? Number(row.change_percent) : null,
        asOf: row.as_of, provider: row.provider || "cache", cached: true,
      };
    }
  });
  return out;
}
function portfolioSummary(portfolio, holdings, quotes) {
  const cash = portfolio ? Number(portfolio.cash_balance) : 2000;
  const start = portfolio
    ? Number(portfolio.starting_capital)
      + Number(portfolio.redeemed_cash_total || 0)
      + Number(portfolio.admin_cash_adjustment_total || 0)
    : 2000;
  let holdingsValue = 0, unpriced = 0;
  holdings.forEach((h) => {
    const q = quotes[h.symbol];
    if (q) holdingsValue += Number(h.shares) * q.price;
    else unpriced += 1;
  });
  const total = cash + holdingsValue;
  return {
    cash, start, holdingsValue, total, unpriced,
    returnPercent: start ? (total / start - 1) * 100 : 0,
  };
}

/* ---------------- Phase 3b: portfolio graph + Stocks to Watch ----
   Snapshots record at most once an hour (server-throttled) when
   The Market loads with quotes, and right after a trade. The
   daily watch scan is ONE Twelve Data batch request for a fixed
   large-cap universe, cached per group per day in
   market_watch_daily so all three founders share it and the
   free tier (~8 credits/minute) is spent once, not per person.
   Ranking uses only fields the quote response actually returns
   (percent_change, fifty_two_week low/high, volume vs
   average_volume — verified against the live API shape);
   missing fields simply contribute nothing. This is a movers
   list for research/paper trading, NOT financial advice. */
const WATCH_UNIVERSE = [
  "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META",
]; // 6 symbols, not 8: an 8-symbol scan spends the free tier's
   // whole 8 credits/minute and starves trade quotes that minute
   // (2026-12-18). JPM/COST dropped to keep a 2-credit reserve.

async function recordSnapshot(summary, force) {
  try {
    await sb.rpc("record_portfolio_snapshot", {
      p_total: Math.round(summary.total * 100) / 100,
      p_cash: Math.round(summary.cash * 100) / 100,
      p_holdings: Math.round(summary.holdingsValue * 100) / 100,
      p_force: !!force,
    });
  } catch (e) { /* graph is best-effort; never block the page */ }
}
async function loadSnapshots(limit) {
  try {
    const { data, error } = await sb.from("portfolio_snapshots")
      .select("*").eq("user_id", currentUser.id)
      .order("captured_at", { ascending: false }).limit(limit || 120);
    if (error) return [];
    return (data || []).reverse();
  } catch (e) { return []; }
}
function portfolioPoints(portfolio, snapshots) {
  const start = portfolio ? Number(portfolio.starting_capital) : 2000;
  const points = [{
    at: portfolio && portfolio.created_at
      ? portfolio.created_at : new Date().toISOString(),
    total: start, seed: true,
  }];
  (snapshots || []).forEach((row) => {
    points.push({ at: row.captured_at, total: Number(row.total_value) });
  });
  return points;
}
function fmtDay(iso) {
  return new Date(iso).toLocaleDateString("en-US",
    { month: "short", day: "numeric" });
}
function portfolioChartSVG(points, summary) {
  if (!points || points.length < 2) {
    return `<p class="note">Your graph builds as snapshots record — check
      back after trades and market days. First snapshot lands when The
      Market loads with quotes.</p>`;
  }
  const w = 640, h = 200, padX = 10, padTop = 14, padBot = 14;
  const totals = points.map((pt) => pt.total);
  let min = Math.min(...totals), max = Math.max(...totals);
  if (max - min < 1) { max += 0.5; min -= 0.5; }
  const span = max - min;
  const step = (w - padX * 2) / Math.max(points.length - 1, 1);
  const xy = points.map((pt, i) => [
    padX + i * step,
    padTop + (1 - (pt.total - min) / span) * (h - padTop - padBot),
  ]);
  const line = xy.map(([x, y]) => x.toFixed(1) + "," + y.toFixed(1)).join(" ");
  const area = `${padX},${h - padBot} ${line} ${w - padX},${h - padBot}`;
  const up = totals[totals.length - 1] >= totals[0];
  const stroke = up ? "#93c47d" : "#e08a97";
  const first = points[0], last = points[points.length - 1];
  const changePct = first.total
    ? (last.total / first.total - 1) * 100 : 0;
  return `<svg class="portfolio-chart" viewBox="0 0 ${w} ${h}"
      preserveAspectRatio="none" role="img"
      aria-label="Portfolio value over time">
    <polygon points="${area}" fill="rgba(107,38,56,.45)"/>
    <polyline points="${line}" fill="none" stroke="${stroke}"
      stroke-width="2.5" stroke-linejoin="round"/>
    <circle cx="${xy[xy.length - 1][0].toFixed(1)}"
      cy="${xy[xy.length - 1][1].toFixed(1)}" r="4" fill="#B89A70"/>
  </svg>
  <div class="chart-meta">
    <span>${fmtDay(first.at)} · ${fmtMoney(first.total)} start</span>
    <span class="${gainClass(changePct)}">${fmtPct(changePct)}</span>
    <span>${fmtDay(last.at)} · ${fmtMoney(last.total)}</span>
  </div>
  <p class="note small">Snapshots record when The Market loads with
    quotes (max one an hour) and after trades. Current value
    ${fmtMoney(summary.total)} · ${fmtPct(summary.returnPercent)} vs
    ${fmtMoney(summary.start)} start.</p>`;
}
function sparklineSVG(points) {
  if (!points || points.length < 2) return "";
  const w = 260, h = 48, pad = 3;
  const totals = points.map((pt) => pt.total);
  let min = Math.min(...totals), max = Math.max(...totals);
  if (max - min < 1) { max += 0.5; min -= 0.5; }
  const step = (w - pad * 2) / Math.max(points.length - 1, 1);
  const coords = points.map((pt, i) =>
    (pad + i * step).toFixed(1) + "," +
    (pad + (1 - (pt.total - min) / (max - min)) * (h - pad * 2)).toFixed(1)
  ).join(" ");
  const up = totals[totals.length - 1] >= totals[0];
  return `<svg class="sparkline" viewBox="0 0 ${w} ${h}"
    preserveAspectRatio="none" role="img"
    aria-label="Portfolio value trend">
    <polyline points="${coords}" fill="none"
      stroke="${up ? "#93c47d" : "#e08a97"}" stroke-width="2"
      stroke-linejoin="round"/></svg>`;
}

function scoreWatchQuote(q) {
  // Transparent, data-only score. Every input is a real field
  // from the Twelve Data quote response; absent fields add 0.
  let score = 0;
  const reasons = [];
  if (q.changePercent != null && isFinite(q.changePercent)) {
    const clamped = Math.max(-10, Math.min(10, q.changePercent));
    score += clamped;
    reasons.push(`${fmtPct(q.changePercent)} today`);
  }
  const wk = q.fiftyTwoWeek;
  if (wk && wk.low && wk.high && wk.high > wk.low) {
    const pos = Math.max(0, Math.min(1, (q.price - wk.low) / (wk.high - wk.low)));
    score += pos * 2;
    if (pos >= 0.9) reasons.push("near 52-week high");
    else if (pos <= 0.1) reasons.push("near 52-week low");
    else reasons.push(`${Math.round(pos * 100)}% up its 52-week range`);
  }
  if (q.volume && q.averageVolume) {
    const ratio = q.volume / q.averageVolume;
    score += Math.min(ratio, 3) * 0.5;
    if (ratio >= 1.5) reasons.push(`${ratio.toFixed(1)}x average volume`);
  }
  return { score: Math.round(score * 100) / 100, reason: reasons.join(" · ") };
}
async function loadStocksToWatch() {
  // Returns {rows, scanDate, stale, error} — rows are the top 5.
  const today = todayET();
  try {
    const { data: cached, error } = await sb.from("market_watch_daily")
      .select("*").eq("group_id", groupId())
      .order("scan_date", { ascending: false })
      .order("score", { ascending: false }).limit(24);
    if (error) throw error;
    const rows = cached || [];
    const todays = rows.filter((r) => r.scan_date === today);
    if (todays.length) {
      return { rows: todays.slice(0, 5), scanDate: today, stale: false };
    }
    if (!marketConnected) {
      const lastDate = rows.length ? rows[0].scan_date : null;
      return {
        rows: lastDate ? rows.filter((r) => r.scan_date === lastDate).slice(0, 5) : [],
        scanDate: lastDate, stale: true,
        error: "Market data is not connected yet.",
      };
    }
    // One batch request for the whole universe — the only scan
    // spend of the day; the result is cached for the group.
    // Defer rather than spend credits a trade quote may need;
    // the next Market load (refresh now freshness-gated) retries.
    if (!tdCanSpendBackground(WATCH_UNIVERSE.length)) {
      const lastDate = rows.length ? rows[0].scan_date : null;
      return {
        rows: lastDate ? rows.filter((r) => r.scan_date === lastDate).slice(0, 5) : [],
        scanDate: lastDate, stale: true,
        error: "Today's scan is deferred a minute to keep quote credits free for trading — reload shortly.",
      };
    }
    const data = await tdFetch("quote?symbol=" +
      WATCH_UNIVERSE.map(encodeURIComponent).join(","), WATCH_UNIVERSE.length);
    const scored = [];
    WATCH_UNIVERSE.forEach((symbol) => {
      const raw = WATCH_UNIVERSE.length === 1 ? data : data[symbol];
      if (!raw || raw.status === "error") return;
      const q = normalizeQuote(symbol, raw);
      if (!q) return;
      const { score, reason } = scoreWatchQuote(q);
      scored.push({ ...q, score, reason });
    });
    if (!scored.length) throw new Error("Scan returned no usable quotes");
    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, 5);
    try {
      await sb.rpc("upsert_market_watch", {
        p_rows: top.map((q) => ({
          symbol: q.symbol, company_name: q.name, price: q.price,
          change_percent: q.changePercent, score: q.score,
          reason: q.reason, provider: q.provider, as_of: q.asOf,
        })),
      });
    } catch (e) { /* scan still shows; caching is best-effort */ }
    top.forEach(cacheQuote);
    return {
      rows: top.map((q) => ({
        symbol: q.symbol, company_name: q.name, price: q.price,
        change_percent: q.changePercent, score: q.score,
        reason: q.reason, as_of: q.asOf,
      })),
      scanDate: today, stale: false,
    };
  } catch (e) {
    // Honest fallback: last cached scan if one exists.
    try {
      const { data } = await sb.from("market_watch_daily").select("*")
        .eq("group_id", groupId())
        .order("scan_date", { ascending: false })
        .order("score", { ascending: false }).limit(5);
      if (data && data.length) {
        const lastDate = data[0].scan_date;
        return {
          rows: data.filter((r) => r.scan_date === lastDate),
          scanDate: lastDate, stale: true, error: e.message,
        };
      }
    } catch (e2) { /* fall through */ }
    return { rows: [], scanDate: null, stale: true, error: e.message };
  }
}
function stocksToWatchHTML(watch) {
  const head = `<h3 class="section-title">Stocks to Watch</h3>
    <p class="note" style="margin:-6px 0 14px">Today's movers from a
      fixed large-cap universe, ranked by a transparent score from real
      quote data (day move, 52-week range position, volume). For
      research and paper trading only — <strong>not financial advice</strong>,
      no returns promised. Paper trading only, no real money, ever.</p>`;
  if (!watch.rows.length) {
    return head + `<div class="empty"><h3>Scan unavailable</h3>
      <p>${esc(watch.error || "Today's scan could not be pulled.")}
      No picks are shown rather than invented ones — check back later.</p></div>`;
  }
  const rows = watch.rows.map((r, i) => `
    <div class="board-row${i === 0 ? " first" : ""}">
      <span class="rank">${i + 1}</span>
      <span class="who"><strong>${esc(r.symbol)}</strong>
        ${r.company_name ? `<small>${esc(r.company_name)}</small>` : ""}
        <small>${esc(r.reason || "")}</small></span>
      <span class="pts">${fmtPrice(r.price)}
        ${r.change_percent != null
          ? `<small class="${gainClass(r.change_percent)}">${fmtPct(r.change_percent)}</small>` : ""}</span>
      <button class="chip" data-action="quote-symbol" data-symbol="${esc(r.symbol)}">Quote</button>
      <button class="chip" data-action="watch-add-symbol" data-symbol="${esc(r.symbol)}">+ Watchlist</button>
    </div>`).join("");
  return head + `<article class="card"><div class="board">${rows}</div>
    <p class="note small">${watch.stale
      ? `Last completed scan · ${esc(watch.scanDate || "")} · today's scan unavailable${watch.error ? " (" + esc(watch.error) + ")" : ""}`
      : `Scanned today · shared with the brotherhood · delayed Twelve Data quotes`}
    </p></article>`;
}

async function renderMarket(main) {
  // Exchange state first: banks the one-time 20-point welcome
  // grant on first visit (idempotent, ledger-recorded).
  let exchange = null, exchangeError = null;
  try {
    const { data, error } = await sb.rpc("exchange_state");
    if (error) throw error;
    exchange = data;
    if (exchange.welcome_points_awarded > 0) {
      setTimeout(() => toast(
        `Welcome to The Exchange · +${exchange.welcome_points_awarded} Compound Points`), 350);
    }
  } catch (e) { exchangeError = e; }

  const [roster, bundle, txnRes, watchRes, researchRes,
         ledgerRes, cashLedgerRes, positionsRes] = await Promise.all([
    loadRoster(),
    loadPortfolioBundle(),
    sb.from("market_transactions").select("*")
      .eq("user_id", currentUser.id)
      .order("created_at", { ascending: false }).limit(50),
    sb.from("watchlists").select("*, watchlist_items(*)")
      .eq("user_id", currentUser.id).order("created_at"),
    sb.from("investment_research").select("*")
      .eq("group_id", groupId())
      .order("created_at", { ascending: false }).limit(30),
    sb.from("point_ledger").select("*")
      .eq("user_id", currentUser.id)
      .order("created_at", { ascending: false }).limit(100),
    sb.from("virtual_cash_ledger").select("*")
      .eq("user_id", currentUser.id)
      .order("created_at", { ascending: false }).limit(50),
    sb.from("stock_positions").select("*")
      .eq("user_id", currentUser.id)
      .order("opened_at", { ascending: false }).limit(50),
  ]);
  if (txnRes.error) throw txnRes.error;
  if (watchRes.error) throw watchRes.error;
  if (researchRes.error) throw researchRes.error;
  if (ledgerRes.error) throw ledgerRes.error;
  if (cashLedgerRes.error) throw cashLedgerRes.error;
  if (positionsRes.error) throw positionsRes.error;
  const { portfolio, holdings } = bundle;
  const transactions = txnRes.data || [];
  const research = researchRes.data || [];
  const myLedger = ledgerRes.data || [];
  const cashLedger = cashLedgerRes.data || [];
  const positions = positionsRes.data || [];
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };

  let watchlists = watchRes.data || [];
  if (!watchlists.length) {
    const { data: created, error } = await sb.from("watchlists")
      .insert({ user_id: currentUser.id, name: "Watchlist" })
      .select("*, watchlist_items(*)").single();
    if (!error && created) watchlists = [created];
  }
  const watchItems = watchlists.flatMap((w) =>
    (w.watchlist_items || []).map((i) => ({ ...i, watchlist_id: w.id })));

  // Quotes: cached first, refreshed live within the credit budget
  // (v10 quote-starvation fix preserved).
  const symbols = [...new Set([
    ...holdings.map((h) => h.symbol),
    ...watchItems.map((i) => i.symbol),
  ])];
  let quotes = await loadCachedQuotes(symbols);
  if (marketConnected && symbols.length) {
    const stale = staleQuoteSymbols(symbols, quotes, 5 * 60000, 4);
    if (stale.length && tdCanSpendBackground(stale.length)) {
      quotes = { ...quotes, ...(await fetchQuotes(stale)) };
    }
  }
  const summary = portfolioSummary(portfolio, holdings, quotes);
  const unrealized = holdings.reduce((sum, h) => {
    const q = quotes[h.symbol];
    return q ? sum + Number(h.shares) * (q.price - Number(h.average_cost))
             : sum;
  }, 0);
  const realized = exchange ? Number(exchange.realized_pnl)
    : Number((portfolio && portfolio.realized_pnl) || 0);
  const pointsBalance = exchange ? exchange.points_balance : 0;

  // Holding/profit milestones check on load (server-side, once each).
  if (exchange && holdings.length) {
    try {
      const { data: ms } = await sb.rpc("check_exchange_milestones", {
        p_quotes: holdings.map((h) => {
          const q = quotes[h.symbol];
          return q ? { symbol: h.symbol, price: q.price, as_of: q.asOf }
                   : { symbol: h.symbol, price: null, as_of: null };
        }),
      });
      if (ms && ms.points_awarded > 0) {
        exchange.points_balance = ms.points_balance;
        setTimeout(() => toast(
          `Exchange milestone · +${ms.points_awarded} Compound Points`), 350);
      }
    } catch (e) { /* next load retries */ }
  }

  const haveFreshQuotes = Object.values(quotes).some((q) => !q.cached);
  if (haveFreshQuotes || !holdings.length) {
    recordSnapshot(summary, false);
  }
  const [snapshots, stocksWatch] = await Promise.all([
    loadSnapshots(120),
    loadStocksToWatch(),
  ]);
  const graphPoints = portfolioPoints(portfolio, snapshots);

  let leaderboards = null;
  try {
    const { data, error } = await sb.rpc("exchange_leaderboards",
      { p_group: groupId() });
    if (!error) leaderboards = data;
  } catch (e) { leaderboards = null; }

  let admin = null;
  if (isFoundingAdmin()) {
    try {
      const { data, error } = await sb.rpc("exchange_admin_overview");
      if (!error) admin = data;
    } catch (e) { admin = null; }
  }

  const monday = (() => {
    const d = new Date(new Date().toLocaleString("en-US",
      { timeZone: "America/New_York" }));
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.toLocaleDateString("en-CA");
  })();
  const { data: myReview } = await sb.from("stock_reviews")
    .select("id").eq("user_id", currentUser.id)
    .eq("week_start", monday).maybeSingle();

  const positionById = {};
  positions.forEach((pos) => { positionById[pos.id] = pos; });
  const holdingRows = holdings.map((h) => {
    const q = quotes[h.symbol];
    const value = q ? Number(h.shares) * q.price : null;
    const pl = q ? value - Number(h.shares) * Number(h.average_cost) : null;
    const plPct = q && Number(h.average_cost) > 0
      ? (q.price / Number(h.average_cost) - 1) * 100 : null;
    const pos = positionById[h.position_id];
    const daysHeld = pos
      ? Math.max(0, Math.floor((Date.now() - new Date(pos.opened_at)) / 86400000))
      : null;
    return `<div class="board-row holding-row">
      <span class="who"><strong>${esc(h.symbol)}</strong>
        <small>${Number(h.shares)} shares · avg ${fmtPrice(h.average_cost)}${q
          ? ` · last ${fmtPrice(q.price)}${q.cached ? " (cached)" : ""}`
          : " · no quote yet"}${daysHeld != null
          ? ` · held ${daysHeld} day${daysHeld === 1 ? "" : "s"}` : ""}</small></span>
      <span class="pts">${value == null ? "—" : fmtMoney(value)}
        ${pl == null ? "" : `<small class="${gainClass(pl)}">${pl >= 0 ? "+" : ""}${fmtMoney(pl)} (${fmtPct(plPct)})</small>`}</span>
      <button class="chip" data-action="quote-symbol" data-symbol="${esc(h.symbol)}">Trade</button>
    </div>`;
  }).join("");

  const watchRows = watchItems.map((i) => {
    const q = quotes[i.symbol];
    return `<div class="board-row">
      <span class="who"><strong>${esc(i.symbol)}</strong>
        ${q && q.name ? `<small>${esc(q.name)}</small>` : ""}</span>
      <span class="pts">${q ? fmtPrice(q.price) : "—"}
        ${q && q.changePercent != null
          ? `<small class="${gainClass(q.changePercent)}">${fmtPct(q.changePercent)}</small>` : ""}</span>
      <button class="chip" data-action="quote-symbol" data-symbol="${esc(i.symbol)}">Trade</button>
      <button class="chip" data-action="watch-remove" data-id="${i.id}">Remove</button>
    </div>`;
  }).join("");

  const boardBtn = (key, label) =>
    `<button class="chip${exchangeBoard === key ? " on" : ""}"
      data-action="exchange-board" data-board="${key}">${label}</button>`;
  const boardRows = (() => {
    if (!leaderboards) return "";
    const rows = [...leaderboards];
    if (exchangeBoard === "returns") {
      rows.sort((a, b) => Number(b.return_percent) - Number(a.return_percent));
    } else if (exchangeBoard === "earners") {
      rows.sort((a, b) =>
        Number(b.points_lifetime_earned) - Number(a.points_lifetime_earned));
    } else {
      rows.sort((a, b) => Number(b.total_value) - Number(a.total_value));
    }
    return rows.map((r, i) => `
    <div class="board-row${i === 0 ? " first" : ""}${r.user_id === currentUser.id ? " me" : ""}">
      <span class="rank">${i + 1}</span>
      <span class="who">${esc(r.display_name)}${r.trading_suspended
        ? ` <span class="tag dim">Suspended</span>` : ""}
        <small>${exchangeBoard === "earners"
          ? `${r.points_lifetime_earned} lifetime pts · ${r.points_balance} available · ${r.points_redeemed} redeemed`
          : `${fmtMoney(r.total_value)} total · ${fmtMoney(r.cash_balance)} cash${Number(r.unpriced_count)
            ? ` · ${r.unpriced_count} holding(s) unpriced` : ""}`}</small></span>
      <span class="pts ${exchangeBoard === "earners" ? "" : gainClass(r.return_percent)}">${
        exchangeBoard === "earners"
          ? r.points_lifetime_earned + " pts"
          : exchangeBoard === "returns"
            ? fmtPct(r.return_percent)
            : fmtMoney(r.total_value)}</span>
    </div>`).join("");
  })();

  const researchCards = research.map((r) => `
    <article class="card">
      <div class="goal-head"><strong>${esc(r.symbol)} — ${esc(r.title)}</strong>
        <span class="tag ${r.shared ? "gold" : "dim"}">${r.shared ? "Shared" : "Private"}</span></div>
      <p class="entry-body">${esc(r.thesis)}</p>
      <p class="note small">${esc(nameOf(r.author_id))} · ${fmtWhen(r.created_at)}</p>
      ${r.author_id === currentUser.id ? `<div class="goal-actions">
        <button class="chip" data-action="toggle-research-shared" data-id="${r.id}" data-shared="${r.shared}">
          ${r.shared ? "Make Private" : "Share with Group"}</button>
        <button class="chip" data-action="delete-research" data-id="${r.id}">Delete</button>
      </div>` : ""}
    </article>`).join("");

  const rewardRows = myLedger.map((r) => `
    <div class="board-row">
      <span class="who"><strong>${esc(EXCHANGE_ACTIVITY_LABELS[r.activity_type]
        || ACTIVITY_LABELS[r.activity_type] || r.activity_type)}</strong>
        <small>${r.symbol ? esc(r.symbol) + " · " : ""}${fmtWhen(r.created_at)}${r.note
          ? " · " + esc(r.note) : ""}${r.related_transaction_id
          ? " · txn " + esc(String(r.related_transaction_id).slice(0, 8)) : ""}</small></span>
      <span class="pts ${r.points >= 0 ? "gain" : "loss"}">${r.points > 0 ? "+" : ""}${r.points}</span>
    </div>`).join("");

  // Unified activity ledger: trades + rewards + redemptions.
  const activity = [
    ...transactions.map((t) => ({
      at: t.created_at,
      title: `${t.side.toUpperCase()} ${t.symbol}`,
      detail: `${Number(t.shares)} @ ${fmtPrice(t.price)} · ${fmtMoney(t.total)}`
        + (t.realized_pnl != null
          ? ` · realized ${Number(t.realized_pnl) >= 0 ? "+" : ""}${fmtMoney(t.realized_pnl)}` : "")
        + (t.points_awarded ? ` · +${t.points_awarded} pts` : ""),
      amount: (t.side === "buy" ? "-" : "+") + fmtMoney(t.total),
    })),
    ...myLedger.filter((r) => r.activity_type.startsWith("exchange_")
        || r.activity_type === "admin_adjustment").map((r) => ({
      at: r.created_at,
      title: EXCHANGE_ACTIVITY_LABELS[r.activity_type] || r.activity_type,
      detail: `${r.symbol ? r.symbol + " · " : ""}${r.note || ""}`,
      amount: `${r.points > 0 ? "+" : ""}${r.points} pts`,
    })),
    ...cashLedger.map((c) => ({
      at: c.created_at,
      title: c.entry_type === "points_redemption"
        ? "Points redeemed for virtual cash" : "Admin cash adjustment",
      detail: `${c.note || ""} · balance ${fmtMoney(c.cash_balance_after)}`,
      amount: `${Number(c.cash_delta) >= 0 ? "+" : "-"}${fmtMoney(Math.abs(Number(c.cash_delta)))}`,
    })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 60);
  const activityRows = activity.map((a) => `
    <div class="board-row">
      <span class="who"><strong>${esc(a.title)}</strong>
        <small>${esc(a.detail)} · ${fmtWhen(a.at)}</small></span>
      <span class="pts">${esc(a.amount)}</span>
    </div>`).join("");

  const adminHTML = !isFoundingAdmin() ? "" : `
    <div class="rule"></div>
    <h3 class="section-title">Exchange Admin</h3>
    ${!admin ? `<div class="empty"><h3>Admin data unavailable</h3>
      <p>Run supabase/exchange.sql, then reload.</p></div>` : `
    <article class="card">
      <p class="note">Trades ${admin.totals.trade_count} · volume ${fmtMoney(admin.totals.trade_volume)}
        · points redeemed ${admin.totals.points_redeemed}
        · open positions ${admin.totals.open_positions}.
        Corrections are audited adjustment entries — history is never silently edited.</p>
      <div class="board" style="margin-top:14px">
      ${admin.members.map((m) => `
        <div class="board-row">
          <span class="who"><strong>${esc(m.display_name)}</strong>
            <small>${fmtMoney(m.total_value)} total · ${fmtMoney(m.cash_balance)} cash
              · ${m.points_balance} pts available · ${m.points_lifetime_earned} lifetime
              · realized ${fmtMoney(m.realized_pnl)}${m.trading_suspended
                ? " · TRADING SUSPENDED" : ""}</small></span>
          <button class="chip" data-action="admin-suspend" data-id="${m.user_id}"
            data-suspended="${m.trading_suspended}">
            ${m.trading_suspended ? "Reinstate" : "Suspend Trading"}</button>
        </div>`).join("")}
      </div>
      <form id="admin-adjust-form" class="form-card" style="margin-top:18px">
        <h3>Audited Correction</h3>
        <div class="form-grid">
          <div><label for="admin-adjust-user">Member</label>
            <select id="admin-adjust-user">
              ${admin.members.map((m) =>
                `<option value="${m.user_id}">${esc(m.display_name)}</option>`).join("")}
            </select></div>
          <div><label for="admin-adjust-points">Points adjustment</label>
            <input id="admin-adjust-points" type="number" step="1" value="0"></div>
          <div><label for="admin-adjust-cash">Virtual cash adjustment ($)</label>
            <input id="admin-adjust-cash" type="number" step="any" value="0"></div>
        </div>
        <label for="admin-adjust-reason">Reason (required, recorded in audit log)</label>
        <input id="admin-adjust-reason" type="text" maxlength="300" required>
        <button class="btn small" type="submit">Apply Audited Correction</button>
        <p class="form-msg" id="admin-adjust-msg" role="status"></p>
      </form>
    </article>
    <div class="grid two">
      <article class="card"><h3>All Transactions</h3>
        <div class="board" style="margin-top:14px">
        ${admin.transactions.slice(0, 30).map((t) => `
          <div class="board-row"><span class="who"><strong>${esc(t.side.toUpperCase())} ${esc(t.symbol)}</strong>
            <small>${esc(t.display_name)} · ${Number(t.shares)} @ ${fmtPrice(t.price)} · ${fmtWhen(t.created_at)}</small></span>
            <span class="pts">${fmtMoney(t.total)}</span></div>`).join("")
          || `<p class="note">No trades yet.</p>`}
        </div></article>
      <article class="card"><h3>Reward History</h3>
        <div class="board" style="margin-top:14px">
        ${admin.rewards.slice(0, 30).map((r) => `
          <div class="board-row"><span class="who"><strong>${esc(EXCHANGE_ACTIVITY_LABELS[r.activity_type] || r.activity_type)}</strong>
            <small>${esc(r.display_name)}${r.symbol ? " · " + esc(r.symbol) : ""} · ${fmtWhen(r.created_at)}</small></span>
            <span class="pts">${r.points > 0 ? "+" : ""}${r.points}</span></div>`).join("")
          || `<p class="note">No Exchange rewards yet.</p>`}
        </div></article>
    </div>
    <article class="card" style="margin-top:16px"><h3>Audit Log</h3>
      <div class="board" style="margin-top:14px">
      ${admin.audit_log.slice(0, 30).map((a) => `
        <div class="board-row"><span class="who"><strong>${esc(a.action)}</strong>
          <small>${esc(nameOf(a.admin_id))} → ${esc(nameOf(a.target_user_id))}
            · ${esc(JSON.stringify(a.details))} · ${fmtWhen(a.created_at)}</small></span></div>`).join("")
        || `<p class="note">No admin actions recorded.</p>`}
      </div></article>`}`;

  main.innerHTML = `
    ${pageHead("The Compound · Stock Market Exchange", "The Exchange",
      "Simulated trading on real quotes. Compound Points reward verified trading activity and redeem 1:1 into virtual cash. Points have no real-world cash value; virtual cash cannot be withdrawn. No real money, ever.")}
    ${exchangeError ? `<div class="empty market-offline">
      <h3>Exchange rewards not connected yet</h3>
      <p>Run <code>supabase/exchange.sql</code> to enable points, redemption,
      and leaderboards. Trading below still works on the existing Market.</p></div>` : ""}
    ${exchange && exchange.trading_suspended ? `<div class="empty market-offline">
      <h3>Trading suspended</h3>
      <p>${esc(exchange.suspension_reason || "Contact the founding admin.")}</p></div>` : ""}
    ${marketConnected ? "" : `<div class="empty market-offline">
      <h3>Market data not connected yet</h3>
      <p>Quotes need a free Twelve Data API key in <code>assets/js/config.js</code>
      (<code>TWELVE_DATA_API_KEY</code>). Until then, prices are not shown and
      trading is disabled — nothing here is fabricated.</p></div>`}
    <div class="grid">
      <article class="card"><h3>Portfolio Value</h3>
        <div class="big">${fmtMoney(summary.total)}</div>
        <p class="note"><span class="${gainClass(summary.returnPercent)}">${fmtPct(summary.returnPercent)}</span>
          vs ${fmtMoney(summary.start)} effective capital${summary.unpriced
            ? ` · ${summary.unpriced} holding(s) without a quote yet` : ""}</p></article>
      <article class="card"><h3>Virtual Cash</h3>
        <div class="big">${fmtMoney(summary.cash)}</div>
        <p class="note">Available buying power. Simulated only.</p></article>
      <article class="card"><h3>Compound Points</h3>
        <div class="big">${pointsBalance}</div>
        <p class="note">${exchange
          ? `${exchange.points_lifetime_earned} lifetime earned · ${exchange.points_redeemed} redeemed`
          : "Rewards center below."}</p></article>
      <article class="card"><h3>Realized P/L</h3>
        <div class="big ${gainClass(realized)}">${realized >= 0 ? "+" : ""}${fmtMoney(realized)}</div>
        <p class="note">Banked from closed sales.</p></article>
      <article class="card"><h3>Unrealized P/L</h3>
        <div class="big ${gainClass(unrealized)}">${unrealized >= 0 ? "+" : ""}${fmtMoney(unrealized)}</div>
        <p class="note">${holdings.length} open position${holdings.length === 1 ? "" : "s"} at latest known quotes.</p></article>
      <article class="card"><h3>Holdings Value</h3>
        <div class="big">${fmtMoney(summary.holdingsValue)}</div>
        <p class="note">Delayed quotes, labeled with as-of time.</p></article>
    </div>
    <div class="rule"></div>
    <h3 class="section-title">Your Investments</h3>
    <article class="card">${portfolioChartSVG(graphPoints, summary)}</article>
    <div class="rule"></div>
    <h3 class="section-title">Quote & Trade</h3>
    <form id="quote-form" class="card form-card">
      <label for="quote-symbol">Ticker or company name</label>
      <div class="trade-row">
        <input id="quote-symbol" type="text" maxlength="40" required
          placeholder="e.g. AAPL or Apple" autocomplete="off"
          ${marketConnected ? "" : "disabled"}>
        <button class="btn small" type="submit" ${marketConnected ? "" : "disabled"}>Search</button>
      </div>
      <p class="form-msg" id="quote-msg" role="status"></p>
      <div id="symbol-results"></div>
    </form>
    <div id="quote-slot" style="margin-top:16px"></div>
    <div class="grid two">
      <article class="card"><h3>Your Holdings</h3>
        <div class="board" style="margin-top:14px">
          ${holdingRows || `<p class="note">No positions yet. Search above and make the first move — opening a position earns +2 points.</p>`}
        </div></article>
      <article class="card"><h3>Exchange Leaderboard</h3>
        <div class="period-row" style="margin-top:12px">
          ${boardBtn("portfolio", "Top Portfolio")}
          ${boardBtn("returns", "Best Returns")}
          ${boardBtn("earners", "Top Earners")}
        </div>
        <div class="board">
          ${boardRows || `<p class="note">Leaderboard loads once supabase/exchange.sql has run.</p>`}
        </div>
        <p class="note small">Verified portfolio and reward data only. Holdings detail stays private.</p></article>
    </div>
    <div class="rule"></div>
    <h3 class="section-title">Compound Rewards Center</h3>
    <div class="grid">
      <article class="card"><h3>Available Points</h3>
        <div class="big">${pointsBalance}</div>
        <p class="note">Redeem 1:1 into virtual cash. Irreversible.</p></article>
      <article class="card"><h3>Lifetime Earned</h3>
        <div class="big">${exchange ? exchange.points_lifetime_earned : "—"}</div>
        <p class="note">All verified awards, ledger-backed.</p></article>
      <article class="card"><h3>Redeemed</h3>
        <div class="big">${exchange ? exchange.points_redeemed : "—"}</div>
        <p class="note">Converted to virtual cash so far.</p></article>
    </div>
    <form id="redeem-form" class="card form-card" style="margin-top:16px">
      <label for="redeem-points">Points to redeem (1 point = $1 virtual cash)</label>
      <div class="trade-row">
        <input id="redeem-points" type="number" min="1" step="1"
          max="${pointsBalance}" placeholder="e.g. 50" required>
        <button class="btn small" type="submit" ${pointsBalance > 0 ? "" : "disabled"}>
          Redeem Points</button>
      </div>
      <p class="note small">20 pts = $20 · 50 = $50 · 100 = $100 · 250 = $250 · 500 = $500.
        Redeemed points cannot be refunded.</p>
      <p class="form-msg" id="redeem-msg" role="status"></p>
    </form>
    <article class="card" style="margin-top:16px"><h3>Rewards History</h3>
      <div class="board" style="margin-top:14px">
        ${rewardRows || `<p class="note">No rewards yet. Your 20-point welcome lands on first Exchange visit.</p>`}
      </div></article>
    <article class="card" style="margin-top:16px"><h3>How Points Are Earned</h3>
      <div class="board" style="margin-top:14px">
        ${[["Open a new position", "+2"], ["Sell at a profit", "+5 (partial sales proportional, cap 5 per position)"],
           ["Sell at a loss", "0 — never deducted"], ["Hold 7 days", "+2"],
           ["Hold 30 days", "+5"], ["Position reaches 5% profit", "+3"],
           ["Position reaches 10% profit", "+5"],
           ["Close an entire position profitably", "+3 bonus"]]
          .map(([what, pts]) => `<div class="board-row">
            <span class="who">${esc(what)}</span><span class="pts">${esc(pts)}</span></div>`).join("")}
      </div>
      <p class="note small">Every reward is calculated server-side and recorded once — duplicates are impossible.</p>
    </article>
    <div class="rule"></div>
    ${stocksToWatchHTML(stocksWatch)}
    <div class="rule"></div>
    <h3 class="section-title">Watchlist</h3>
    <article class="card">
      <div class="board">${watchRows || `<p class="note">Nothing on watch yet.</p>`}</div>
      <form id="watch-form" class="trade-row" style="margin-top:16px">
        <input id="watch-symbol" type="text" maxlength="10" required
          placeholder="Add symbol" autocapitalize="characters" autocomplete="off">
        <button class="btn small" type="submit">Add</button>
      </form>
      <p class="form-msg" id="watch-msg" role="status"></p>
    </article>
    <div class="rule"></div>
    <h3 class="section-title">Research Desk</h3>
    <form id="research-form" class="card form-card">
      <div class="form-grid">
        <div><label for="research-symbol">Symbol</label>
          <input id="research-symbol" type="text" maxlength="10" required
            placeholder="e.g. AAPL" autocapitalize="characters" autocomplete="off"></div>
        <div><label for="research-title">Title</label>
          <input id="research-title" type="text" maxlength="160" required></div>
      </div>
      <label for="research-thesis">Thesis</label>
      <textarea id="research-thesis" rows="3" maxlength="4000" required
        placeholder="Why this position, what would change your mind…"></textarea>
      <label class="check-row"><input type="checkbox" id="research-shared" checked>
        Share with the group</label>
      <button class="btn" type="submit">Post Thesis · +10</button>
      <p class="form-msg" id="research-msg" role="status"></p>
    </form>
    <div class="stack" style="margin-top:16px">
      ${researchCards || `<div class="empty"><h3>No theses yet</h3>
        <p>First research post earns 10 points and sets the standard.</p></div>`}
    </div>
    <div class="rule"></div>
    <h3 class="section-title">Weekly Review</h3>
    <article class="card">
      ${myReview
        ? `<p class="done-note">Banked for this week · +10 points</p>
           <p class="note" style="margin-top:8px">Next review opens Monday.</p>`
        : `<p class="note">Look at your positions, write what you see, bank 10 points. Once per week.</p>
           <form id="review-form">
             <label for="review-note">This week's read (optional)</label>
             <textarea id="review-note" rows="2" maxlength="2000"></textarea>
             <button class="btn small" type="submit">Submit Weekly Review · +10</button>
             <p class="form-msg" id="review-msg" role="status"></p>
           </form>`}
    </article>
    <div class="rule"></div>
    <h3 class="section-title">Activity History</h3>
    <article class="card"><div class="board">
      ${activityRows || `<p class="note">No activity yet. Trades, rewards, redemptions, and milestones will ledger here.</p>`}
    </div></article>
    ${adminHTML}`;

  const showQuote = async (symbol) => {
    const slot = $("#quote-slot");
    slot.innerHTML = `<div class="empty"><h3>Pulling ${esc(symbol)}…</h3>
      <p>Real quote, real source.</p></div>`;
    try {
      let q;
      try {
        q = await fetchQuote(symbol);
      } catch (e1) {
        if (!/429|rate|limit|credit/i.test(e1.message || "")) throw e1;
        slot.innerHTML = `<div class="empty"><h3>Quote credits busy</h3>
          <p>Retrying ${esc(symbol)} automatically in about a minute.
          Don't refresh — refreshing spends more credits.</p></div>`;
        await new Promise((r) => setTimeout(r, 65000));
        q = await fetchQuote(symbol);
      }
      marketQuote = q;
      const holding = holdings.find((h) => h.symbol === symbol) || null;
      slot.innerHTML = quoteCardHTML(q, holding);
      const sharesInput = $("#trade-shares");
      const dollarsInput = $("#trade-dollars");
      const estimate = $("#trade-estimate");
      const updateEstimate = () => {
        const n = Number(sharesInput.value);
        if (!(n > 0)) { estimate.textContent = ""; return; }
        const sellPl = holding
          ? n * (q.price - Number(holding.average_cost)) : null;
        estimate.textContent =
          `Estimated total ${fmtMoney(n * q.price)} at ${fmtPrice(q.price)}`
          + ` · cash available ${fmtMoney(summary.cash)}`
          + (holding
            ? ` · you hold ${Number(holding.shares)} shares`
              + ` · selling ${n} realizes about ${sellPl >= 0 ? "+" : ""}${fmtMoney(sellPl)}`
            : ` · opening a new position earns +2 points`);
      };
      sharesInput.addEventListener("input", () => {
        const n = Number(sharesInput.value);
        if (n > 0) dollarsInput.value = (n * q.price).toFixed(2);
        updateEstimate();
      });
      dollarsInput.addEventListener("input", () => {
        const d = Number(dollarsInput.value);
        if (d > 0) sharesInput.value = (d / q.price).toFixed(6);
        updateEstimate();
      });
      updateEstimate();
      try {
        if (!tdCanSpendBackground(1)) throw new Error("deferred");
        const history = await fetchHistory(symbol);
        const chartSlot = $("#chart-slot");
        if (chartSlot) {
          chartSlot.innerHTML = `<h3 style="margin:16px 0 8px">90-Day Close · Twelve Data</h3>` +
            chartSVG(history);
        }
      } catch (e) {
        const chartSlot = $("#chart-slot");
        if (chartSlot) chartSlot.innerHTML =
          `<p class="note small">Price history unavailable right now.</p>`;
      }
    } catch (err) {
      slot.innerHTML = `<div class="empty"><h3>Quote unavailable</h3>
        <p>${esc(err.message)}</p></div>`;
    }
  };
  main._showQuote = showQuote;
  main._exchangeHoldings = holdings;

  $("#quote-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = $("#quote-symbol").value.trim();
    const symbol = raw.toUpperCase();
    setMsg("quote-msg", "");
    $("#symbol-results").innerHTML = "";
    if (validSymbol(symbol)) {
      await showQuote(symbol);
      return;
    }
    // Company-name search via Twelve Data symbol_search
    // (user-initiated, one credit).
    try {
      const data = await tdFetch(
        "symbol_search?symbol=" + encodeURIComponent(raw) + "&outputsize=8", 1);
      const results = (data.data || [])
        .filter((r) => validSymbol(String(r.symbol || "").toUpperCase()))
        .slice(0, 8);
      if (!results.length) {
        setMsg("quote-msg", "No matches. Try a ticker symbol.");
        return;
      }
      $("#symbol-results").innerHTML =
        `<div class="board" style="margin-top:14px">` + results.map((r) => `
        <div class="board-row">
          <span class="who"><strong>${esc(String(r.symbol).toUpperCase())}</strong>
            <small>${esc(r.instrument_name || "")}${r.exchange
              ? " · " + esc(r.exchange) : ""}</small></span>
          <button class="chip" type="button" data-action="quote-symbol"
            data-symbol="${esc(String(r.symbol).toUpperCase())}">Quote</button>
        </div>`).join("") + `</div>`;
    } catch (err) {
      setMsg("quote-msg", err.message);
    }
  });
  $("#redeem-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pts = Math.floor(Number($("#redeem-points").value));
    if (!(pts > 0)) { setMsg("redeem-msg", "Enter points to redeem."); return; }
    const ok = window.confirm(
      `Redeem ${pts} Compound Points for ${fmtMoney(pts)} virtual cash? `
      + "This is irreversible — redeemed points cannot be refunded.");
    if (!ok) return;
    busy(e.target, true);
    const key = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : "redeem-" + Date.now() + "-" + Math.random().toString(36).slice(2);
    const { data, error } = await sb.rpc("redeem_points", {
      p_points: pts, p_idempotency_key: key,
    });
    busy(e.target, false);
    if (error) { setMsg("redeem-msg", error.message); return; }
    toast(data.already ? data.message
      : `Redeemed ${data.points_redeemed} pts · cash ${fmtMoney(data.cash_balance)}`);
    goTo("market");
  });
  $("#watch-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("watch-msg", "");
    const symbol = $("#watch-symbol").value.trim().toUpperCase();
    if (!validSymbol(symbol)) {
      busy(e.target, false);
      setMsg("watch-msg", "Enter a valid ticker symbol.");
      return;
    }
    const list = watchlists[0];
    if (!list) {
      busy(e.target, false);
      setMsg("watch-msg", "Watchlist could not be created.");
      return;
    }
    const { error } = await sb.from("watchlist_items")
      .insert({ watchlist_id: list.id, symbol });
    busy(e.target, false);
    if (error) {
      setMsg("watch-msg", /duplicate|unique/i.test(error.message)
        ? symbol + " is already on your watchlist." : error.message);
      return;
    }
    toast(symbol + " on watch.");
    goTo("market");
  });
  $("#research-form").addEventListener("submit", async (e) => {
    e.preventDefault(); busy(e.target, true); setMsg("research-msg", "");
    const symbol = $("#research-symbol").value.trim().toUpperCase();
    if (!validSymbol(symbol)) {
      busy(e.target, false);
      setMsg("research-msg", "Enter a valid ticker symbol.");
      return;
    }
    const { data, error } = await sb.rpc("create_research", {
      p_symbol: symbol,
      p_title: $("#research-title").value.trim(),
      p_thesis: $("#research-thesis").value.trim(),
      p_shared: $("#research-shared").checked,
    });
    busy(e.target, false);
    if (error) { setMsg("research-msg", error.message); return; }
    toast(`Thesis posted · +${data.points} points`);
    goTo("market");
  });
  const reviewForm = $("#review-form");
  if (reviewForm) {
    reviewForm.addEventListener("submit", async (e) => {
      e.preventDefault(); busy(e.target, true); setMsg("review-msg", "");
      const { data, error } = await sb.rpc("submit_weekly_review",
        { p_note: $("#review-note").value.trim() || null });
      busy(e.target, false);
      if (error) { setMsg("review-msg", error.message); return; }
      toast(data.already ? data.message
        : `Weekly review banked · +${data.points} points`);
      goTo("market");
    });
  }
  const adjustForm = $("#admin-adjust-form");
  if (adjustForm) {
    adjustForm.addEventListener("submit", async (e) => {
      e.preventDefault(); busy(e.target, true);
      setMsg("admin-adjust-msg", "");
      const { data, error } = await sb.rpc("admin_adjust_exchange", {
        p_user: $("#admin-adjust-user").value,
        p_points_delta: Math.floor(Number($("#admin-adjust-points").value) || 0),
        p_cash_delta: Number($("#admin-adjust-cash").value) || 0,
        p_reason: $("#admin-adjust-reason").value.trim(),
      });
      busy(e.target, false);
      if (error) { setMsg("admin-adjust-msg", error.message); return; }
      toast("Audited correction applied.");
      goTo("market");
    });
  }
}


/* ---------------- Game Day (Phase 3) ----------------
   Schedules/scores: ESPN public scoreboard API — verified
   CORS-open (Access-Control-Allow-Origin: *) for NBA, NFL,
   MLB, NHL, NCAA football and men's basketball on 2026-12-16.
   Events sync into sporting_events via RPC; predictions lock
   at start; scoring is server-side (10 / 20 / 50). */
let gameLeagueKey = null;

function espnStatus(type) {
  const name = (type && type.name) || "";
  if (type && type.completed) return "final";
  if (/FINAL/.test(name)) return "final";
  if (/POSTPONED/.test(name)) return "postponed";
  if (/CANCELED|CANCELLED/.test(name)) return "cancelled";
  if (/SCHEDULED/.test(name)) return "scheduled";
  return "live";
}
function etDateString(offsetDays) {
  const d = new Date(new Date().toLocaleString("en-US",
    { timeZone: "America/New_York" }));
  d.setDate(d.getDate() + (offsetDays || 0));
  return d.toLocaleDateString("en-CA").replace(/-/g, "");
}
async function fetchEspnEvents(leagueKey) {
  const urls = [
    `https://site.api.espn.com/apis/site/v2/sports/${leagueKey}/scoreboard`,
    `https://site.api.espn.com/apis/site/v2/sports/${leagueKey}/scoreboard?dates=${etDateString(-1)}`,
    `https://site.api.espn.com/apis/site/v2/sports/${leagueKey}/scoreboard?dates=${etDateString(0)}`,
  ];
  const byId = {};
  let anyOk = false;
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      anyOk = true;
      (data.events || []).forEach((e) => {
        const comp = (e.competitions || [])[0];
        if (!comp) return;
        const home = (comp.competitors || []).find((c) => c.homeAway === "home");
        const away = (comp.competitors || []).find((c) => c.homeAway === "away");
        if (!home || !away) return;
        const status = espnStatus(e.status && e.status.type);
        const scored = status === "live" || status === "final";
        byId[e.id] = {
          provider_key: `espn:${leagueKey}:${e.id}`,
          home_label: home.team.displayName,
          away_label: away.team.displayName,
          home_abbr: home.team.abbreviation || null,
          away_abbr: away.team.abbreviation || null,
          starts_at: e.date,
          status,
          home_score: scored && home.score != null ? Number(home.score) : null,
          away_score: scored && away.score != null ? Number(away.score) : null,
          status_detail: (e.status && e.status.type && e.status.type.detail) || null,
        };
      });
    } catch (err) { /* try next slate */ }
  }
  if (!anyOk) throw new Error("ESPN scoreboard unreachable right now");
  return Object.values(byId);
}
function fmtGameTime(ts) {
  return new Date(ts).toLocaleString("en-US", {
    timeZone: "America/New_York", weekday: "short", month: "short",
    day: "numeric", hour: "numeric", minute: "2-digit",
  }) + " ET";
}

async function renderGameDay(main) {
  const [roster, leaguesRes, ledger] = await Promise.all([
    loadRoster(),
    sb.from("leagues").select("id, name, provider_key, sports(name)")
      .eq("active", true).order("name"),
    loadLedger(1000),
  ]);
  if (leaguesRes.error) throw leaguesRes.error;
  const leagues = (leaguesRes.data || []).filter((l) => l.provider_key);
  const nameOf = (id) => {
    const m = roster.find((x) => x.user_id === id);
    return m ? m.name : "A founder";
  };

  if (!leagues.length) {
    main.innerHTML = `
      ${pageHead("The Compound · Game Day", "Game Day",
        "Real schedules, predictions that lock at game time, scored 10 / 20 / 50.")}
      <div class="empty"><h3>Leagues not seeded yet</h3>
      <p>Game Day lights up once supabase/phase3.sql has run — it seeds
      NBA, NFL, MLB, NHL, and NCAA leagues. No invented schedules here.</p></div>`;
    return;
  }
  if (!gameLeagueKey || !leagues.some((l) => l.provider_key === gameLeagueKey)) {
    const nba = leagues.find((l) => l.provider_key === "basketball/nba");
    gameLeagueKey = (nba || leagues[0]).provider_key;
  }
  const league = leagues.find((l) => l.provider_key === gameLeagueKey);

  // Fetch + sync real events; failure is honest, DB copy still shows.
  let syncNote = "";
  try {
    const events = await fetchEspnEvents(gameLeagueKey);
    if (events.length) {
      const { error } = await sb.rpc("sync_events", {
        p_league_key: gameLeagueKey,
        p_events: events.map(({ status_detail, ...rest }) => rest),
      });
      if (error) throw error;
    }
    syncNote = "Schedules and scores via ESPN · synced just now";
  } catch (err) {
    syncNote = "ESPN unreachable right now — showing last synced games. " +
      (err.message || "");
  }

  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  const eventsRes = await sb.from("sporting_events").select("*")
    .eq("league_id", league.id).gte("starts_at", since)
    .order("starts_at", { ascending: true }).limit(60);
  if (eventsRes.error) throw eventsRes.error;
  let events = eventsRes.data || [];

  const loadPicks = async () => {
    const [predRes, resultRes] = await Promise.all([
      sb.from("predictions").select("*").eq("group_id", groupId())
        .order("created_at", { ascending: false }).limit(200),
      sb.from("prediction_results").select("*").limit(500),
    ]);
    if (predRes.error) throw predRes.error;
    return {
      predictions: predRes.data || [],
      results: resultRes.data || [],
    };
  };
  let { predictions, results } = await loadPicks();
  const resultByPrediction = {};
  results.forEach((r) => { resultByPrediction[r.prediction_id] = r; });

  // Auto-settle finals that still have unscored group picks.
  const unsettledFinals = events.filter((e) =>
    e.status === "final" && e.home_score != null && e.away_score != null &&
    predictions.some((p) => p.event_id === e.id && !resultByPrediction[p.id]));
  let settledPoints = 0;
  for (const e of unsettledFinals) {
    try {
      const { data, error } = await sb.rpc("settle_event", {
        p_event_id: e.id,
        p_home_score: e.home_score,
        p_away_score: e.away_score,
      });
      if (!error && data) settledPoints += data.my_points || 0;
    } catch (err) { /* next load retries */ }
  }
  if (unsettledFinals.length) {
    ({ predictions, results } = await loadPicks());
    results.forEach((r) => { resultByPrediction[r.prediction_id] = r; });
    if (settledPoints > 0) {
      setTimeout(() => toast(`Game Day settled · +${settledPoints} points`), 350);
    }
  }

  const myPick = {};
  const picksByEvent = {};
  predictions.forEach((p) => {
    (picksByEvent[p.event_id] = picksByEvent[p.event_id] || []).push(p);
    if (p.user_id === currentUser.id) myPick[p.event_id] = p;
  });

  const leagueChips = leagues.map((l) =>
    `<button class="chip${l.provider_key === gameLeagueKey ? " on" : ""}"
      data-action="gameday-league" data-key="${esc(l.provider_key)}">${esc(l.name)}</button>`
  ).join("");

  const gameCard = (e) => {
    const locked = new Date(e.starts_at) <= new Date() || e.status !== "scheduled";
    const mine = myPick[e.id];
    const result = mine ? resultByPrediction[mine.id] : null;
    const groupPicks = (picksByEvent[e.id] || []).filter(
      (p) => locked || p.user_id === currentUser.id);
    const pickLabel = (p) => {
      const team = p.picked_side === "home" ? e.home_label : e.away_label;
      const score = p.predicted_home_score != null
        ? ` · ${p.predicted_away_score}–${p.predicted_home_score}` : "";
      const r = resultByPrediction[p.id];
      return `${esc(nameOf(p.user_id))}: ${esc(team)}${score}` +
        (r ? ` · <strong>${r.points_awarded} pts</strong>` : "");
    };
    const scoreLine = e.status === "final" || e.status === "live"
      ? `<div class="game-score">${esc(e.away_label)} <strong>${e.away_score ?? "—"}</strong>
           @ ${esc(e.home_label)} <strong>${e.home_score ?? "—"}</strong>
           <span class="tag ${e.status === "live" ? "gold" : "dim"}">${e.status === "live" ? "Live" : "Final"}</span></div>`
      : `<div class="game-score">${esc(e.away_label)} @ ${esc(e.home_label)}</div>`;
    return `<article class="card game-card" data-game="${e.id}">
      ${scoreLine}
      <p class="note small">${fmtGameTime(e.starts_at)}${locked && e.status === "scheduled"
        ? " · picks locked" : ""}</p>
      ${groupPicks.length
        ? `<div class="pick-list">${groupPicks.map((p) =>
            `<div class="note small">${pickLabel(p)}</div>`).join("")}</div>`
        : locked ? `<p class="note small">No picks were made on this one.</p>` : ""}
      ${result ? `<p class="done-note">Your pick scored ${result.points_awarded} points</p>` : ""}
      ${!locked ? `
      <div class="pick-row" data-pick-row="${e.id}" data-selected="${mine ? mine.picked_side : ""}">
        <button class="chip pick-btn${mine && mine.picked_side === "away" ? " on" : ""}"
          data-action="pick-side" data-side="away">${esc(e.away_label)}</button>
        <button class="chip pick-btn${mine && mine.picked_side === "home" ? " on" : ""}"
          data-action="pick-side" data-side="home">${esc(e.home_label)}</button>
      </div>
      <div class="pick-scores">
        <div><label>Away score (optional)</label>
          <input type="number" min="0" data-pred-away="${e.id}"
            value="${mine && mine.predicted_away_score != null ? mine.predicted_away_score : ""}"></div>
        <div><label>Home score (optional)</label>
          <input type="number" min="0" data-pred-home="${e.id}"
            value="${mine && mine.predicted_home_score != null ? mine.predicted_home_score : ""}"></div>
        <button class="btn small" data-action="save-prediction" data-id="${e.id}">
          ${mine ? "Update Pick" : "Lock In Pick"}</button>
      </div>
      <p class="note small">Winner 10 · margin within 5 = 20 · exact score 50. Locks at start.</p>`
      : ""}
    </article>`;
  };

  const now = new Date();
  const upcoming = events.filter((e) =>
    e.status === "scheduled" && new Date(e.starts_at) > now);
  const live = events.filter((e) => e.status === "live");
  const finals = events.filter((e) => e.status === "final")
    .sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at));
  const other = events.filter((e) =>
    !upcoming.includes(e) && !live.includes(e) && !finals.includes(e));

  // Game Day leaderboard from the ledger (prediction categories).
  const pickTypes = ["correct_winner", "winner_margin_within_5", "exact_score"];
  const pickTotals = {};
  roster.forEach((m) => { pickTotals[m.user_id] = 0; });
  ledger.filter((r) => pickTypes.includes(r.activity_type))
    .forEach((r) => { pickTotals[r.user_id] = (pickTotals[r.user_id] || 0) + r.points; });
  const pickBoard = roster
    .map((m) => ({ ...m, points: pickTotals[m.user_id] || 0 }))
    .sort((a, b) => b.points - a.points);
  const pickRows = pickBoard.map((m, i) => `
    <div class="board-row${i === 0 && m.points > 0 ? " first" : ""}${m.user_id === currentUser.id ? " me" : ""}">
      <span class="rank">${i + 1}</span><span class="who">${esc(m.name)}</span>
      <span class="pts">${m.points} pts</span></div>`).join("");

  // My prediction history (all leagues, most recent first).
  const eventById = {};
  events.forEach((e) => { eventById[e.id] = e; });
  const myHistory = predictions
    .filter((p) => p.user_id === currentUser.id)
    .slice(0, 15)
    .map((p) => {
      const e = eventById[p.event_id];
      const r = resultByPrediction[p.id];
      const label = e
        ? `${e.away_label} @ ${e.home_label}`
        : "Earlier game";
      const picked = e
        ? (p.picked_side === "home" ? e.home_label : e.away_label)
        : p.picked_side;
      return `<div class="board-row">
        <span class="who"><strong>${esc(label)}</strong>
          <small>Picked ${esc(picked)}${p.predicted_home_score != null
            ? ` · ${p.predicted_away_score}–${p.predicted_home_score}` : ""} · ${fmtWhen(p.created_at)}</small></span>
        <span class="pts">${r ? r.points_awarded + " pts" : "pending"}</span></div>`;
    }).join("");

  const section = (title, list, emptyText) => `
    <div class="rule"></div>
    <h3 class="section-title">${title}</h3>
    ${list.length
      ? `<div class="stack">${list.map(gameCard).join("")}</div>`
      : `<div class="empty"><h3>Nothing here yet</h3><p>${emptyText}</p></div>`}`;

  main.innerHTML = `
    ${pageHead("The Compound · Game Day", "Game Day",
      "Real schedules, predictions that lock at game time, scored 10 / 20 / 50. No invented scores, ever.")}
    <div class="period-row">${leagueChips}</div>
    <p class="note small">${esc(syncNote)}</p>
    <article class="card" style="margin-top:16px"><h3>Game Day Board</h3>
      <div class="board" style="margin-top:14px">${pickRows}</div>
      <p class="note small">Prediction points only, all-time, from the League ledger.</p>
    </article>
    ${live.length ? section("Live Now", live, "") : ""}
    ${section("Upcoming — Make Your Picks", upcoming,
      "No upcoming " + esc(league.name) + " games on the synced slate. Check another league.")}
    ${section("Finals", finals.slice(0, 12),
      "No recent finals synced for " + esc(league.name) + " yet.")}
    ${other.length ? section("Postponed / Locked", other, "") : ""}
    <div class="rule"></div>
    <h3 class="section-title">Your Prediction History</h3>
    <article class="card"><div class="board">
      ${myHistory || `<p class="note">No picks yet. First correct winner banks 10.</p>`}
    </div></article>`;
}

/* ---------------- shared actions (event delegation) ---------------- */
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.disabled) return;
  const action = btn.dataset.action;
  try {
    if (action === "goto") { goTo(btn.dataset.target); return; }

    if (action === "open-profile") {
      await openMemberProfile(btn.dataset.id);
      return;
    }
    if (action === "close-profile") { closeMemberProfile(); return; }
    if (action === "edit-profile") {
      closeMemberProfile(); goTo("profile"); return;
    }
    if (action === "avatar-option") {
      if (!profileDraft) return;
      profileDraft.avatar_config[btn.dataset.field] = btn.dataset.value;
      btn.parentElement.querySelectorAll(".chip, .swatch")
        .forEach((c) => c.classList.toggle("on", c === btn));
      const main = $("#main");
      if (main && main._refreshIdentityPreview)
        main._refreshIdentityPreview();
      return;
    }
    if (action === "avatar-accessory") {
      if (!profileDraft) return;
      const list = profileDraft.avatar_config.accessories;
      const i = list.indexOf(btn.dataset.value);
      if (i >= 0) list.splice(i, 1); else list.push(btn.dataset.value);
      btn.classList.toggle("on", i < 0);
      const main = $("#main");
      if (main && main._refreshIdentityPreview)
        main._refreshIdentityPreview();
      return;
    }
    if (action === "accent-option") {
      if (!profileDraft) return;
      profileDraft.accent_color = btn.dataset.value;
      btn.parentElement.querySelectorAll(".swatch")
        .forEach((c) => c.classList.toggle("on", c === btn));
      const main = $("#main");
      if (main && main._refreshIdentityPreview)
        main._refreshIdentityPreview();
      return;
    }
    if (action === "remove-photo") {
      if (!profileDraft) return;
      profileDraft.avatar_path = null;
      const main = $("#main");
      if (main && main._refreshIdentityPreview)
        main._refreshIdentityPreview();
      toast("Photo will be removed when you save.");
      return;
    }

    if (action === "toggle-season-viewer") {
      btn.disabled = true;
      const { error } = btn.dataset.granted
        ? await sb.from("season_viewers").delete()
            .eq("group_id", groupId()).eq("user_id", btn.dataset.id)
        : await sb.from("season_viewers").insert({
            group_id: groupId(), user_id: btn.dataset.id,
            granted_by: currentUser.id,
          });
      if (error) throw error;
      toast(btn.dataset.granted
        ? "Season access revoked."
        : "Season access granted — it appears for them next sign-in.");
      goTo("season");
      return;
    }

    if (action === "edit-game") {
      const main = $("#main");
      if (main && main._editGame) main._editGame(btn.dataset.id);
      return;
    }

    if (action === "delete-game") {
      if (!window.confirm("Delete this game from The Season?")) return;
      btn.disabled = true;
      const { error } = await sb.from("season_games")
        .delete().eq("id", btn.dataset.id);
      if (error) throw error;
      toast("Game deleted.");
      goTo("season");
      return;
    }

    if (action === "league-period") {
      leaguePeriod = btn.dataset.period;
      goTo("league");
      return;
    }

    if (action === "workout-type") {
      const wrap = btn.closest(".workout-types");
      if (wrap) {
        wrap.dataset.selected = btn.dataset.type;
        wrap.querySelectorAll(".workout-type").forEach((c) =>
          c.classList.toggle("on", c === btn));
      }
      return;
    }

    if (action === "workout-checkin") {
      const wrap = document.querySelector(".workout-types");
      const type = wrap && wrap.dataset.selected;
      if (!type) {
        setMsg("challenge-msg", "Pick a workout type first.");
        return;
      }
      btn.disabled = true;
      const { data, error } = await sb.rpc("check_in_workout", { p_type: type });
      if (error) throw error;
      toast(data.is_new
        ? `Checked in — ${data.workout_type} day. Streak protected.`
        : `Updated — ${data.workout_type} day.`);
      goTo("challenge");
      return;
    }

    if (action === "workout-undo") {
      btn.disabled = true;
      const { error } = await sb.rpc("undo_workout_checkin");
      if (error) throw error;
      toast("Today's check-in removed.");
      goTo("challenge");
      return;
    }

    if (action === "complete-goal") {
      btn.disabled = true;
      const { data, error } = await sb.rpc("complete_goal",
        { p_goal_id: btn.dataset.id });
      if (error) throw error;
      if (data.already) toast(data.message || "Already completed.");
      else toast(`+${data.points} points${data.streak_bonus ? ` · +${data.streak_bonus} streak bonus` : ""} · ${data.current_streak}-day streak`);
      goTo(activeSection);
      return;
    }

    if (action === "read-chapter") {
      const card = btn.closest(".scripture-card");
      const reader = card ? card.querySelector("[data-chapter-reader]") : null;
      if (!reader) return;
      if (!reader.classList.contains("hidden")) {
        reader.classList.add("hidden");
        btn.textContent = btn.dataset.label || btn.textContent;
        return;
      }
      btn.dataset.label = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Loading chapter…";
      try {
        const verse = await fetchScripture();
        const chapter = await fetchChapter(verse.reference);
        const todayVerse = verseNumOf(verse.reference);
        reader.innerHTML = `
          <div class="chapter-head">${esc(chapter.reference)} · ${esc(chapter.translation)} (public domain)</div>
          <div class="chapter-body">${chapter.verses.map((v) =>
            `<p class="${v.verse === todayVerse ? "today-verse" : ""}"><sup>${v.verse}</sup> ${esc(v.text)}</p>`).join("")}</div>`;
        reader.classList.remove("hidden");
        btn.textContent = "Hide Chapter";
      } catch (e) {
        reader.innerHTML = `<p class="note">The full chapter couldn't be reached from its source just now. No placeholder text — try again in a bit.</p>`;
        reader.classList.remove("hidden");
        btn.textContent = btn.dataset.label;
      }
      btn.disabled = false;
      return;
    }

    if (action === "complete-scripture") {
      btn.disabled = true;
      const verse = await fetchScripture();
      const { data, error } = await sb.rpc("complete_scripture", {
        p_reference: verse.reference,
        p_text: verse.text,
        p_translation: verse.translation,
      });
      if (error) throw error;
      toast(data.already
        ? (data.message || "Already completed today.")
        : `Scripture complete · +${data.points} points`);
      goTo(activeSection);
      return;
    }

    if (action === "save-progress") {
      const range = document.querySelector(
        `[data-progress="${btn.dataset.id}"]`);
      const { error } = await sb.from("goals")
        .update({ progress_percent: Number(range.value), updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id).eq("owner_id", currentUser.id);
      if (error) throw error;
      toast("Progress saved.");
      return;
    }

    if (action === "archive-goal") {
      const { error } = await sb.from("goals")
        .update({ status: "archived", updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id).eq("owner_id", currentUser.id);
      if (error) throw error;
      toast("Goal archived.");
      goTo("grind");
      return;
    }

    if (action === "react") {
      btn.disabled = true;
      const { data: existing } = await sb.from("reactions").select("id")
        .eq("user_id", currentUser.id)
        .eq("target_table", "activity_feed")
        .eq("target_id", btn.dataset.id)
        .eq("reaction", btn.dataset.reaction).maybeSingle();
      if (existing) {
        const { error } = await sb.from("reactions").delete().eq("id", existing.id);
        if (error) throw error;
      } else {
        const { error } = await sb.from("reactions").insert({
          group_id: groupId(), user_id: currentUser.id,
          target_table: "activity_feed", target_id: btn.dataset.id,
          reaction: btn.dataset.reaction,
        });
        if (error) throw error;
      }
      goTo(activeSection);
      return;
    }

    if (action === "toggle-comments") {
      const panel = $("#comments-" + btn.dataset.id);
      if (panel) panel.classList.toggle("hidden");
      return;
    }

    if (action === "quote-symbol") {
      const main = $("#main");
      const input = $("#quote-symbol");
      if (input) input.value = btn.dataset.symbol;
      if (main && main._showQuote) {
        window.scrollTo({ top: 0, behavior: "smooth" });
        await main._showQuote(btn.dataset.symbol);
      }
      return;
    }

    if (action === "trade") {
      if (!marketQuote) { toast("Get a quote first.", false); return; }
      const sharesInput = $("#trade-shares");
      const shares = Number(sharesInput && sharesInput.value);
      if (!shares || shares <= 0) {
        toast("Enter how many shares.", false);
        return;
      }
      const side = btn.dataset.side;
      const total = shares * marketQuote.price;
      const main = $("#main");
      const holding = (main._exchangeHoldings || [])
        .find((h) => h.symbol === marketQuote.symbol);
      let confirmText =
        `${side === "buy" ? "Buy" : "Sell"} ${shares} share(s) of ` +
        `${marketQuote.symbol} at ${fmtPrice(marketQuote.price)} ` +
        `(est. ${fmtMoney(total)})? Simulated trade — virtual capital only.`;
      if (side === "sell" && holding) {
        const realized = shares * (marketQuote.price
          - Number(holding.average_cost));
        confirmText += ` Estimated realized P/L ${realized >= 0 ? "+" : ""}`
          + `${fmtMoney(realized)} (avg cost ${fmtPrice(holding.average_cost)}).`
          + (realized > 0
            ? " Profitable sales earn Compound Points."
            : " Loss sales never deduct points.");
      }
      if (side === "buy" && !holding) {
        confirmText += " Opening a new position earns +2 Compound Points.";
      }
      const ok = window.confirm(confirmText);
      if (!ok) return;
      if (!btn.dataset.idempotency) {
        btn.dataset.idempotency = (window.crypto && crypto.randomUUID)
          ? crypto.randomUUID()
          : "trade-" + Date.now() + "-" + Math.random().toString(36).slice(2);
      }
      btn.disabled = true;
      const { data, error } = await sb.rpc("execute_trade", {
        p_symbol: marketQuote.symbol,
        p_side: side,
        p_shares: shares,
        p_price: marketQuote.price,
        p_price_as_of: marketQuote.asOf,
        p_idempotency_key: btn.dataset.idempotency,
      });
      if (error) throw error;
      toast(data.already ? data.message
        : `${side === "buy" ? "Bought" : "Sold"} ${Number(data.shares)} ` +
          `${data.symbol} · cash ${fmtMoney(data.cash_balance)}`
          + (data.realized_pnl != null
            ? ` · realized ${Number(data.realized_pnl) >= 0 ? "+" : ""}${fmtMoney(data.realized_pnl)}`
            : "")
          + (data.points_awarded
            ? ` · +${data.points_awarded} Compound Points` : ""));
      // Graph point right after the trade (forced past throttle),
      // valued from cached quotes — no extra market-data spend.
      try {
        const bundle = await loadPortfolioBundle();
        const cached = await loadCachedQuotes(
          bundle.holdings.map((h) => h.symbol));
        await recordSnapshot(
          portfolioSummary(bundle.portfolio, bundle.holdings, cached), true);
      } catch (e) { /* best-effort */ }
      goTo("market");
      return;
    }

    if (action === "standings-board") {
      standingsBoard = btn.dataset.board;
      goTo("league");
      return;
    }

    if (action === "exchange-board") {
      exchangeBoard = btn.dataset.board;
      goTo("market");
      return;
    }

    if (action === "admin-suspend") {
      const suspended = btn.dataset.suspended === "true";
      const reason = suspended ? null
        : window.prompt("Reason for suspending trading (recorded in audit log):", "");
      if (!suspended && reason === null) return;
      btn.disabled = true;
      const { error } = await sb.rpc("admin_set_trading_suspension", {
        p_user: btn.dataset.id,
        p_suspended: !suspended,
        p_reason: reason,
      });
      if (error) throw error;
      toast(suspended ? "Trading reinstated." : "Trading suspended.");
      goTo("market");
      return;
    }

    if (action === "watch-add-symbol") {
      const symbol = btn.dataset.symbol;
      btn.disabled = true;
      const { data: lists } = await sb.from("watchlists").select("id")
        .eq("user_id", currentUser.id).order("created_at").limit(1);
      let listId = lists && lists[0] && lists[0].id;
      if (!listId) {
        const { data: created, error } = await sb.from("watchlists")
          .insert({ user_id: currentUser.id, name: "Watchlist" })
          .select("id").single();
        if (error) throw error;
        listId = created.id;
      }
      const { error } = await sb.from("watchlist_items")
        .insert({ watchlist_id: listId, symbol });
      if (error && !/duplicate|unique/i.test(error.message)) throw error;
      toast(symbol + " on watch.");
      goTo("market");
      return;
    }

    if (action === "watch-remove") {
      const { error } = await sb.from("watchlist_items")
        .delete().eq("id", btn.dataset.id);
      if (error) throw error;
      goTo("market");
      return;
    }

    if (action === "toggle-research-shared") {
      const { error } = await sb.from("investment_research")
        .update({ shared: btn.dataset.shared !== "true",
                  updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id).eq("author_id", currentUser.id);
      if (error) throw error;
      goTo("market");
      return;
    }

    if (action === "delete-research") {
      const { error } = await sb.from("investment_research").delete()
        .eq("id", btn.dataset.id).eq("author_id", currentUser.id);
      if (error) throw error;
      toast("Thesis deleted.");
      goTo("market");
      return;
    }

    if (action === "gameday-league") {
      gameLeagueKey = btn.dataset.key;
      goTo("gameday");
      return;
    }

    if (action === "pick-side") {
      const row = btn.closest("[data-pick-row]");
      if (!row) return;
      row.dataset.selected = btn.dataset.side;
      row.querySelectorAll(".pick-btn").forEach((b) =>
        b.classList.toggle("on", b === btn));
      return;
    }

    if (action === "save-prediction") {
      const eventId = btn.dataset.id;
      const row = document.querySelector(`[data-pick-row="${eventId}"]`);
      const side = row && row.dataset.selected;
      if (!side) { toast("Pick a winner first.", false); return; }
      const awayVal = document.querySelector(`[data-pred-away="${eventId}"]`).value;
      const homeVal = document.querySelector(`[data-pred-home="${eventId}"]`).value;
      const hasAway = awayVal !== "", hasHome = homeVal !== "";
      if (hasAway !== hasHome) {
        toast("Predicted score needs both teams, or neither.", false);
        return;
      }
      btn.disabled = true;
      const { error } = await sb.rpc("submit_prediction", {
        p_event_id: eventId,
        p_picked_side: side,
        p_predicted_home_score: hasHome ? Number(homeVal) : null,
        p_predicted_away_score: hasAway ? Number(awayVal) : null,
      });
      if (error) throw error;
      toast("Pick locked in. Good luck.");
      goTo("gameday");
      return;
    }

    if (action === "toggle-journal-shared" || action === "toggle-prayer-shared") {
      const table = action.includes("journal") ? "faith_journals" : "prayer_intentions";
      const { error } = await sb.from(table)
        .update({ shared: btn.dataset.shared !== "true", updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id).eq("user_id", currentUser.id);
      if (error) throw error;
      goTo("faith");
      return;
    }

    if (action === "toggle-prayer-answered") {
      const answered = btn.dataset.answered !== "true";
      const { error } = await sb.from("prayer_intentions")
        .update({
          answered,
          answered_at: answered ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", btn.dataset.id).eq("user_id", currentUser.id);
      if (error) throw error;
      toast(answered ? "Marked answered. Amen." : "Prayer reopened.");
      goTo("faith");
      return;
    }

    if (action === "complete-milestone") {
      btn.disabled = true;
      const { data, error } = await sb.rpc("complete_milestone",
        { p_milestone_id: btn.dataset.id });
      if (error) throw error;
      toast(data.already ? (data.message || "Already completed.")
        : `Milestone banked · +${data.points} points · ${data.done}/${data.total}`);
      goTo("business");
      return;
    }

    if (action === "reopen-milestone") {
      btn.disabled = true;
      const { error } = await sb.rpc("reopen_milestone",
        { p_milestone_id: btn.dataset.id });
      if (error) throw error;
      toast("Milestone reopened. Banked points stay banked.");
      goTo("business");
      return;
    }

    if (action === "delete-milestone") {
      btn.disabled = true;
      const { error } = await sb.from("business_milestones")
        .delete().eq("id", btn.dataset.id);
      if (error) throw error;
      toast("Milestone deleted.");
      goTo("business");
      return;
    }

    if (action === "edit-venture") {
      const main = $("#main");
      if (main && main._editVenture) main._editVenture(btn.dataset.id);
      return;
    }

    if (action === "archive-venture" || action === "restore-venture") {
      btn.disabled = true;
      const { error } = await sb.from("business_projects")
        .update({ status: action === "archive-venture" ? "archived" : "building",
                  updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id).eq("owner_id", currentUser.id);
      if (error) throw error;
      toast(action === "archive-venture" ? "Venture archived." : "Venture restored.");
      goTo("business");
      return;
    }

    if (action === "rsvp") {
      btn.disabled = true;
      const { error } = await sb.rpc("rsvp_live_event", {
        p_event_id: btn.dataset.id, p_rsvp: btn.dataset.rsvp,
      });
      if (error) throw error;
      toast(btn.dataset.rsvp === "going" ? "You're in. See you there." : "Noted — catch the next one.");
      goTo("live");
      return;
    }

    if (action === "edit-live") {
      const main = $("#main");
      if (main && main._editLive) main._editLive(btn.dataset.id);
      return;
    }

    if (action === "cancel-live") {
      if (!window.confirm("Cancel this live event?")) return;
      btn.disabled = true;
      const { error } = await sb.from("live_events")
        .update({ status: "cancelled", updated_at: new Date().toISOString() })
        .eq("id", btn.dataset.id).eq("host_id", currentUser.id);
      if (error) throw error;
      toast("Live event cancelled.");
      goTo("live");
      return;
    }

    if (action === "toggle-embed") {
      const main = $("#main");
      if (main && main._toggleEmbed) main._toggleEmbed(btn.dataset.id, btn);
      return;
    }

    if (action === "delete-journal" || action === "delete-prayer") {
      const table = action.includes("journal") ? "faith_journals" : "prayer_intentions";
      const { error } = await sb.from(table).delete()
        .eq("id", btn.dataset.id).eq("user_id", currentUser.id);
      if (error) throw error;
      toast("Deleted.");
      goTo("faith");
      return;
    }
  } catch (err) {
    btn.disabled = false;
    toast(err.message || "Something went wrong.", false);
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-comment-form]");
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector("input");
  const body = input.value.trim();
  if (!body) return;
  const { error } = await sb.from("comments").insert({
    group_id: groupId(), author_id: currentUser.id,
    target_table: "activity_feed",
    target_id: form.dataset.commentForm, body,
  });
  if (error) { toast(error.message, false); return; }
  goTo(activeSection);
});

/* ---------------- boot ---------------- */
async function boot() {
  if (!configured) { showEntry("setup-card"); return; }
  sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  wireAuthForms();
  sb.auth.onAuthStateChange(async (_event, session) => {
    currentUser = session ? session.user : null;
    if (currentUser) await afterAuth();
    else { currentProfile = null; currentMembership = null; showEntry("auth-card"); }
  });
  const { data } = await sb.auth.getSession();
  if (!data.session) showEntry("auth-card");
}
document.addEventListener("DOMContentLoaded", () => {
  boot().catch((err) => {
    console.error(err);
    showEntry(configured ? "auth-card" : "setup-card");
  });
});
