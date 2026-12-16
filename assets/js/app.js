// ============================================================
// THE COMPOUND — Phase 2 core experience
// Dashboard feed · The Grind · Faith · The League.
// Phase 1 foundation (brand, shell, auth) preserved.
// Points are awarded ONLY by server-side functions
// (supabase/phase2.sql) — this client never writes the ledger.
// ============================================================
"use strict";

const SECTIONS = [
  { id: "dashboard",    label: "Dashboard",    phase: 2, blurb: "The private headquarters: activity feed, daily focus, and the state of the brotherhood at a glance." },
  { id: "market",       label: "The Market",   phase: 3, blurb: "Paper trading on real prices. Every founder starts with $2,000 in virtual capital — percentage return decides, not account size." },
  { id: "gameday",      label: "Game Day",     phase: 3, blurb: "Real schedules, predictions that lock at game time, scored 10 / 20 / 50. No invented scores, ever." },
  { id: "grind",        label: "The Grind",    phase: 2, blurb: "Goals, streaks, and accountability. Daily goals 10 points, weekly 25, seven-day streak 50." },
  { id: "faith",        label: "Faith",        phase: 2, blurb: "Daily Scripture from a licensed source, private journals, and prayer intentions you control." },
  { id: "radar",        label: "Release Radar",phase: 4, blurb: "Upcoming releases, voting, and predictions — sourced, never fabricated." },
  { id: "studio",       label: "The Studio",   phase: 4, blurb: "Projects, audio uploads, versions, and feedback. A real collaboration workspace." },
  { id: "business",     label: "Business",     phase: 4, blurb: "Ventures, milestones, and practical accountability for building something real." },
  { id: "league",       label: "The League",   phase: 2, blurb: "The championship board: rankings, achievements, and a permanent, auditable point ledger." },
  { id: "live",         label: "Live",         phase: 4, blurb: "Scheduled sessions, watch parties, and shared experiences with RSVPs." },
];
const LIVE_SECTIONS = ["dashboard", "grind", "faith", "league"];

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
let leaguePeriod = "all";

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
    ? " If Phase 2 was just deployed, supabase/phase2.sql may still need to be run."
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
  if (membership) renderShell();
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

function renderShell() {
  $("#entry").classList.add("hidden");
  $("#shell").classList.remove("hidden");
  $("#member-name").textContent = myName();
  $("#member-role").textContent = roleLabel(currentMembership && currentMembership.role);

  const side = $("#side-nav"), bottom = $("#bottom-nav");
  side.innerHTML = ""; bottom.innerHTML = "";
  SECTIONS.forEach((s, i) => {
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
  activeSection = id;
  document.querySelectorAll("[data-section]").forEach((b) =>
    b.classList.toggle("active", b.dataset.section === id));
  const main = $("#main");
  window.scrollTo({ top: 0 });
  const render = {
    dashboard: renderDashboard,
    grind: renderGrind,
    faith: renderFaith,
    league: renderLeague,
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
  return (data || []).map((m) => ({
    user_id: m.user_id,
    role: m.role,
    name: (m.profiles && m.profiles.display_name) || "Founder",
  }));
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
  exact_score: "Game Day picks", release_vote: "Release Radar",
  correct_popular_release: "Release Radar", music_upload: "The Studio",
  collaboration: "The Studio", business_milestone: "Business",
  weekly_stock_review: "The Market", research_thesis: "The Market",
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
      <div class="comment"><strong>${esc(nameOf(c.author_id))}</strong>
      <span>${esc(c.body)}</span><time>${fmtWhen(c.created_at)}</time></div>`).join("");
    return `<article class="card feed-item">
      <div class="feed-head"><strong>${esc(item.headline)}</strong>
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

  const { data: completions } = await sb.from("goal_completions")
    .select("goal_id").eq("user_id", currentUser.id)
    .eq("completed_on", todayET());
  const doneToday = new Set((completions || []).map((c) => c.goal_id));
  const dailyGoals = goals.filter((g) => g.frequency === "daily");
  const goalsDoneToday = dailyGoals.filter((g) => doneToday.has(g.id)).length;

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
      <span class="rank">${i + 1}</span><span class="who">${esc(m.name)}</span>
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
    <div class="eyebrow">${esc(groupName)} · Private Headquarters</div>
    <h2 class="page-title">${greeting}, ${esc(first)}.</h2>
    <p class="page-sub">Roots. Ambition. Culture. More Than A Lifestyle. It's a Legacy — three friends building from the ground up. This is home base.</p>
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
      <article class="card"><h3>Portfolio</h3><div class="big">$${cash.toLocaleString("en-US", { minimumFractionDigits: 0 })}</div>
        <p class="note">Virtual starting capital. Paper trading opens with The Market in Phase 3 — return tracking starts then.</p>
        <span class="phase-tag">Phase 3</span></article>
    </div>
    <div class="grid two">
      <article class="card"><h3>The League — Standings</h3>
        <div class="board" style="margin-top:14px">${boardRows}</div>
        <button class="btn ghost small" data-action="goto" data-target="league">Full Championship Board</button>
      </article>
      <article class="card"><h3>Today's Focus</h3>
        <div style="margin-top:12px">${goalRows}</div>
      </article>
    </div>
    <div class="grid" style="margin-top:16px">${scriptureCardHTML(verse, verseDone, true)}</div>
    <div class="rule"></div>
    <h3 class="section-title">The Feed</h3>
    <div class="feed">${feedHTML(feedBundle, roster)}</div>`;
}

/* ---------------- The Grind ---------------- */
const GOAL_CATEGORIES = [
  ["fitness", "Fitness"], ["career", "Career"], ["business", "Business"],
  ["financial", "Financial discipline"], ["faith", "Faith"],
  ["personal", "Personal development"], ["music", "Music and creativity"],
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

/* ---------------- The League ---------------- */
async function renderLeague(main) {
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
  const since = leaguePeriod === "week" ? weekStart
    : leaguePeriod === "month" ? monthStart : null;
  const board = standings(roster, ledger, since);

  const periodBtn = (key, label) =>
    `<button class="chip${leaguePeriod === key ? " on" : ""}"
      data-action="league-period" data-period="${key}">${label}</button>`;

  const boardRows = board.map((m, i) => {
    const s = streaks[m.user_id];
    return `<div class="board-row big-row${i === 0 ? " first" : ""}${m.user_id === currentUser.id ? " me" : ""}">
      <span class="rank">${i + 1}</span>
      <span class="who">${esc(m.name)}<small>${roleLabel(m.role)}${s ? ` · ${s.current_streak}-day streak` : ""}</small></span>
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
      <span class="pts">+${r.points}</span></div>`).join("");

  main.innerHTML = `
    ${pageHead("The Compound · The League", "The League",
      "The championship board. Every point comes from the permanent ledger — server-awarded, duplicate-proof, auditable.")}
    <div class="period-row">${periodBtn("all", "All-Time")}${periodBtn("week", "This Week")}${periodBtn("month", "This Month")}</div>
    <article class="card championship"><h3>Championship Board</h3>
      <div class="board" style="margin-top:14px">${boardRows}</div>
      ${board.every((m) => m.points === 0)
        ? `<p class="note" style="margin-top:12px">No points on the board yet in this period. First goal or Scripture completion takes the lead.</p>` : ""}
    </article>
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
}

/* ---------------- shared actions (event delegation) ---------------- */
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.disabled) return;
  const action = btn.dataset.action;
  try {
    if (action === "goto") { goTo(btn.dataset.target); return; }

    if (action === "league-period") {
      leaguePeriod = btn.dataset.period;
      goTo("league");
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
