// ============================================================
// THE COMPOUND — Phase 1 app shell + Supabase Auth
// Foundation only: brand, navigation, entry flows, honest
// empty states. Section logic arrives in Phases 2–4.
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

/* ---------------- auth flows ---------------- */
async function signUp(email, password, displayName) {
  const { data, error } = await sb.auth.signUp({
    email, password,
    options: { data: { display_name: displayName } },
  });
  if (error) throw error;
  return data; // session is null when email confirmation is required
}

async function afterAuth() {
  // Signed in: load profile + membership, then route.
  const { data: profile } = await supabase
    .from("profiles").select("*").eq("id", currentUser.id).maybeSingle();
  currentProfile = profile;
  const { data: membership } = await supabase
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
    // success routes via onAuthStateChange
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
  const name = (currentProfile && currentProfile.display_name) || currentUser.email;
  $("#member-name").textContent = name;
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
  const s = SECTIONS.find((x) => x.id === id);
  $("#main").innerHTML = id === "dashboard" ? dashboardHTML() : emptyStateHTML(s);
  window.scrollTo({ top: 0 });
}

function dashboardHTML() {
  const name = ((currentProfile && currentProfile.display_name) || "Founder").split(" ")[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const today = new Date().toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric",
  });
  const groupName = (currentMembership && currentMembership.groups && currentMembership.groups.name) || "The Compound";
  const cards = [
    ["Points", "—", "The League board opens in Phase 2. Every point will be ledger-backed and auditable.", "Phase 2"],
    ["Portfolio", "$2,000", "Your virtual starting capital is set. Paper trading opens with The Market.", "Phase 3"],
    ["Today's Goals", "—", "The Grind arrives in Phase 2 — daily goals, streaks, accountability.", "Phase 2"],
    ["Daily Scripture", "—", "Faith opens in Phase 2 with a real daily verse from a licensed source.", "Phase 2"],
  ].map(([t, v, n, p]) => `
    <article class="card"><h3>${t}</h3><div class="big">${v}</div>
    <p class="note">${n}</p><span class="phase-tag">${p}</span></article>`).join("");
  return `
    <div class="eyebrow">${groupName} · Private Headquarters</div>
    <h2 class="page-title">${greeting}, ${name}.</h2>
    <p class="page-sub">Roots. Ambition. Culture. Three friends from Clayton County, building from the ground up — this is home base.</p>
    <div class="welcome-meta">
      <span><strong>${today}</strong></span>
      <span>Clayton County, Georgia</span>
      <span>Est. 2026</span>
      <span>${roleLabel(currentMembership && currentMembership.role)}</span>
    </div>
    <div class="rule"></div>
    <div class="grid">${cards}</div>
    <div class="rule"></div>
    <div class="empty">
      <svg class="seal" aria-hidden="true"><use href="#tc-seal"/></svg>
      <h3>The feed opens in Phase 2</h3>
      <p>Goals completed, tracks uploaded, picks submitted, milestones reached — the shared activity feed, comments, and reactions land with the core experience. Nothing here is placeholder data; when it lights up, it's real.</p>
    </div>`;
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
  // existing session routes via onAuthStateChange (INITIAL_SESSION)
}
document.addEventListener("DOMContentLoaded", () => {
  boot().catch((err) => {
    console.error(err);
    showEntry(configured ? "auth-card" : "setup-card");
  });
});
