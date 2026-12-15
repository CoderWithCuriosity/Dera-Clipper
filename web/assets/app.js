/* AI Clipper interface. Plain JavaScript, no build step.
   Anything that comes from the server, a user, or the language model is escaped before display. */
(function () {
  "use strict";

  const app = document.getElementById("app");
  const session = { token: null, user: null, authRequired: false };
  let pollTimer = null;
  let routeId = 0;  // changes on every navigation, so late results from an old page are dropped
  let toastTimer = null;
  let libSelected = null;

  // -- helpers --------------------------------------------------------------------
  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  const ICONS = {
    layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    layers: '<path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="m2 13 10 5 10-5"/>',
    stack: '<rect x="3" y="3" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="7" rx="1.5"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M3 20h18"/>',
    sliders: '<path d="M4 6h8M16 6h4M4 12h4M12 12h8M4 18h10M18 18h2"/><circle cx="14" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.3-5 6.5-5s5.7 1.5 6.5 5M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .7 3.2 2.3 3.5 5"/>',
    shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
    play: '<path d="M7 5v14l12-7-12-7Z"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
    sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 9.2-9.2M16 7l3 3M14 9l2 2"/>',
    shieldCheck: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/>',
  };

  function icon(name, extra) {
    return `<svg class="i ${extra || ""}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  }

  function fmtDuration(seconds) {
    if (seconds == null) return "-";
    const s = Math.round(seconds);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ":" : "") + String(m).padStart(h ? 2 : 1, "0") + ":" + String(r).padStart(2, "0");
  }

  function fmtSize(bytes) {
    if (!bytes) return "-";
    if (bytes > 1e9) return (bytes / 1e9).toFixed(2) + " GB";
    return (bytes / 1e6).toFixed(1) + " MB";
  }

  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return isNaN(d) ? esc(iso) : d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  }

  const STATUS = {
    queued: ["Queued", "work"], acquiring: ["Downloading", "work"], preparing_audio: ["Preparing audio", "work"],
    transcribing: ["Transcribing", "work"], awaiting_settings: ["Ready for settings", "warn"],
    planning: ["Choosing moments", "work"], rendering: ["Rendering", "work"], done: ["Done", "ok"], failed: ["Failed", "bad"],
  };
  const ACTIVE = ["queued", "acquiring", "preparing_audio", "transcribing", "planning", "rendering"];
  const STEPS = ["Download", "Transcribe", "Settings", "Plan", "Render", "Done"];

  function statusBadge(status) {
    const [label, tone] = STATUS[status] || [status, ""];
    return `<span class="badge ${tone}">${esc(label)}</span>`;
  }

  function progressBar(value, active) {
    const pct = Math.max(0, Math.min(100, Math.round((value || 0) * 100)));
    return `<div class="progress ${active ? "active" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>`;
  }

  function stepper(status) {
    let current = -1;
    if (["queued", "acquiring"].includes(status)) current = 0;
    else if (["preparing_audio", "transcribing"].includes(status)) current = 1;
    else if (status === "awaiting_settings") current = 2;
    else if (status === "planning") current = 3;
    else if (status === "rendering") current = 4;
    else if (status === "done") current = 5;
    return `<div class="steps">${STEPS.map((label, i) => {
      const cls = status === "done" ? "done" : status === "failed" ? (i <= 0 ? "done" : "") : i < current ? "done" : i === current ? "current" : "";
      const mark = cls === "done" ? icon("check") : `<span>${i + 1}</span>`;
      return `<div class="step ${cls}"><div class="dot">${mark}</div>${label}</div>`;
    }).join("")}</div>`;
  }

  function toast(message) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.innerHTML = `${icon("sparkle")}<span>${esc(message)}</span>`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function setNav(name) {
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === name));
    const moreBtn = document.getElementById("moreBtn");
    if (moreBtn) moreBtn.classList.toggle("active", !!name && !TAB_NAMES.includes(name));
  }

  function setPage(html) {
    app.innerHTML = `<div class="fade-in">${html}</div>`;
  }

  function emptyState(iconName, title, text, action) {
    return `<div class="card empty"><div class="bubble lg">${icon(iconName, "i-lg")}</div><h3>${esc(title)}</h3><p>${text}</p>${action || ""}</div>`;
  }

  // -- session and API -----------------------------------------------------------------
  async function refreshSession() {
    const res = await fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin" });
    if (!res.ok) return false;
    const data = await res.json();
    session.token = data.access_token;
    session.user = data.user;
    return true;
  }

  // The button that was just pressed. A request started by that press locks it until the request ends,
  // so it cannot be pressed twice. The mark is cleared straight after the click, so polling is not affected.
  let pressedButton = null;
  document.addEventListener("click", (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
    if (!btn || btn.disabled) return;
    pressedButton = btn;
    setTimeout(() => { pressedButton = null; }, 0);
  }, true);

  async function api(path, options, retried) {
    const opts = Object.assign({ method: "GET", headers: {} }, options || {});
    const owner = pressedButton;
    pressedButton = null;
    if (owner) { owner.disabled = true; owner.classList.add("is-busy"); }
    opts.credentials = "same-origin";
    if (session.token) opts.headers.Authorization = "Bearer " + session.token;
    if (opts.json !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.json);
    }
    let res;
    try {
      res = await fetch("/api" + path, opts);
    } finally {
      if (owner) { owner.disabled = false; owner.classList.remove("is-busy"); }
    }
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (res.status === 401 && session.adminView && !path.startsWith("/auth/")) {
      restoreAdminSession();
      toast("The view of that account has ended. Back to your account.");
      return api(path, options, false);
    }
    if (res.status === 401 && session.authRequired && !retried && !path.startsWith("/auth/")) {
      if (await refreshSession()) return api(path, options, true);
      session.token = null;
      session.user = null;
      location.hash = "#/login";
      throw new Error("Sign in to continue");
    }
    if (!res.ok) {
      const detail = data && data.detail ? (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)) : res.statusText;
      throw new Error(detail || "Request failed");
    }
    return data;
  }

  function renderNav() {
    const isAdmin = session.user && session.user.role === "admin";
    document.querySelectorAll("[data-admin-only]").forEach((el) => { el.hidden = !isAdmin; });
    const signedIn = !!session.user;
    document.querySelectorAll("[data-signed-in]").forEach((el) => { el.hidden = !(signedIn && session.authRequired); });
    // With sign-in on, the menu only appears once someone is signed in.
    const locked = session.authRequired && !signedIn;
    const mainNav = document.getElementById("mainNav");
    if (mainNav) mainNav.hidden = locked;
    const tabBar = document.getElementById("tabBar");
    if (tabBar) tabBar.hidden = locked;
    const menuBtn = document.getElementById("menuToggle");
    if (menuBtn) menuBtn.hidden = locked;
    const who = document.getElementById("who");
    if (who) {
      who.hidden = locked;
      who.textContent = signedIn && session.authRequired ? session.user.email : (isAdmin ? "Local profile" : "");
    }
    renderViewBanner();
  }

  // -- administrator viewing a user's account ------------------------------------------------------
  function restoreAdminSession() {
    if (!session.adminView) return;
    session.token = session.adminView.token;
    session.user = session.adminView.user;
    session.adminView = null;
  }

  async function startViewAs(userId) {
    const data = await api(`/admin/users/${encodeURIComponent(userId)}/impersonate`, { method: "POST" });
    if (!session.adminView) session.adminView = { token: session.token, user: session.user };
    session.token = data.access_token;
    session.user = Object.assign({}, data.user, { impersonated_by: data.impersonated_by });
    renderNav();
    location.hash = "#/projects";
    route();
  }

  function stopViewAs() {
    restoreAdminSession();
    renderNav();
    location.hash = "#/admin";
    route();
  }

  function renderViewBanner() {
    let el = document.getElementById("viewBanner");
    if (!session.adminView || !session.user) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "viewBanner";
      el.className = "view-banner";
      document.body.prepend(el);
    }
    el.innerHTML = `<span>Viewing as <strong>${esc(session.user.email)}</strong>. You are seeing what this user sees.</span>` +
      `<button class="secondary sm" id="stopViewBtn" type="button">Back to my account</button>`;
    document.getElementById("stopViewBtn").addEventListener("click", stopViewAs);
  }

  // -- theme (light and dark) ---------------------------------------------------------------
  function applyTheme(choice) {
    if (choice) document.documentElement.setAttribute("data-theme", choice);
    else document.documentElement.removeAttribute("data-theme");
    const dark = choice === "dark" || (!choice && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const btn = document.getElementById("themeToggle");
    if (btn) btn.innerHTML = icon(dark ? "sun" : "moon");
    btn && btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  }

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem("clipper-theme"); } catch (_) { saved = null; }
    applyTheme(saved);
    const btn = document.getElementById("themeToggle");
    btn.addEventListener("click", () => {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark" ||
        (!document.documentElement.getAttribute("data-theme") && window.matchMedia("(prefers-color-scheme: dark)").matches);
      const next = isDark ? "light" : "dark";
      try { localStorage.setItem("clipper-theme", next); } catch (_) { /* private mode */ }
      applyTheme(next);
    });
  }

  // -- drop zones ----------------------------------------------------------------------------
  function wireDropzone(zone) {
    const input = zone.querySelector("input[type=file]");
    const label = zone.querySelector("[data-file-name]");
    const show = () => { if (label) label.textContent = input.files[0] ? input.files[0].name : ""; };
    input.addEventListener("change", show);
    ["dragenter", "dragover"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => zone.addEventListener(ev, () => zone.classList.remove("over")));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files.length) {
        input.files = e.dataTransfer.files;
        show();
      }
    });
  }

  // -- mobile menu -----------------------------------------------------------
  function closeMenu() {
    const nav = document.getElementById("mainNav");
    const btn = document.getElementById("menuToggle");
    if (nav) nav.classList.remove("open");
    if (btn) { btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-label", "Open menu"); }
  }

  function initMenu() {
    const btn = document.getElementById("menuToggle");
    const nav = document.getElementById("mainNav");
    btn.addEventListener("click", () => {
      const open = !nav.classList.contains("open");
      nav.classList.toggle("open", open);
      btn.setAttribute("aria-expanded", String(open));
      btn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
    document.addEventListener("click", (e) => {
      if (!nav.classList.contains("open")) return;
      if (!nav.contains(e.target) && !btn.contains(e.target)) closeMenu();
    });
  }

  // -- explanation shown once when a project makes fewer clips than asked for -------------------
  function showShortClipsModal(pid, text) {
    if (document.getElementById("shortModal")) return;
    let seen = false;
    try { seen = localStorage.getItem("clipper-short-ack-" + pid) === "1"; } catch (_) { seen = false; }
    if (seen) return;
    const wrap = document.createElement("div");
    wrap.className = "modal-backdrop";
    wrap.id = "shortModal";
    wrap.innerHTML = `<div class="modal card stack" role="dialog" aria-modal="true" aria-labelledby="shortTitle">
      <div class="row"><div class="bubble warn">${icon("alert")}</div><h2 id="shortTitle">Fewer clips than you asked for</h2></div>
      <p>${esc(text)}</p>
      <div class="row" style="justify-content:flex-end"><button type="button" id="shortOk">Got it</button></div>
    </div>`;
    document.body.appendChild(wrap);
    const close = () => {
      try { localStorage.setItem("clipper-short-ack-" + pid, "1"); } catch (_) { /* private mode */ }
      document.removeEventListener("keydown", onKey);
      wrap.remove();
    };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.getElementById("shortOk").addEventListener("click", close);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
    document.addEventListener("keydown", onKey);
    document.getElementById("shortOk").focus();
  }

  // -- phone navigation: four bottom tabs, the last one opens More ---------------------------
  const TAB_NAMES = ["projects", "new", "libraries"];

  function buildMoreSheet() {
    const list = document.getElementById("moreList");
    const sheet = document.getElementById("moreSheet");
    const moreBtn = document.getElementById("moreBtn");
    if (!list || !sheet || !moreBtn) return;
    // Every link that is not a tab goes into More. Copies stay in step with the top menu
    // because renderNav() updates every [data-admin-only] and [data-signed-in] element.
    document.querySelectorAll("#mainNav a[data-nav]").forEach((a) => {
      if (TAB_NAMES.includes(a.dataset.nav)) return;
      const copy = a.cloneNode(true);
      copy.classList.add("more-item");
      list.appendChild(copy);
    });
    const open = () => { sheet.hidden = false; moreBtn.setAttribute("aria-expanded", "true"); };
    const close = () => { sheet.hidden = true; moreBtn.setAttribute("aria-expanded", "false"); };
    moreBtn.addEventListener("click", open);
    sheet.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
    list.addEventListener("click", (e) => { if (e.target.closest("a")) close(); });
    document.getElementById("moreSignOut").addEventListener("click", () => { close(); signOut(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.hidden) close(); });
    window.addEventListener("hashchange", close);
  }

  // -- sign in and account -------------------------------------------------------------------
  function viewLogin() {
    setNav("");
    stopPolling();
    app.innerHTML = `
      <div class="auth-shell fade-in">
        <section class="auth-hero">
          <span class="badge" style="background:rgba(255,255,255,.14);color:#fff">Clip studio</span>
          <h1>Turn long videos into clips people watch.</h1>
          <p>Choose a theme, set the length, and let the moments you want rise to the top. Captions, framing, and sound are handled for you.</p>
          <ul>
            <li>${icon("sparkle")} Smart moment picking, with a reason for every clip</li>
            <li>${icon("film")} Vertical, square, or landscape in 1080p or 720p</li>
            <li>${icon("music")} Sound effects and B-roll that you control</li>
          </ul>
        </section>
        <section class="auth-card-wrap">
          <div class="card auth-card">
            <h2>Welcome back</h2>
            <p class="muted small" style="margin-bottom:18px">Sign in or create an account to get started.</p>
            <div class="seg" role="tablist">
              <button class="on" id="tabLogin" type="button">Sign in</button>
              <button id="tabRegister" type="button">Create account</button>
            </div>
            <form id="authForm" class="stack">
              <div><label for="a_email">Email</label><input id="a_email" type="email" autocomplete="email" required></div>
              <div><label for="a_pass">Password</label><input id="a_pass" type="password" autocomplete="current-password" minlength="10" required></div>
              <p class="field-hint" id="authHint"></p>
              <button type="submit" id="authBtn" style="width:100%">Sign in</button>
            </form>
          </div>
        </section>
      </div>`;
    let mode = "login";
    const setMode = (m) => {
      mode = m;
      document.getElementById("tabLogin").classList.toggle("on", m === "login");
      document.getElementById("tabRegister").classList.toggle("on", m === "register");
      document.getElementById("authBtn").textContent = m === "login" ? "Sign in" : "Create account";
      document.getElementById("a_pass").autocomplete = m === "login" ? "current-password" : "new-password";
      document.getElementById("authHint").textContent = m === "login" ? "" : "Passwords need at least 10 characters.";
    };
    document.getElementById("tabLogin").addEventListener("click", () => setMode("login"));
    document.getElementById("tabRegister").addEventListener("click", () => setMode("register"));
    setMode("login");
    api("/auth/options").then((o) => {
      if (o.registration_open) return;
      document.getElementById("tabRegister").hidden = true;
      document.getElementById("authHint").textContent = "New accounts are closed. Ask the administrator for one.";
    }).catch(() => { /* the form still works */ });
    document.getElementById("authForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const body = { email: document.getElementById("a_email").value, password: document.getElementById("a_pass").value };
      try {
        const data = await api(mode === "login" ? "/auth/login" : "/auth/register", { method: "POST", json: body });
        session.token = data.access_token;
        session.user = data.user;
        renderNav();
        location.hash = "#/projects";
        if (location.hash === "#/projects") route();
      } catch (err) { toast(err.message); }
    });
  }

  function viewAccount() {
    setNav("account");
    stopPolling();
    setPage(`
      <div class="page-head"><div><span class="eyebrow">Your account</span><h1>Account</h1>
        <p>${session.user ? `Signed in as ${esc(session.user.email)}` : "Sign-in is off in this mode. The app runs as a single local profile."}</p></div></div>
      ${session.authRequired ? `
      <div class="split">
        <form id="pwForm" class="card stack">
          <div class="card-head"><div class="row"><div class="bubble">${icon("key")}</div><div><h2>Change password</h2><div class="desc">You will be signed out on other devices.</div></div></div></div>
          <div><label for="pw_old">Current password</label><input id="pw_old" type="password" autocomplete="current-password" required></div>
          <div><label for="pw_new">New password</label><input id="pw_new" type="password" autocomplete="new-password" minlength="10" required></div>
          <div><button type="submit">Update password</button></div>
        </form>
        <div class="card stack">
          <div class="card-head"><div class="row"><div class="bubble warn">${icon("logout")}</div><div><h2>Sign out</h2><div class="desc">End this session on this device.</div></div></div></div>
          <div><button class="secondary" id="logoutBtn" type="button">Sign out</button></div>
        </div>
      </div>` : ""}`);
    if (session.authRequired) {
      document.getElementById("pwForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        try {
          const r = await api("/auth/change-password", { method: "POST", json: {
            current_password: document.getElementById("pw_old").value,
            new_password: document.getElementById("pw_new").value,
          }});
          toast(r.message);
          ev.target.reset();
        } catch (err) { toast(err.message); }
      });
      document.getElementById("logoutBtn").addEventListener("click", signOut);
    }
  }

  async function signOut() {
    try { await api("/auth/logout", { method: "POST" }); } catch (_) { /* already signed out */ }
    session.adminView = null;
    session.token = null;
    session.user = null;
    renderNav();
    location.hash = "#/login";
  }

  // -- projects --------------------------------------------------------------------------------
  async function viewProjects() {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("projects");
    stopPolling();
    setPage(`<div class="page-head"><div><span class="eyebrow">Workspace</span><h1>Projects</h1>
      <p>Each project is one long video. Open one to choose a theme and get clips.</p></div>
      <div class="page-actions"><a class="btn" href="#/new">${icon("plus")} New project</a></div></div>
      <div id="queueBanner"></div><div id="stats" class="stats"></div><div id="list"></div>`);
    const bannerToken = routeId;
    api("/queue").then((q) => {
      if (bannerToken !== routeId) return;
      const box = document.getElementById("queueBanner");
      if (!box || (!q.heavy_running && !q.waiting)) return;
      const parts = [];
      if (q.heavy_running) parts.push(`${q.heavy_running} of ${q.heavy_limit} heavy ${q.heavy_limit === 1 ? "slot is" : "slots are"} busy`);
      if (q.waiting) parts.push(`${q.waiting} waiting`);
      box.innerHTML = `<div class="notice" style="margin-bottom:16px">${icon("refresh")}<span><strong>The server is working.</strong> ${esc(parts.join(", "))}. Videos are handled in order, so the site stays responsive.</span></div>`;
    }).catch(() => { /* the banner is optional */ });
    const data = await api("/projects");
    const projects = data.projects;
    if (token !== routeId) return;
    const ready = projects.filter((p) => p.status === "done").length;
    const working = projects.filter((p) => ACTIVE.includes(p.status)).length;
    const stats = document.getElementById("stats");
    if (!stats || token !== routeId) return;
    stats.innerHTML = [
      ["Projects", projects.length, "film"], ["Ready", ready, "check"], ["In progress", working, "refresh"],
    ].map(([label, value, ic]) => `<div class="card stat"><div class="row between"><span class="label">${label}</span>${icon(ic, "")}</div><div class="value mono">${value}</div></div>`).join("");
    const list = document.getElementById("list");
    if (!list || token !== routeId) return;
    if (!projects.length) {
      list.innerHTML = emptyState("upload", "No projects yet", "Upload a video or paste a link to make your first clips.",
        `<a class="btn" href="#/new">${icon("plus")} Create a project</a>`);
      return;
    }
    list.innerHTML = `<div class="grid">${projects.map((p) => `
      <a class="card card-link" href="#/project/${esc(p.id)}">
        <div class="card-head">
          <div class="row grow" style="gap:12px"><div class="bubble">${icon("film")}</div>
            <div class="grow-text"><h3 class="clamp-2">${esc(p.title)}</h3>
            <div class="desc small muted">${fmtDuration(p.duration)} · ${p.source_type === "link" ? "Link" : "Upload"} · ${fmtDate(p.created_at)}</div></div>
          </div>
          ${statusBadge(p.status)}
        </div>
        ${ACTIVE.includes(p.status) ? progressBar(p.progress, true) : ""}
        <p class="small muted" style="margin-top:10px">${esc(p.status_message || "")}</p>
      </a>`).join("")}</div>`;
  }

  // The New page: first choose one video or several, then fill in only that form.
  // The public health data, loaded once per page. The admin page clears it after a change.
  let healthCache = null;
  async function loadHealth() {
    if (!healthCache) healthCache = await api("/health");
    return healthCache;
  }

  async function viewNew() {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("new");
    stopPolling();
    setPage(`
      <div class="page-head"><div><span class="eyebrow">New</span><h1>New project</h1>
        <p>What do you want to make clips from?</p></div></div>
      <div class="choice-grid" role="group" aria-label="Kind of project">
        <button type="button" class="choice" data-choice="one" aria-pressed="false">
          ${icon("film", "i-lg")}
          <strong>One video</strong>
          <span>Clips come from a single video. A clip can still join several moments from it.</span>
        </button>
        <button type="button" class="choice" data-choice="many" aria-pressed="false">
          ${icon("layers", "i-lg")}
          <strong>Several videos</strong>
          <span>Clips are chosen across up to 10 videos. One clip can join the best moment of each video.</span>
        </button>
      </div>
      <div id="newBody"></div>`);

    const singleForm = `
      <form id="newForm" class="card stack" style="max-width:820px">
        <div>
          <label for="title">Title</label>
          <input id="title" maxlength="120" placeholder="For example: Podcast episode 12">
        </div>
        <div class="dropzone" id="dropFile">
          ${icon("upload", "i-lg")}
          <div class="title">Drop a video here, or click to choose one</div>
          <div class="field-hint">MP4, MOV, WEBM or MKV</div>
          <div class="file" data-file-name></div>
          <input id="file" type="file" accept=".mp4,.mov,.webm,.mkv,video/*">
        </div>
        <div class="row" style="justify-content:center;color:var(--muted);font-size:.85rem"><span>or paste a link</span></div>
        <div>
          <label for="url">Video link</label>
          <input id="url" type="url" placeholder="https://example.com/video.mp4">
          <p class="field-hint">Direct video file links work. Web pages that are not video files are rejected.</p>
        </div>
        <div class="row"><button type="submit" id="createBtn">${icon("plus")} Create project</button><span class="muted small" id="newStatus"></span></div>
      </form>`;

    const severalForm = `
      <form id="combineForm" class="card stack" style="max-width:820px">
        <div>
          <label for="title">Title</label>
          <input id="title" maxlength="120" placeholder="For example: Week 3 highlights">
        </div>
        <div>
          <label for="combineUrls">Video links, one per line</label>
          <textarea id="combineUrls" rows="4" placeholder="https://example.com/first.mp4&#10;https://example.com/second.mp4"></textarea>
        </div>
        <div class="row" style="justify-content:center;color:var(--muted);font-size:.85rem"><span>or add video files</span></div>
        <div class="dropzone" id="dropFiles">
          ${icon("upload", "i-lg")}
          <div class="title">Drop videos here, or click to choose several</div>
          <div class="field-hint">MP4, MOV, WEBM or MKV. Up to 10 videos in all.</div>
          <div class="file" data-file-name></div>
          <input id="combineFiles" type="file" multiple accept=".mp4,.mov,.webm,.mkv,video/*">
        </div>
        <div class="row"><button type="submit" id="combineBtn">${icon("plus")} Create combined project</button><span class="muted small" id="combineStatus"></span></div>
      </form>`;

    const showChoice = (choice) => {
      document.querySelectorAll(".choice").forEach((btn) => {
        const on = btn.dataset.choice === choice;
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.classList.toggle("selected", on);
      });
      const body = document.getElementById("newBody");
      body.innerHTML = choice === "one" ? singleForm : severalForm;
      if (choice === "one") wireSingle(); else wireSeveral();
      body.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    document.querySelectorAll(".choice").forEach((btn) => {
      btn.addEventListener("click", () => showChoice(btn.dataset.choice));
    });

    const wireSingle = () => {
      wireDropzone(document.getElementById("dropFile"));
      document.getElementById("newForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const file = document.getElementById("file").files[0];
        const url = document.getElementById("url").value.trim();
        const status = document.getElementById("newStatus");
        if (!file && !url) { toast("Choose a file or enter a link."); return; }
        if (file && url) { toast("Use either a file or a link, not both."); return; }
        const form = new FormData();
        if (file) form.append("file", file);
        if (url) form.append("url", url);
        form.append("title", document.getElementById("title").value);
        const btn = document.getElementById("createBtn");
        btn.disabled = true;
        status.textContent = file ? "Uploading..." : "Starting...";
        try {
          const project = await api("/projects", { method: "POST", body: form });
          location.hash = "#/project/" + project.id;
        } catch (err) {
          status.textContent = "";
          toast(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    };

    const wireSeveral = () => {
      wireDropzone(document.getElementById("dropFiles"));
      document.getElementById("combineForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const files = Array.from(document.getElementById("combineFiles").files);
        const urls = document.getElementById("combineUrls").value.split("\n").map((u) => u.trim()).filter(Boolean);
        const status = document.getElementById("combineStatus");
        if (files.length + urls.length < 2) { toast("Add at least two videos or links."); return; }
        const form = new FormData();
        files.forEach((f) => form.append("files", f));
        form.append("urls", urls.join("\n"));
        form.append("title", document.getElementById("title").value);
        const btn = document.getElementById("combineBtn");
        btn.disabled = true;
        status.textContent = files.length ? "Uploading..." : "Starting...";
        try {
          const project = await api("/projects/combined", { method: "POST", body: form });
          location.hash = "#/project/" + project.id;
        } catch (err) {
          status.textContent = "";
          toast(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    };
  }

  // The progress card for a project: stage, message, bar and any error.
  function statusHtml(project) {
    const active = ACTIVE.includes(project.status);
    const sourceLabel = { awaiting_settings: "ready", failed: "could not be used" };
    const videos = project.sources && project.sources.length
      ? `<ul class="small">${project.sources.map((src) => `<li>${esc(src.title || "Video")}: ${esc(sourceLabel[src.status] || src.status)}${src.error ? ` (${esc(src.error)})` : ""}</li>`).join("")}</ul>`
      : "";
    return `${stepper(project.status)}
      <p class="small muted">${esc(project.status_message || "")}</p>
      ${videos}
      ${progressBar(project.progress, active)}
      ${project.status === "planning" || project.status === "rendering"
        ? `<p><button type="button" class="secondary" id="cancelGen" data-project="${esc(project.id)}">Cancel generation</button></p>` : ""}
      ${project.queue && !project.error ? `<div class="notice">${icon("refresh")}<span><strong>In line${project.queue.ahead ? `: ${project.queue.ahead} ${project.queue.ahead === 1 ? "video" : "videos"} ahead` : ""}.</strong> ${esc(project.queue.reason)}</span></div>` : ""}
      ${project.error ? `<div class="notice error">${icon("alert")}<span>${esc(project.error)}</span></div>` : ""}`;
  }

  // Copy a clip's hashtags to the clipboard. They are kept apart from the title and description.
  document.addEventListener("click", async (ev) => {
    const btn = ev.target.closest && ev.target.closest("[data-copy-tags]");
    if (!btn) return;
    try {
      await navigator.clipboard.writeText(btn.dataset.copyTags);
      toast("Hashtags copied");
    } catch (err) {
      toast("Could not copy. Select the hashtags and copy them by hand");
    }
  });

  // Cancel a generation that was started by mistake. The project goes back to its clip settings
  // and the progress card redraws on the next poll.
  document.addEventListener("click", async (ev) => {
    const btn = ev.target.closest && ev.target.closest("#cancelGen");
    if (!btn) return;
    btn.disabled = true;
    try {
      await api(`/projects/${encodeURIComponent(btn.dataset.project)}/cancel`, { method: "POST" });
      toast("Generation cancelled. Change the settings and generate again.");
    } catch (err) {
      btn.disabled = false;
      toast(err.message || "Could not cancel");
    }
  });

  async function viewProject(id) {
    setNav("projects");
    stopPolling();
    const token = routeId;
    let lastSig = null;   // what the page was last drawn from
    const render = async () => {
      let project;
      try {
        project = await api("/projects/" + encodeURIComponent(id));
      } catch (err) {
        // A failed refresh while the page is already showing keeps the page as it is. The next
        // refresh tries again, so a short server restart does not replace the page with an error.
        if (token !== routeId || lastSig !== null) return;
        stopPolling();
        setPage(`<div class="notice error">${icon("alert")}<span>${esc(err.message)}</span></div>`);
        return;
      }
      if (token !== routeId) return;  // the user has moved to another page
      const active = ACTIVE.includes(project.status);
      // Only the progress card changes while the project works. The whole page is redrawn only
      // when the status, the clips, or the errors change, so the form never flickers.
      const sig = [project.status, project.has_transcript, project.theme, project.error || "",
        (project.clips || []).map((c) => `${c.id}:${c.status}:${c.error || ""}:${c.active_copy}:${c.title}:${(c.copies || []).length}`).join(",")].join("|");
      if (lastSig !== null && sig === lastSig) {
        const box = document.getElementById("statusBox");
        if (box) box.innerHTML = statusHtml(project);
        if (active) { if (!pollTimer) pollTimer = setInterval(render, 3000); }
        else { stopPolling(); }
        return;
      }
      lastSig = sig;
      const [libsRes, s, logoRes, brandRes] = await Promise.all([api("/libraries"), api("/settings"), api("/logo"), api("/branding")]);
      const myLibrary = (libsRes.libraries.find((l) => l.mine) || libsRes.libraries[0] || {}).id;
      const libId = project.library_id || myLibrary;
      const themes = await api("/themes?library=" + encodeURIComponent(libId));
      const v = s.values;
      const cur = {
        library: libId,
        theme: project.theme || v.default_theme,
        clip_length: project.clip_length || v.default_clip_length,
        clip_count: project.clip_count || v.default_clip_count,
        captions_style: project.captions_style || v.default_captions_style,
        orientation: project.orientation || v.default_orientation,
        resolution: project.resolution || v.default_resolution,
        mirror: project.theme ? project.mirror : v.default_mirror,
        effects: project.effects_enabled !== false,
        mix: project.theme ? project.moments_per_clip : v.default_moments_per_clip,
        mix_min: project.theme ? project.moments_min : v.default_moments_min,
      };
      const extrasCfg = project.theme && project.extras ? project.extras : { intro: v.default_intro_on, outro: v.default_outro_on };
      const logoCfg = project.theme && project.logo ? project.logo : {
        enabled: v.default_logo_on, opacity: v.default_logo_opacity, size: v.default_logo_size,
        x: v.default_logo_x, y: v.default_logo_y,
      };
      const done = (project.clips || []).filter((c) => c.status === "done").length;
      // Fewer clips than asked for: the video is too short for that many clips without repeating a moment.
      const asked = Number(project.clip_count) || 0;
      const short = project.status === "done" && asked > done && done > 0;
      const shortText = `You asked for ${asked} clips, but this video only has room for ${done} of them without repeating a moment. To get more, use a shorter clip length or fewer moments per clip, or upload a longer video.`;
      // Before any clips exist, ask first: let the AI do everything, or set it yourself.
      const savedMode = (() => { try { return localStorage.getItem(`clipper-mode-${id}`); } catch (_) { return null; } })();
      const askMode = project.has_transcript && !(project.clips || []).length && savedMode !== "custom";
      const modeChoice = askMode ? `
        <section class="card stack" id="modeChoice">
          <div><h2 style="margin:0">How do you want to make the clips?</h2>
          <p class="field-hint">Let the AI do it: it finds every highlight and sets everything for you. Each clip is as long as its moment needs, up to 2:59. Set it myself: you choose the clip length, the number of clips, the style, the captions and the logo.</p></div>
          <div class="toggle-row" style="margin:6px 0">
            <label class="check"><input id="qk_jump" type="checkbox"> Cut out pauses longer than 0.4 seconds</label>
            <label class="check"><input id="qk_hits" type="checkbox"> Sound on words like money, wow, no, bro</label>
            <label class="check"><input id="qk_emph" type="checkbox"> Highlight numbers and key words in captions</label>
          </div>
          <div class="choice-grid">
            <button type="button" class="choice" id="quickBtn" ${active ? "disabled" : ""}>${icon("sparkle", "i-lg")}<strong>Let the AI do it</strong><span>Every highlight, in the order they happen, each as long as it needs (up to 2:59), with captions.</span></button>
            <button type="button" class="choice" id="customBtn">${icon("sliders", "i-lg")}<strong>Set it myself</strong><span>Choose the length, the number of clips, the moments per clip, the style and the logo.</span></button>
          </div>
        </section>` : "";
      const settingsForm = project.has_transcript ? `
        <details class="card fold" open>
        <summary class="card-head fold-head"><div class="row"><div class="bubble">${icon("sliders")}</div>
            <div><h2>Clip settings</h2><div class="desc">Choose how the clips should look and sound.</div></div></div></summary>
        <form id="genForm" class="stack">
          <div class="field-grid">
            <div><label for="library">Library</label><select id="library">${libsRes.libraries.map((l) => `<option value="${esc(l.id)}" ${l.id === cur.library ? "selected" : ""}>${esc(l.name)}${l.mine ? " (yours)" : ""}</option>`).join("")}</select>
              <p class="field-hint">The theme and effects come from this library. <a href="#/libraries">Manage libraries</a></p></div>
            <div><label for="theme">Theme</label><select id="theme">${themes.themes.map((t) => `<option ${t === cur.theme ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
            <div><label for="clip_length">Clip length (seconds)</label><input id="clip_length" type="number" min="1" step="1" max="${Math.floor(project.duration)}" value="${esc(Math.round(cur.clip_length))}" required>
              <p class="field-hint">Up to ${fmtDuration(project.duration)}</p></div>
            <div><label for="clip_count">Number of clips</label><input id="clip_count" type="number" min="1" max="20" value="${esc(cur.clip_count)}" required></div>
            ${mixBlock("g", cur.mix, cur.mix_min)}
            <div><label for="orientation">Orientation</label><select id="orientation">
              ${[["landscape", "Landscape 16:9"], ["vertical", "Vertical 9:16"], ["square", "Square 1:1"]]
                .map(([val, lab]) => `<option value="${val}" ${val === cur.orientation ? "selected" : ""}>${esc(lab)}</option>`).join("")}</select></div>
            <div><label for="resolution">Resolution</label><select id="resolution">
              <option value="1080p" ${cur.resolution === "1080p" ? "selected" : ""}>1080p</option>
              <option value="720p" ${cur.resolution === "720p" ? "selected" : ""}>720p (faster)</option></select></div>
            <div><label for="captions_style">Captions</label><select id="captions_style">
              ${[["classic", "Classic"], ["bold", "Bold, yellow"], ["boxed", "Boxed"], ["karaoke", "Karaoke highlight"], ["off", "No captions"]]
                .map(([val, lab]) => `<option value="${val}" ${val === cur.captions_style ? "selected" : ""}>${esc(lab)}</option>`).join("")}</select></div>
          </div>
          <div class="toggle-row">
            <label class="check"><input id="mirror" type="checkbox" ${cur.mirror ? "checked" : ""}> Mirror the video</label>
            <label class="check"><input id="effects" type="checkbox" ${cur.effects ? "checked" : ""}> Add sound effects and B-roll</label>
          </div>
          <div class="toggle-row">
            <label class="check"><input id="jump_cuts" type="checkbox" ${cur.jump_cuts === true ? "checked" : ""}> Cut out pauses longer than 0.4 seconds</label>
            <label class="check"><input id="sound_hits" type="checkbox" ${cur.sound_hits === true ? "checked" : ""}> Sound on words like money, wow, no, bro</label>
            <label class="check"><input id="emphasis" type="checkbox" ${cur.emphasis === true ? "checked" : ""}> Highlight numbers and key words in captions</label>
          </div>
          ${logoBlock("g", logoCfg, logoRes.logo, "#orientation")}
          ${bumperChecks("g", extrasCfg, brandRes.branding)}
          ${project.source_type === "multi" ? `<label class="check"><input id="merge_all" type="checkbox" ${project.extras && project.extras.merge_all === false ? "" : "checked"}> Put every video in one clip (the first clip)</label>` : ""}
          <div class="row">
            <button type="submit" ${active ? "disabled" : ""}>${icon("sparkle")} ${project.clips && project.clips.length ? "Regenerate clips" : "Generate clips"}</button>
            <span class="small muted">The first available language model picks the moments. Without one, speech density picks them.</span>
          </div>
        </form></details>` : "";

      const coverCard = project.has_transcript && (await loadHealth()).watermark_covers ? `
        <details class="card fold" open>
        <summary class="card-head fold-head"><div class="row"><div class="bubble">${icon("sliders")}</div>
            <div><h2>Watermark cover</h2><div class="desc">Hide a watermark that is already on this video. Draw a box over each one.</div></div></div></summary>
        <div class="stack">
          <div class="row" style="gap:10px"><label for="coverAt" style="margin:0">Frame</label><input type="range" id="coverAt" min="0" max="100" value="30" style="flex:1;max-width:360px"></div>
          <div class="cover-wrap" id="coverWrap"><img id="coverImg" alt="A frame from the video" draggable="false"><div id="coverBoxes"></div></div>
          <p class="field-hint">Drag on the frame to draw a box. Click the × on a box to remove it. This works best for a small logo in one place. A moving or busy watermark leaves a soft smudge.</p>
          <div class="row"><button type="button" id="coverSave">${icon("check")} Save covers</button><button type="button" class="secondary" id="coverClear">Clear all</button><span class="small muted">Clips use the covers when they are made. Regenerate clips to apply them.</span></div>
        </div></details>` : "";

      const videoLogo = (project.extras || {}).logo_file;
      const canRerender = (project.clips || []).some((c) => c.status === "done" || c.status === "failed");
      const videoLogoCard = `
        <section class="card stack" id="videoLogo">
          <div class="card-head"><div class="row"><div class="bubble">${icon("sparkle")}</div><div>
            <h2>Logo for this video</h2>
            <div class="desc">${videoLogo ? `This video uses its own logo: ${esc(videoLogo.name)}.` : "This video uses your default logo from Setup."}</div></div></div></div>
          <div class="row" style="gap:12px;flex-wrap:wrap">
            ${videoLogo ? `<img id="videoLogoImg" alt="The logo for this video" style="max-height:56px;max-width:180px;padding:6px;border-radius:8px;background:#1e293b">` : ""}
            <input type="file" id="videoLogoFile" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" hidden>
            <button type="button" class="secondary" id="videoLogoPick">${icon("upload")} ${videoLogo ? "Replace this video's logo" : "Add a logo to this video"}</button>
            ${videoLogo ? `<button type="button" class="secondary" id="videoLogoRemove">Use my default logo</button>` : ""}
          </div>
          <p class="field-hint">Changing a logo does not plan the clips again. Use the button below to make the finished clips again with the logo you chose.</p>
          <div><button type="button" id="videoRerender" ${canRerender && !active ? "" : "disabled"}>${icon("refresh")} Make all clips again with this logo</button></div>
        </section>`;

      const clips = (project.clips || []).map((c) => `
        <article class="card clip">
          <div class="clip-media">
            ${c.video_url ? `<video controls preload="metadata" playsinline ${c.thumb_url ? `poster="${esc(c.thumb_url)}"` : ""} src="${esc(c.video_url)}"></video>`
              : `<div class="media-placeholder">${c.status === "failed" ? `<span class="badge bad">Failed</span>` : `<span class="badge work">Rendering</span>`}</div>`}
          </div>
          <div class="clip-meta">
            <div class="clip-top">
              <div class="row" style="gap:8px"><strong>Clip ${c.idx}</strong><span class="tag">${c.moments > 1 ? `Mix of ${c.moments} moments · ${fmtDuration(c.length)}` : `${fmtDuration(c.start)} to ${fmtDuration(c.end)}`}</span></div>
              ${c.score != null ? `<span class="tag score">Score ${c.score.toFixed(2)}</span>` : ""}
            </div>
            <div class="copy-block">
              <h3 class="copy-title">${esc(c.title || "Untitled clip")}</h3>
              <p class="small">${esc(c.description || "")}</p>
              ${(c.hashtags || []).length ? `<div class="hashtags-section" style="margin-top:10px">
                <p class="tiny muted" style="margin:0 0 4px">Hashtags</p>
                <p class="small" style="margin:0 0 6px">${c.hashtags.map((t) => `<span class="tag accent">#${esc(t)}</span>`).join(" ")}</p>
                <button type="button" class="secondary sm" data-copy-tags="${esc(c.hashtags.map((t) => "#" + t).join(" "))}">${icon("copy")} Copy hashtags</button>
              </div>` : ""}
              <details class="fold"><summary>Title, description and hashtags · ${(c.copies || []).length} saved ${(c.copies || []).length === 1 ? "version" : "versions"}</summary>
                <div class="copy-tools">
                  <div><button class="secondary sm" data-copy-regen="${esc(c.id)}" ${active ? "disabled" : ""}>${icon("refresh")} Write a new one</button>
                    <span class="small muted">Earlier versions are kept.</span></div>
                  <ol class="copy-history">${(c.copies || []).map((v, i) => `
                    <li class="${i === c.active_copy ? "on" : ""}"><div><strong>${esc(v.title)}</strong>
                      <div class="small">${esc(v.description || "")}</div>
                      ${(v.hashtags || []).length ? `<div class="tiny">${v.hashtags.map((t) => `#${esc(t)}`).join(" ")}</div>` : ""}
                      <div class="tiny muted">${i === c.active_copy ? "In use" : `Version ${i + 1}`}${v.source ? ` · ${esc(v.source)}` : ""}</div></div>
                      ${i === c.active_copy ? "" : `<button class="secondary sm" data-copy-select="${esc(c.id)}" data-index="${i}">Use this</button>`}</li>`).join("")}
                  </ol>
                </div>
              </details>
            </div>
            <p class="clip-reason small">${esc(c.reason || "")}</p>
            ${(c.effects || []).length ? `<div class="clip-facts">${c.effects.map((e) => `<span class="tag accent">${esc(e.effect_id.split("/").slice(-1)[0])} at ${Math.round(e.at)} s</span>`).join("")}</div>` : ""}
            ${c.error ? `<div class="notice error">${icon("alert")}<span>${esc(c.error)}</span></div>` : ""}
            <div class="row">
              ${c.download_url ? `<a class="btn sm" href="${esc(c.download_url)}">${icon("download")} Download</a>` : ""}
            </div>
            ${c.status === "done" ? `<details class="fold"><summary>Results</summary>
            <div class="metrics">
              <div><label for="v_${esc(c.id)}">Views</label><input id="v_${esc(c.id)}" data-views="${esc(c.id)}" type="number" min="0" value="${esc(c.views == null ? "" : c.views)}"></div>
              <div><label for="l_${esc(c.id)}">Likes</label><input id="l_${esc(c.id)}" data-likes="${esc(c.id)}" type="number" min="0" value="${esc(c.likes == null ? "" : c.likes)}"></div>
              <button class="secondary sm" data-save-metrics="${esc(c.id)}">${icon("check")} Save results</button>
            </div></details>` : ""}
            ${c.status === "done" || c.status === "failed" ? `<details class="fold"><summary>Edit this clip</summary>
            <div class="clip-tools stack">
              <p class="field-hint">Changes re-make this clip only. The other clips are not touched.</p>
              <div class="field-grid" style="gap:10px">
                <div><label for="r_caps_${esc(c.id)}">Captions</label><select id="r_caps_${esc(c.id)}">${optionList(CAPTION_OPTIONS, (c.settings || {}).captions_style)}</select></div>
                <div><label for="r_orient_${esc(c.id)}">Orientation</label><select id="r_orient_${esc(c.id)}">${optionList(ORIENTATION_OPTIONS, (c.settings || {}).orientation)}</select></div>
              </div>
              <label class="check"><input type="checkbox" id="r_mirror_${esc(c.id)}" ${(c.settings || {}).mirror ? "checked" : ""}> Mirror the video</label>
              <div class="toggle-row">
                <label class="check"><input type="checkbox" id="r_jump_${esc(c.id)}" ${(c.settings || {}).jump_cuts === true ? "checked" : ""}> Cut out pauses</label>
                <label class="check"><input type="checkbox" id="r_hits_${esc(c.id)}" ${(c.settings || {}).sound_hits === true ? "checked" : ""}> Sound on trigger words</label>
                <label class="check"><input type="checkbox" id="r_emph_${esc(c.id)}" ${(c.settings || {}).emphasis === true ? "checked" : ""}> Emphasis captions</label>
              </div>
              ${logoBlock(`c_${c.id}`, (c.settings || {}).logo || logoCfg, logoRes.logo, `#r_orient_${c.id}`)}
              <div class="row" style="gap:10px;flex-wrap:wrap">
                <span class="small muted">${(c.settings || {}).logo_file ? `Logo for this clip: ${esc((c.settings || {}).logo_file.name)}` : "Logo for this clip: uses this video's logo or your default"}</span>
                <input type="file" id="clipLogoFile_${esc(c.id)}" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" hidden>
                <button type="button" class="secondary sm" data-clip-logo-pick="${esc(c.id)}">${icon("upload")} Upload a logo for this clip</button>
                ${(c.settings || {}).logo_file ? `<button type="button" class="secondary sm" data-clip-logo-remove="${esc(c.id)}">Remove</button>` : ""}
              </div>
              ${c.status === "done" ? `<div class="thumb-tool">
                <img class="thumb-img" id="thumb_${esc(c.id)}" src="${esc(c.thumb_url)}" alt="Thumbnail of clip ${c.idx}">
                <div class="stack" style="margin-top:0">
                  <label for="thumb_at_${esc(c.id)}">Thumbnail at (seconds into the clip)</label>
                  <input type="number" id="thumb_at_${esc(c.id)}" min="0" step="0.5" value="${esc(c.thumb_at == null ? 1 : c.thumb_at)}" style="max-width:140px">
                  <div class="row"><button type="button" class="secondary sm" data-thumb-set="${esc(c.id)}">${icon("refresh")} Set thumbnail</button>
                  <a class="btn secondary sm" href="${esc(c.thumb_url)}&download=1">${icon("download")} Download thumbnail</a>
                  <button type="button" class="secondary sm" data-thumb-more="${esc(c.id)}">${icon("sparkle")} More thumbnail options</button></div>
                  <div class="thumb-grid" id="thumbopts_${esc(c.id)}"></div>
                </div></div>` : ""}
              <div><button class="sm" data-regen="${esc(c.id)}" ${active ? "disabled" : ""}>${icon("refresh")} Apply to this clip</button>
                ${(c.settings || {}).previous ? `<button class="secondary sm" data-prev="${esc(c.id)}" ${active ? "disabled" : ""}>Use previous version</button>` : ""}</div>
            </div></details>` : ""}
          </div>
        </article>`).join("");

      setPage(`
        <div class="page-head">
          <div><span class="eyebrow">Project</span><h1>${esc(project.title)}</h1>
            <p>${fmtDuration(project.duration)} · ${fmtSize(project.file_size)} · ${esc(project.mode)} mode${project.provider_used ? " · planned by " + esc(project.provider_used) : ""}</p></div>
          <div class="page-actions">${statusBadge(project.status)}
            ${project.status === "failed" ? `<button id="retryBtn" class="secondary">${icon("refresh")} Retry</button>` : ""}
            ${done ? `<a class="btn secondary" href="${esc(project.zip_url)}">${icon("download")} Download all</a>` : ""}
            <button class="danger secondary" id="deleteBtn" ${active ? "disabled" : ""}>${icon("trash")} Delete</button>
          </div>
        </div>
        <section class="card stack" id="statusBox" style="margin-bottom:18px">${statusHtml(project)}</section>
        ${modeChoice}
        <div ${askMode ? "hidden" : ""}>
        ${settingsForm}
        ${videoLogoCard}
        ${coverCard}
        </div>
        ${short ? `<div class="notice warn" id="shortNotice">${icon("alert")}<span>${esc(shortText)}</span></div>` : ""}
        ${clips ? `<div class="page-head" style="margin:28px 0 14px"><div><h2>Clips</h2><p>${done} of ${project.clips.length} ready</p></div></div><div class="clip-list">${clips}</div>` : ""}`);

      if (project.has_transcript) {
        document.getElementById("library").addEventListener("change", async (ev) => {
          try {
            const t = await api("/themes?library=" + encodeURIComponent(ev.target.value));
            document.getElementById("theme").innerHTML = t.themes.map((name) => `<option>${esc(name)}</option>`).join("");
          } catch (err) { toast(err.message); }
        });
        wireMix("g");
        wireLogo("g", logoRes.logo);
        (project.clips || []).forEach((c) => { if (c.status === "done" || c.status === "failed") wireLogo(`c_${c.id}`, logoRes.logo); });
        wireCovers(id, project);
        if (short) showShortClipsModal(id, shortText);
        if (videoLogo) {
          fetch(`/api/projects/${encodeURIComponent(id)}/logo/image?v=${encodeURIComponent(videoLogo.uploaded_at || "")}`,
            { headers: { Authorization: "Bearer " + session.token }, cache: "no-store" })
            .then((r) => (r.ok ? r.blob() : null))
            .then((blob) => { const img = document.getElementById("videoLogoImg"); if (blob && img) img.src = URL.createObjectURL(blob); })
            .catch(() => { /* the card still works without the preview */ });
        }
        document.getElementById("videoLogoPick").addEventListener("click", () => document.getElementById("videoLogoFile").click());
        document.getElementById("videoLogoFile").addEventListener("change", async (ev) => {
          const f = ev.target.files[0];
          if (!f) return;
          const form = new FormData();
          form.append("file", f);
          try { await api(`/projects/${encodeURIComponent(id)}/logo`, { method: "POST", body: form }); toast("Logo added to this video. Make the clips again to use it."); render(); }
          catch (err) { toast(err.message); }
        });
        const removeVideoLogo = document.getElementById("videoLogoRemove");
        if (removeVideoLogo) removeVideoLogo.addEventListener("click", async () => {
          try { await api(`/projects/${encodeURIComponent(id)}/logo`, { method: "DELETE" }); toast("This video now uses your default logo"); render(); }
          catch (err) { toast(err.message); }
        });
        document.getElementById("videoRerender").addEventListener("click", async (ev) => {
          if (!confirm("Make every finished clip again with the logo you chose? The moments stay the same.")) return;
          ev.currentTarget.disabled = true;
          try { await api(`/projects/${encodeURIComponent(id)}/rerender`, { method: "POST" }); toast("Clips are being made again"); render(); }
          catch (err) { toast(err.message); ev.currentTarget.disabled = false; }
        });
        const quickBtn = document.getElementById("quickBtn");
        if (quickBtn) quickBtn.addEventListener("click", async () => {
          try {
            await api(`/projects/${encodeURIComponent(id)}/generate`, { method: "POST", json: {
              quick: true, theme: "Highlights", clip_length: 179, clip_count: 20,
              jump_cuts: document.getElementById("qk_jump").checked,
              sound_hits: document.getElementById("qk_hits").checked,
              emphasis: document.getElementById("qk_emph").checked,
            }});
            toast("The AI is finding every highlight");
            render();
          } catch (err) { toast(err.message); }
        });
        const customBtn = document.getElementById("customBtn");
        if (customBtn) customBtn.addEventListener("click", () => {
          try { localStorage.setItem(`clipper-mode-${id}`, "custom"); } catch (_) { /* private browsing */ }
          lastSig = null;  // force a full redraw, so the settings form replaces the choice
          render();
        });
        document.getElementById("genForm").addEventListener("submit", async (ev) => {
          ev.preventDefault();
          try {
            await api(`/projects/${encodeURIComponent(id)}/generate`, { method: "POST", json: {
              theme: document.getElementById("theme").value,
              library: document.getElementById("library").value,
              clip_length: Number(document.getElementById("clip_length").value),
              clip_count: Number(document.getElementById("clip_count").value),
              mirror: document.getElementById("mirror").checked,
              effects: document.getElementById("effects").checked,
              jump_cuts: document.getElementById("jump_cuts").checked,
              sound_hits: document.getElementById("sound_hits").checked,
              emphasis: document.getElementById("emphasis").checked,
              captions_style: document.getElementById("captions_style").value,
              orientation: document.getElementById("orientation").value,
              resolution: document.getElementById("resolution").value,
              ...readMix("g"),
              intro: document.getElementById("g_intro").checked,
              outro: document.getElementById("g_outro").checked,
              merge_all: document.getElementById("merge_all") ? document.getElementById("merge_all").checked : true,
              logo: readLogo("g"),
            }});
            toast("Generation started");
            render();
          } catch (err) { toast(err.message); }
        });
      }
      const retry = document.getElementById("retryBtn");
      if (retry) retry.addEventListener("click", async () => {
        try { await api(`/projects/${encodeURIComponent(id)}/retry`, { method: "POST" }); render(); }
        catch (err) { toast(err.message); }
      });
      document.getElementById("deleteBtn").addEventListener("click", async () => {
        if (!confirm("Delete this project and its clips? This cannot be undone.")) return;
        try { await api(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" }); location.hash = "#/projects"; }
        catch (err) { toast(err.message); }
      });
      app.querySelectorAll("[data-copy-regen]").forEach((btn) => btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "Writing...";
        try {
          await api(`/clips/${encodeURIComponent(btn.dataset.copyRegen)}/copy/regenerate`, { method: "POST" });
          toast("New version written. Earlier versions are kept.");
          render();
        } catch (err) { toast(err.message); btn.disabled = false; btn.textContent = "Write a new one"; }
      }));
      app.querySelectorAll("[data-copy-select]").forEach((btn) => btn.addEventListener("click", async () => {
        try {
          await api(`/clips/${encodeURIComponent(btn.dataset.copySelect)}/copy/select`, { method: "POST", json: { index: Number(btn.dataset.index) } });
          render();
        } catch (err) { toast(err.message); }
      }));
      app.querySelectorAll("[data-regen]").forEach((btn) => btn.addEventListener("click", async () => {
        const cid = btn.dataset.regen;
        const body = {
          captions_style: document.getElementById(`r_caps_${cid}`).value,
          orientation: document.getElementById(`r_orient_${cid}`).value,
          mirror: document.getElementById(`r_mirror_${cid}`).checked,
          jump_cuts: document.getElementById(`r_jump_${cid}`).checked,
          sound_hits: document.getElementById(`r_hits_${cid}`).checked,
          emphasis: document.getElementById(`r_emph_${cid}`).checked,
          logo: readLogo(`c_${cid}`),
        };
        btn.disabled = true;
        try { await api(`/clips/${encodeURIComponent(cid)}/regenerate`, { method: "POST", json: body }); toast("Clip queued"); render(); }
        catch (err) { toast(err.message); btn.disabled = false; }
      }));
      app.querySelectorAll("[data-prev]").forEach((btn) => btn.addEventListener("click", async () => {
        btn.disabled = true;
        try { await api(`/clips/${encodeURIComponent(btn.dataset.prev)}/previous`, { method: "POST" }); toast("Previous version restored"); render(); }
        catch (err) { toast(err.message); btn.disabled = false; }
      }));
      app.querySelectorAll("[data-clip-logo-pick]").forEach((btn) => btn.addEventListener("click", () => {
        document.getElementById(`clipLogoFile_${btn.dataset.clipLogoPick}`).click();
      }));
      app.querySelectorAll("input[id^='clipLogoFile_']").forEach((inp) => inp.addEventListener("change", async () => {
        const f = inp.files[0];
        if (!f) return;
        const cid = inp.id.replace("clipLogoFile_", "");
        const form = new FormData();
        form.append("file", f);
        try { await api(`/clips/${encodeURIComponent(cid)}/logo`, { method: "POST", body: form }); toast("Logo added to this clip. Press Apply to this clip to make it again."); render(); }
        catch (err) { toast(err.message); }
      }));
      app.querySelectorAll("[data-clip-logo-remove]").forEach((btn) => btn.addEventListener("click", async () => {
        try { await api(`/clips/${encodeURIComponent(btn.dataset.clipLogoRemove)}/logo`, { method: "DELETE" }); toast("Clip logo removed"); render(); }
        catch (err) { toast(err.message); }
      }));
      // Thumbnail options: a fresh set of six frames each time, and a click on one makes it the thumbnail.
      const thumbPage = {};
      const setThumbAt = async (cid, at) => {
        const res = await api(`/clips/${encodeURIComponent(cid)}/thumbnail`, { method: "POST", json: { at } });
        const img = document.getElementById(`thumb_${cid}`);
        if (img) img.src = res.thumb_url + "&v=" + Date.now();
        const input = document.getElementById(`thumb_at_${cid}`);
        if (input) input.value = res.at;
        toast("Thumbnail updated");
      };
      app.querySelectorAll("[data-thumb-more]").forEach((btn) => btn.addEventListener("click", async () => {
        const cid = btn.dataset.thumbMore;
        const page = thumbPage[cid] || 0;
        thumbPage[cid] = page + 1;
        btn.disabled = true;
        try {
          const res = await api(`/clips/${encodeURIComponent(cid)}/thumbnail/options`, { method: "POST", json: { page } });
          const grid = document.getElementById(`thumbopts_${cid}`);
          grid.innerHTML = res.options.map((o) => `
            <figure class="thumb-opt"><img src="${esc(o.url)}" data-at="${o.at}" alt="Frame at ${o.at.toFixed(1)} seconds" loading="lazy">
              <figcaption class="tiny muted">${o.at.toFixed(1)} s</figcaption></figure>`).join("");
          grid.onclick = async (ev) => {
            const img = ev.target.closest("img[data-at]");
            if (!img) return;
            try { await setThumbAt(cid, Number(img.dataset.at)); } catch (err) { toast(err.message); }
          };
        } catch (err) { toast(err.message); }
        btn.disabled = false;
      }));
      app.querySelectorAll("[data-thumb-set]").forEach((btn) => btn.addEventListener("click", async () => {
        const cid = btn.dataset.thumbSet;
        const at = Number(document.getElementById(`thumb_at_${cid}`).value);
        if (!(at >= 0)) { toast("Enter a time in seconds"); return; }
        btn.disabled = true;
        try {
          const res = await api(`/clips/${encodeURIComponent(cid)}/thumbnail`, { method: "POST", json: { at } });
          const img = document.getElementById(`thumb_${cid}`);
          if (img) img.src = res.thumb_url + "&v=" + Date.now();
          toast("Thumbnail updated");
        } catch (err) { toast(err.message); }
        btn.disabled = false;
      }));
      app.querySelectorAll("[data-save-metrics]").forEach((btn) => btn.addEventListener("click", async () => {
        const cid = btn.dataset.saveMetrics;
        const views = document.querySelector(`[data-views="${cid}"]`).value;
        const likes = document.querySelector(`[data-likes="${cid}"]`).value;
        if (views === "") { toast("Enter the number of views"); return; }
        try {
          await api(`/clips/${encodeURIComponent(cid)}/metrics`, { method: "POST", json: { views: Number(views), likes: Number(likes || 0) } });
          toast("Results saved");
        } catch (err) { toast(err.message); }
      }));

      if (active) { if (!pollTimer) pollTimer = setInterval(render, 2500); }
      else { stopPolling(); }
    };
    await render();
  }

  const CAPTION_OPTIONS = [
    ["classic", "Classic"], ["bold", "Bold, yellow"], ["boxed", "Boxed"], ["karaoke", "Karaoke highlight"], ["off", "No captions"],
  ];
  const ORIENTATION_OPTIONS = [
    ["landscape", "Landscape 16:9"], ["vertical", "Vertical 9:16"], ["square", "Square 1:1"],
  ];

  // -- brand logo and mixed clips -----------------------------------------------------------
  // Position is stored as x and y percentages: 0 = left or top edge, 100 = right or bottom edge.
  const LOGO_SPOTS = {
    tl: ["Top left", 3, 3], tc: ["Top centre", 50, 3], tr: ["Top right", 97, 3],
    ml: ["Middle left", 3, 50], mc: ["Centre", 50, 50], mr: ["Middle right", 97, 50],
    bl: ["Bottom left", 3, 97], bc: ["Bottom centre", 50, 97], br: ["Bottom right", 97, 97],
  };
  const FRAME_ASPECT = { landscape: 16 / 9, vertical: 9 / 16, square: 1 };
  // The logo is keyed by its upload time. A new upload gives a new address, so no copy from
  // an earlier upload (in memory, in the browser cache, or on a server cache) can be shown.
  let logoShown = { version: null, url: null };

  async function logoImageUrl(info) {
    const version = (info && info.uploaded_at) || "";
    if (logoShown.url && logoShown.version === version) return logoShown.url;
    const headers = session.token ? { Authorization: "Bearer " + session.token } : {};
    const res = await fetch(`/api/logo/image?v=${encodeURIComponent(version)}`,
      { headers, credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return null;
    const url = URL.createObjectURL(await res.blob());
    if (logoShown.url) URL.revokeObjectURL(logoShown.url);
    logoShown = { version, url };
    return url;
  }

  // The logo controls with a live preview of the frame. p keeps element ids unique on each page.
  // orientFrom is a selector for the orientation select, so the preview follows the chosen shape.
  function logoBlock(p, cfg, logoInfo, orientFrom) {
    const c = Object.assign({ enabled: false, opacity: 80, size: 15, x: 97, y: 3 }, cfg || {});
    const spots = Object.entries(LOGO_SPOTS).map(([key, [name]]) =>
      `<button type="button" class="secondary sm" data-spot="${key}" data-prefix="${p}">${name}</button>`).join("");
    const slider = (key, label, lo, hi, value, unit) => `
      <div class="range-row"><label for="${p}_${key}">${label} <output id="${p}_${key}o">${value}${unit}</output></label>
        <input type="range" id="${p}_${key}" min="${lo}" max="${hi}" step="1" value="${value}"></div>`;
    return `
      <div class="logo-block">
        <div class="row" style="justify-content:space-between">
          <h3>Brand logo</h3>
          <label class="check"><input type="checkbox" id="${p}_on" ${c.enabled ? "checked" : ""} ${logoInfo ? "" : "disabled"}> Add my logo to the clips</label>
        </div>
        ${logoInfo ? "" : `<p class="field-hint">No logo yet. Upload one under Brand logo on the Setup page.</p>`}
        <div class="logo-grid">
          <div class="logo-stage" id="${p}_stage" ${orientFrom ? `data-orient-from="${esc(orientFrom)}"` : ""} style="aspect-ratio:${FRAME_ASPECT.landscape}">
            <div class="logo-mark" id="${p}_mark">${logoInfo ? `<img id="${p}_img" alt="Your logo">` : "Logo"}</div>
          </div>
          <div class="stack" style="margin-top:0">
            <div class="pos-grid">${spots}</div>
            ${slider("x", "Left to right", 0, 100, c.x, "%")}
            ${slider("y", "Top to bottom", 0, 100, c.y, "%")}
            ${slider("size", "Size (share of width)", 5, 50, c.size, "%")}
            ${slider("opacity", "Opacity", 10, 100, c.opacity, "%")}
          </div>
        </div>
      </div>`;
  }

  function readLogo(p) {
    return {
      enabled: document.getElementById(p + "_on").checked,
      opacity: Number(document.getElementById(p + "_opacity").value),
      size: Number(document.getElementById(p + "_size").value),
      x: Number(document.getElementById(p + "_x").value),
      y: Number(document.getElementById(p + "_y").value),
    };
  }

  function paintLogo(p) {
    const stage = document.getElementById(p + "_stage");
    const mark = document.getElementById(p + "_mark");
    if (!stage || !mark || !document.getElementById(p + "_xo")) return;
    const get = (key) => Number(document.getElementById(p + "_" + key).value);
    const from = stage.dataset.orientFrom ? document.querySelector(stage.dataset.orientFrom) : null;
    const aspect = FRAME_ASPECT[from ? from.value : "landscape"] || FRAME_ASPECT.landscape;
    stage.style.aspectRatio = String(aspect);
    ["x", "y", "size", "opacity"].forEach((key) => { document.getElementById(`${p}_${key}o`).textContent = get(key) + "%"; });
    const x = get("x"), y = get("y"), size = get("size");
    const img = document.getElementById(p + "_img");
    // The logo's height as a share of the frame height, from the image's own proportions.
    const ratio = img && img.dataset.ratio ? Number(img.dataset.ratio) : 0.5;
    const heightPct = size * aspect * ratio;
    mark.style.width = size + "%";
    mark.style.height = img ? "auto" : heightPct + "%";
    mark.style.left = ((100 - size) * x / 100) + "%";
    mark.style.top = ((100 - heightPct) * y / 100) + "%";
    mark.style.opacity = String(get("opacity") / 100);
  }

  async function wireLogo(p, logoInfo) {
    const repaint = () => paintLogo(p);
    ["x", "y", "size", "opacity"].forEach((key) => document.getElementById(`${p}_${key}`).addEventListener("input", repaint));
    app.querySelectorAll(`[data-spot][data-prefix="${p}"]`).forEach((btn) => btn.addEventListener("click", () => {
      const [, x, y] = LOGO_SPOTS[btn.dataset.spot];
      document.getElementById(`${p}_x`).value = x;
      document.getElementById(`${p}_y`).value = y;
      repaint();
    }));
    const from = document.getElementById(p + "_stage").dataset.orientFrom;
    const orient = from ? document.querySelector(from) : null;
    if (orient) orient.addEventListener("change", repaint);
    if (logoInfo) {
      const img = document.getElementById(p + "_img");
      img.addEventListener("load", () => { img.dataset.ratio = img.naturalHeight / img.naturalWidth; repaint(); });
      const url = await logoImageUrl(logoInfo);
      if (url && document.getElementById(p + "_img")) document.getElementById(p + "_img").src = url;
    }
    repaint();
  }

  // Single moments (the normal clips) or mixed highlights (several moments joined per clip).
  // Single moments, or mixed highlights where each clip gets a random number of moments from
  // the fewest to the most. Equal values give a fixed count.
  function mixBlock(p, most, fewest) {
    const mixing = Number(most) > 1;
    const hi = mixing ? Number(most) : 4;
    const lo = mixing ? Number(fewest || most) : 2;
    return `
      <div><label for="${p}_mode">Clip style</label><select id="${p}_mode">
        <option value="single" ${mixing ? "" : "selected"}>Single moments</option>
        <option value="mix" ${mixing ? "selected" : ""}>Mixed highlights</option></select></div>
      <div id="${p}_permwrap" ${mixing ? "" : "hidden"}>
        <div class="field-grid" style="gap:12px">
          <div><label for="${p}_min">Fewest moments</label><input type="number" id="${p}_min" min="2" max="6" step="1" value="${lo}"></div>
          <div><label for="${p}_per">Most moments</label><input type="number" id="${p}_per" min="2" max="6" step="1" value="${hi}"></div>
        </div>
        <p class="field-hint">Each clip gets a random number of moments between the fewest and the most. Set both to the same number for a fixed count. Sound effects and B-roll are added to single-moment clips only.</p></div>`;
  }

  function wireMix(p) {
    const mode = document.getElementById(p + "_mode");
    const sync = () => { document.getElementById(p + "_permwrap").hidden = mode.value !== "mix"; };
    mode.addEventListener("change", sync);
    sync();
  }

  // Checked here as well as on the server, so a zero or an impossible range is explained at once.
  function readMix(p) {
    if (document.getElementById(p + "_mode").value !== "mix") return { moments_per_clip: 1, moments_min: 1 };
    const most = Number(document.getElementById(p + "_per").value);
    const fewest = Number(document.getElementById(p + "_min").value);
    if (!Number.isInteger(most) || most < 2 || most > 6) throw new Error("Most moments must be a whole number from 2 to 6");
    if (!Number.isInteger(fewest) || fewest < 2 || fewest > 6) throw new Error("Fewest moments must be a whole number from 2 to 6");
    if (fewest > most) throw new Error("Fewest moments cannot be more than most moments");
    return { moments_per_clip: most, moments_min: fewest };
  }

  // Intro and outro tick boxes. A box is only usable once the matching video is uploaded.
  function bumperChecks(p, cfg, branding) {
    const box = (kind, label) => {
      const have = !!(branding && branding[kind]);
      return `<label class="check"><input type="checkbox" id="${p}_${kind}" ${cfg[kind] && have ? "checked" : ""} ${have ? "" : "disabled"}> ${label}${have ? "" : ` <span class="small muted">(upload in Setup)</span>`}</label>`;
    };
    return `<div class="toggle-row">${box("intro", "Add intro")}${box("outro", "Add outro")}</div>`;
  }

  function optionList(options, selected) {
    return options.map(([val, label]) => `<option value="${esc(val)}" ${val === selected ? "selected" : ""}>${esc(label)}</option>`).join("");
  }

  // -- watermark covers ---------------------------------------------------------------------
  // Boxes drawn over one frame of the uploaded video. The server smooths them out before the
  // clips are cut. Positions are stored as percentages of the frame, so they match any resolution.
  function wireCovers(projectId, project) {
    const wrap = document.getElementById("coverWrap");
    const img = document.getElementById("coverImg");
    const boxes = document.getElementById("coverBoxes");
    const at = document.getElementById("coverAt");
    if (!wrap) return;
    let areas = ((project.extras && project.extras.covers) || []).map((a) => ({ ...a }));
    let drag = null;

    const draw = (temp) => {
      const list = temp ? [...areas, temp] : areas;
      boxes.innerHTML = list.map((a, i) => {
        const isTemp = !!temp && i === list.length - 1;
        return `<div class="cover-box${isTemp ? " temp" : ""}" style="left:${a.x}%;top:${a.y}%;width:${a.w}%;height:${a.h}%">${isTemp ? "" : `<button type="button" class="cover-x" data-cover-del="${i}" aria-label="Remove this box">×</button>`}</div>`;
      }).join("");
    };
    const load = async () => {
      const headers = session.token ? { Authorization: "Bearer " + session.token } : {};
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/frame?at=${Number(at.value) / 100}`,
          { headers, credentials: "same-origin", cache: "no-store" });
        if (!res.ok) throw new Error("no frame");
        const old = img.src;
        img.src = URL.createObjectURL(await res.blob());
        if (old.startsWith("blob:")) URL.revokeObjectURL(old);
      } catch (_) { toast("Could not read a frame from the video"); }
    };
    const point = (ev) => {
      const r = img.getBoundingClientRect();
      return {
        x: Math.min(100, Math.max(0, (ev.clientX - r.left) / r.width * 100)),
        y: Math.min(100, Math.max(0, (ev.clientY - r.top) / r.height * 100)),
      };
    };
    const boxFrom = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
    wrap.addEventListener("pointerdown", (ev) => {
      if (ev.target.closest(".cover-x") || !img.src) return;
      drag = point(ev);
      wrap.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    wrap.addEventListener("pointermove", (ev) => { if (drag) draw(boxFrom(drag, point(ev))); });
    const finish = (ev, cancelled) => {
      if (!drag) return;
      const box = boxFrom(drag, point(ev));
      drag = null;
      if (!cancelled && box.w >= 1 && box.h >= 1 && areas.length < 10) areas.push(box);
      draw();
    };
    wrap.addEventListener("pointerup", (ev) => finish(ev, false));
    wrap.addEventListener("pointercancel", (ev) => finish(ev, true));
    boxes.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-cover-del]");
      if (!btn) return;
      areas.splice(Number(btn.dataset.coverDel), 1);
      draw();
    });
    at.addEventListener("change", load);
    document.getElementById("coverClear").addEventListener("click", () => { areas = []; draw(); });
    document.getElementById("coverSave").addEventListener("click", async () => {
      try {
        const res = await api(`/projects/${encodeURIComponent(projectId)}/covers`, { method: "PUT", json: { areas } });
        areas = res.covers;
        draw();
        toast("Covers saved. Regenerate the clips to apply them.");
      } catch (err) { toast(err.message); }
    });
    draw();
    load();
  }

  // -- libraries: your own library of effects, and access to other people's ---------------------
  let libPick = null;
  const KIND_LABEL = { sound: "Sound effect", broll: "B-roll video" };

  async function viewLibraries() {
    const token = routeId;
    setNav("libraries");
    stopPolling();
    const ov = await api("/libraries");
    if (token !== routeId) return;
    const lib = ov.libraries.find((l) => l.id === libPick) || ov.libraries[0];
    libPick = lib.id;
    const eff = await api(`/libraries/${encodeURIComponent(lib.id)}/effects`);
    if (token !== routeId) return;

    const byTheme = {};
    eff.effects.forEach((e) => { (byTheme[e.theme] = byTheme[e.theme] || []).push(e); });
    const groups = Object.entries(byTheme).map(([theme, list]) => `
      <h3>${esc(theme)}</h3>
      <ul class="lib-effects">${list.map((e) => `<li><span>${esc(e.name)}</span> <span class="tag">${esc(KIND_LABEL[e.kind] || e.kind)}</span>
        ${e.duration ? `<span class="tiny muted">${e.duration.toFixed(1)} s</span>` : ""}
        ${eff.can_edit ? `<button class="danger secondary sm" data-fx-del="${esc(e.id)}">${icon("trash")} Remove</button>` : ""}</li>`).join("")}</ul>`).join("");

    const addForm = eff.can_edit ? `
      <form id="addFx" class="stack">
        <div class="field-grid">
          <div><label for="fxTheme">Theme</label><input id="fxTheme" placeholder="Funny" maxlength="40" required></div>
          <div><label for="fxKind">Kind</label><select id="fxKind"><option value="sound">Sound effect</option><option value="broll">B-roll video</option></select></div>
        </div>
        <div><label for="fxFile">File</label><input id="fxFile" type="file" accept=".wav,.mp3,.ogg,.m4a,.aac,.flac,.mp4,.mov,.webm,.mkv" required></div>
        <div class="row"><button type="submit">${icon("upload")} Add to this library</button></div>
      </form>` : "";

    const incoming = ov.incoming.length
      ? ov.incoming.map((r) => `<li><strong>${esc(r.email)}</strong> wants to use <em>${esc(r.library)}</em>
          <div class="row"><button class="sm" data-grant="${esc(r.library_id)}" data-user="${esc(r.user_id)}" data-on="1">${icon("check")} Grant</button>
          <button class="danger secondary sm" data-grant="${esc(r.library_id)}" data-user="${esc(r.user_id)}" data-on="0">Refuse</button></div></li>`).join("")
      : `<li class="muted">No requests waiting.</li>`;
    const grants = ov.grants.length
      ? ov.grants.map((g) => `<li>${esc(g.email)} can use a library you own
          <button class="danger secondary sm" data-grant="${esc(g.library_id)}" data-user="${esc(g.user_id)}" data-on="0">Revoke</button></li>`).join("")
      : `<li class="muted">Nobody has access yet.</li>`;
    const outgoing = ov.outgoing.length
      ? ov.outgoing.map((o) => `<li>Requested <em>${esc(o.library)}</em>. Waiting for the owner.</li>`).join("")
      : `<li class="muted">No pending requests.</li>`;

    setPage(`
      <div class="page-head"><div><span class="eyebrow">Effects</span><h1>Libraries</h1>
        <p>Your own library holds the sounds and B-roll your clips can use. Another library is shared only when its owner grants access.</p></div></div>
      <div class="split">
        <section class="card stack">
          <h2>Libraries you can use</h2>
          <ul class="lib-list">${ov.libraries.map((l) => `<li><button class="secondary sm ${l.id === lib.id ? "on" : ""}" data-lib="${esc(l.id)}">${esc(l.name)}</button>
            <span class="tag">${l.mine ? "Yours" : esc(l.label)}</span>${l.can_edit ? ` <span class="tag accent">You can edit</span>` : ""}</li>`).join("")}</ul>
          <h3>Ask for access</h3>
          <form id="reqForm" class="stack">
            <div><label for="reqEmail">Email of the user whose library you want</label><input id="reqEmail" type="email" placeholder="name@example.com"></div>
            <div class="row"><button type="submit">Request access</button></div>
          </form>
          <ul class="lib-list">${outgoing}</ul>
        </section>
        <div class="stack">
          <section class="card stack">
            <h2>${esc(lib.name)}</h2>
            <p class="small muted">${eff.effects.length} ${eff.effects.length === 1 ? "effect" : "effects"}. ${lib.is_platform ? "The original library." : (lib.mine ? "Only you can change this library." : "Shared with you. You can use it, but not change it.")}</p>
            ${addForm}
            ${groups || `<p class="muted">No effects yet.</p>`}
          </section>
          <section class="card stack">
            <h2>Requests for your libraries</h2>
            <ul class="lib-list">${incoming}</ul>
            <h3>Who can use your libraries</h3>
            <ul class="lib-list">${grants}</ul>
          </section>
        </div>
      </div>`);

    app.querySelectorAll("[data-lib]").forEach((btn) => btn.addEventListener("click", () => { libPick = btn.dataset.lib; viewLibraries(); }));
    document.getElementById("reqForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const email = document.getElementById("reqEmail").value.trim();
      try { await api("/libraries/request", { method: "POST", json: { email } }); toast("Request sent"); viewLibraries(); }
      catch (err) { toast(err.message); }
    });
    if (eff.can_edit) {
      document.getElementById("addFx").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const f = document.getElementById("fxFile").files[0];
        const form = new FormData();
        form.append("theme", document.getElementById("fxTheme").value.trim());
        form.append("kind", document.getElementById("fxKind").value);
        form.append("file", f);
        try { await api(`/libraries/${encodeURIComponent(lib.id)}/effects`, { method: "POST", body: form }); toast("Added to the library"); viewLibraries(); }
        catch (err) { toast(err.message); }
      });
      app.querySelectorAll("[data-fx-del]").forEach((btn) => btn.addEventListener("click", async () => {
        if (!confirm("Remove this effect from the library?")) return;
        try { await api(`/libraries/${encodeURIComponent(lib.id)}/effects/${encodeURIComponent(btn.dataset.fxDel)}`, { method: "DELETE" }); viewLibraries(); }
        catch (err) { toast(err.message); }
      }));
    }
    app.querySelectorAll("[data-grant]").forEach((btn) => btn.addEventListener("click", async () => {
      try {
        await api(`/libraries/${encodeURIComponent(btn.dataset.grant)}/access/${encodeURIComponent(btn.dataset.user)}`,
          { method: "PUT", json: { grant: btn.dataset.on === "1" } });
        viewLibraries();
      } catch (err) { toast(err.message); }
    }));
  }

  // -- batches ---------------------------------------------------------------------------------
  async function viewBatches() {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("batches");
    stopPolling();
    const data = await api("/batches");
    setPage(`
      <div class="page-head"><div><span class="eyebrow">Many videos</span><h1>Batches</h1>
        <p>Apply one set of clip settings to many videos. Each video starts as soon as its transcript is ready.</p></div></div>
      <form id="batchForm" class="card row" style="margin-bottom:18px">
        <input id="batchName" placeholder="Batch name, for example: Season 2 episodes" maxlength="120" style="flex:1;min-width:240px">
        <button type="submit">${icon("plus")} Create batch</button>
      </form>
      ${data.batches.length ? `<div class="grid">${data.batches.map((b) => `
        <a class="card card-link batch-card" href="#/batch/${esc(b.id)}">
          <div class="card-head"><div class="row" style="gap:12px"><div class="bubble">${icon("stack")}</div>
            <div><h3>${esc(b.name)}</h3><div class="desc small muted">${b.projects} videos · ${b.settings ? "settings saved" : "no settings yet"}</div></div></div></div>
          <div class="row" style="gap:6px">${Object.entries(b.status_counts).map(([k, v]) => `<span class="badge ${(STATUS[k] || [])[1] || ""}">${esc((STATUS[k] || [k])[0])}: ${v}</span>`).join("") || `<span class="muted small">Empty</span>`}</div>
        </a>`).join("")}</div>` : emptyState("stack", "No batches yet", "Create a batch when you have several videos to process with the same settings.")}`);
    if (token !== routeId) return;
    document.getElementById("batchForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const b = await api("/batches", { method: "POST", json: { name: document.getElementById("batchName").value } });
        location.hash = "#/batch/" + b.id;
      } catch (err) { toast(err.message); }
    });
  }

  async function viewBatch(id) {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("batches");
    stopPolling();
    const [batch, s, themes, logoRes, brandRes] = await Promise.all([
      api("/batches/" + encodeURIComponent(id)), api("/settings"), api("/themes"), api("/logo"), api("/branding"),
    ]);
    if (token !== routeId) return;
    const cur = batch.settings || {};
    const v = s.values;
    const batchLogo = cur.logo || {
      enabled: v.default_logo_on, opacity: v.default_logo_opacity, size: v.default_logo_size,
      x: v.default_logo_x, y: v.default_logo_y,
    };
    const items = batchRows(batch.items);

    setPage(`
      <div class="page-head"><div><span class="eyebrow">Batch</span><h1>${esc(batch.name)}</h1>
        <p>${batch.projects} videos in this batch.</p></div>
        <div class="page-actions"><button class="danger secondary" id="deleteBatchBtn">${icon("trash")} Delete batch</button></div></div>
      <div class="split">
        <section class="card stack">
          <div class="card-head"><div class="row"><div class="bubble">${icon("upload")}</div><div><h2>Add videos</h2><div class="desc">Upload files or paste links.</div></div></div></div>
          <div class="dropzone" id="dropBatch">${icon("upload", "i-lg")}<div class="title">Drop videos here</div><div class="field-hint">or click to choose several</div>
            <div class="file" data-file-name></div><input id="b_files" type="file" multiple accept=".mp4,.mov,.webm,.mkv,video/*"></div>
          <div><label for="b_links">Or paste links, one per line</label><textarea id="b_links" rows="3" placeholder="https://example.com/video1.mp4"></textarea></div>
          <div class="row"><button id="addBtn">Add to batch</button><span id="addStatus" class="small muted"></span></div>
        </section>
        <details class="card fold" open>
          <summary class="card-head fold-head"><div class="row"><div class="bubble">${icon("sliders")}</div><div><h2>Settings for every video</h2><div class="desc">Saved for this batch and applied to each video.</div></div></div></summary>
      <form id="batchSettingsForm" class="stack">
          <div class="field-grid">
            <div><label for="bs_theme">Theme</label><select id="bs_theme">${themes.themes.map((t) => `<option ${t === (cur.theme || v.default_theme) ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
            <div><label for="bs_len">Clip length (seconds)</label><input id="bs_len" type="number" min="1" value="${esc(cur.clip_length || v.default_clip_length)}" required></div>
            <div><label for="bs_count">Clips per video</label><input id="bs_count" type="number" min="1" max="20" value="${esc(cur.clip_count || v.default_clip_count)}" required></div>
            <div><label for="bs_orient">Orientation</label><select id="bs_orient">${optionList(ORIENTATION_OPTIONS, cur.orientation || v.default_orientation)}</select></div>
            <div><label for="bs_res">Resolution</label><select id="bs_res">
              <option value="1080p" ${(cur.resolution || v.default_resolution) === "1080p" ? "selected" : ""}>1080p</option>
              <option value="720p" ${(cur.resolution || v.default_resolution) === "720p" ? "selected" : ""}>720p</option></select></div>
            <div><label for="bs_caps">Captions</label><select id="bs_caps">${optionList(CAPTION_OPTIONS, cur.captions_style || v.default_captions_style)}</select></div>
            ${mixBlock("bs", cur.moments_per_clip || v.default_moments_per_clip, cur.moments_min || v.default_moments_min)}
          </div>
          <div class="toggle-row">
            <label class="check"><input id="bs_mirror" type="checkbox" ${cur.mirror ? "checked" : ""}> Mirror the video</label>
            <label class="check"><input id="bs_effects" type="checkbox" ${cur.effects === false ? "" : "checked"}> Add sound effects and B-roll</label>
          </div>
          ${logoBlock("bs", batchLogo, logoRes.logo, "#bs_orient")}
          ${bumperChecks("bs", { intro: cur.intro === undefined ? v.default_intro_on : cur.intro, outro: cur.outro === undefined ? v.default_outro_on : cur.outro }, brandRes.branding)}
          <div class="row"><button type="submit">${icon("sparkle")} Save and generate for ready videos</button></div>
          <p class="small muted">Videos still transcribing start as soon as they are ready.</p>
        </form></details>
      </div>
      <section class="card" style="margin-top:18px">
        <div class="card-head"><h2>Videos</h2></div>
        <div class="table-wrap"><table><thead><tr><th>Video</th><th>Status</th><th>Detail</th></tr></thead>
          <tbody id="batchItems">${items}</tbody></table></div>
      </section>`);

    wireDropzone(document.getElementById("dropBatch"));
    document.getElementById("addBtn").addEventListener("click", async () => {
      const files = Array.from(document.getElementById("b_files").files);
      const links = document.getElementById("b_links").value.split("\n").map((l) => l.trim()).filter(Boolean);
      if (!files.length && !links.length) { toast("Choose files or paste links."); return; }
      const status = document.getElementById("addStatus");
      let added = 0;
      for (const file of files) {
        status.textContent = `Uploading ${added + 1} of ${files.length + links.length}...`;
        const form = new FormData();
        form.append("file", file); form.append("batch_id", id); form.append("title", file.name.replace(/\.[^.]+$/, ""));
        try { await api("/projects", { method: "POST", body: form }); added++; } catch (err) { toast(err.message); }
      }
      for (const link of links) {
        const form = new FormData();
        form.append("url", link); form.append("batch_id", id);
        try { await api("/projects", { method: "POST", body: form }); added++; } catch (err) { toast(err.message); }
      }
      status.textContent = `${added} added.`;
      viewBatch(id);
    });

    wireMix("bs");
    wireLogo("bs", logoRes.logo);
    document.getElementById("batchSettingsForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const r = await api(`/batches/${encodeURIComponent(id)}/settings`, { method: "PUT", json: {
          theme: document.getElementById("bs_theme").value,
          clip_length: Number(document.getElementById("bs_len").value),
          clip_count: Number(document.getElementById("bs_count").value),
          orientation: document.getElementById("bs_orient").value,
          resolution: document.getElementById("bs_res").value,
          captions_style: document.getElementById("bs_caps").value,
          mirror: document.getElementById("bs_mirror").checked,
          effects: document.getElementById("bs_effects").checked,
          ...readMix("bs"),
          intro: document.getElementById("bs_intro").checked,
          outro: document.getElementById("bs_outro").checked,
          logo: readLogo("bs"),
        }});
        toast(`Started for ${r.applied} videos${r.waiting ? `, ${r.waiting} will start when ready` : ""}${r.errors.length ? `. ${r.errors.length} could not start: ${r.errors[0]}` : ""}`);
        viewBatch(id);
      } catch (err) { toast(err.message); }
    });

    document.getElementById("deleteBatchBtn").addEventListener("click", async () => {
      if (!confirm("Delete this batch? Its videos stay in your projects.")) return;
      try { await api(`/batches/${encodeURIComponent(id)}`, { method: "DELETE" }); location.hash = "#/batches"; }
      catch (err) { toast(err.message); }
    });

    // While videos work, only the table is refreshed, so the forms above keep what was typed.
    if ((batch.items || []).some((p) => ACTIVE.includes(p.status))) {
      pollTimer = setInterval(async () => {
        try {
          const fresh = await api("/batches/" + encodeURIComponent(id));
          if (token !== routeId) return;
          const body = document.getElementById("batchItems");
          if (body) body.innerHTML = batchRows(fresh.items);
          if (!(fresh.items || []).some((p) => ACTIVE.includes(p.status))) stopPolling();
        } catch (_) { /* keep the page; the next refresh tries again */ }
      }, 4000);
    }
  }

  function batchRows(items) {
    const rows = (items || []).map((p) => `
      <tr><td><a href="#/project/${esc(p.id)}"><strong>${esc(p.title)}</strong></a></td><td>${statusBadge(p.status)}</td>
      <td class="small muted">${esc(p.status_message || "")}</td></tr>`).join("");
    return rows || "<tr><td colspan='3' class='muted'>No videos yet.</td></tr>";
  }

  // -- analytics -------------------------------------------------------------------------------
  async function viewAnalytics() {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("analytics");
    stopPolling();
    const a = await api("/analytics");
    const row = (label, stats) => `<tr><td>${esc(label)}</td><td class="mono">${stats.clips}</td>
      <td class="mono">${stats.avg_views == null ? "-" : esc(stats.avg_views)}</td><td class="mono">${stats.avg_likes == null ? "-" : esc(stats.avg_likes)}</td></tr>`;
    if (token !== routeId) return;
    const block = (title, map) => `
      <section class="card"><div class="card-head"><h2>${esc(title)}</h2></div>
        <div class="table-wrap"><table><thead><tr><th>Group</th><th>Clips</th><th>Avg views</th><th>Avg likes</th></tr></thead>
        <tbody>${Object.entries(map).map(([k, v]) => row(k, v)).join("")}</tbody></table></div></section>`;

    setPage(`
      <div class="page-head"><div><span class="eyebrow">Performance</span><h1>Analytics</h1>
        <p>Enter views and likes on each clip, on its project page. The averages show which kinds of clips do best.</p></div></div>
      <div class="stats">
        <div class="card stat"><div class="label">Clips with results</div><div class="value">${a.clips_with_metrics} <span class="muted" style="font-size:1rem">of ${a.clips_total}</span></div></div>
        <div class="card stat"><div class="label">Average views</div><div class="value">${a.overall.avg_views == null ? "-" : esc(a.overall.avg_views)}</div></div>
      </div>
      ${a.clips_with_metrics ? `<div class="split-wide">
        <div class="stack">
          ${block("By score", a.by_score)}${block("By length", a.by_length)}
        </div>
        <div class="stack">
          ${block("By theme", a.by_theme)}
          ${block("With or without effects", { "With effects": a.with_effects, "Without effects": a.without_effects })}
          <section class="card"><div class="card-head"><h2>Top clips</h2></div>
            <ol style="margin:0;padding-left:20px">${a.top_clips.map((c) => `<li style="margin-bottom:12px"><strong>${esc(c.views)} views</strong> · ${esc(c.likes || 0)} likes · score ${c.score == null ? "-" : c.score.toFixed(2)}<div class="small muted">${esc(c.title)} — ${esc(c.reason || "")}</div></li>`).join("")}</ol>
          </section>
        </div></div>`
        : emptyState("chart", "No results yet", "Add views to a few clips on their project pages to see what works.")}`);
  }

  // -- effect library (admin) ---------------------------------------------------------------------
  async function viewLibrary() {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("library");
    stopPolling();
    const data = await api("/effects");
    const themes = data.themes;
    if (token !== routeId) return;
    if (!libSelected || !themes.some((t) => t.folder === libSelected)) libSelected = themes[0] ? themes[0].folder : null;
    const sel = themes.find((t) => t.folder === libSelected);
    const swatches = ["", "s2", "s3", "s4"];

    setPage(`
      <div class="page-head"><div><span class="eyebrow">Admin</span><h1>Effect library</h1>
        <p>Sound effects and B-roll that clips can use. Add files here, and each one's licence and source is saved with it.</p></div>
        <div class="page-actions"><button class="secondary" id="rescanBtn">${icon("refresh")} Rescan library</button></div></div>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(230px,1fr));margin-bottom:22px">
        ${themes.map((t, i) => `
          <div class="card theme-card ${t.folder === libSelected ? "selected" : ""}" role="button" tabindex="0" data-theme-pick="${esc(t.folder)}">
            <div class="swatch ${swatches[i % swatches.length]}"></div>
            <div class="row between"><h3>${esc(t.name)}</h3><span class="tag">${t.count} files</span></div>
            <div class="small muted" style="margin-top:4px">${t.effects.filter((e) => e.kind === "sound").length} sounds · ${t.effects.filter((e) => e.kind === "broll").length} B-roll</div>
          </div>`).join("")}
        <form id="newThemeForm" class="card stack" style="border-style:dashed">
          <div class="row" style="gap:10px"><div class="bubble">${icon("plus")}</div><h3>New theme</h3></div>
          <div><label for="th_name">Name</label><input id="th_name" maxlength="60" placeholder="For example: Laughter"></div>
          <div><label for="th_desc">Short description</label><input id="th_desc" maxlength="300" placeholder="What is this theme for?"></div>
          <div><button type="submit" class="secondary">Create theme</button></div>
        </form>
      </div>
      ${sel ? `
      <div class="split">
        <section class="card stack">
          <div class="card-head"><div><h2>${esc(sel.name)}</h2><div class="desc">${sel.count} files in this theme</div></div>
            <button class="danger secondary sm" id="delTheme">${icon("trash")} Delete theme</button></div>
          ${sel.effects.length ? `<div>${sel.effects.map((e) => `
            <div class="effect-row">
              <div class="kind-ico ${e.kind === "broll" ? "broll" : ""}">${icon(e.kind === "broll" ? "film" : "music")}</div>
              <div style="min-width:0">
                <div class="effect-name">${esc(e.file.split("/").slice(-1)[0])}</div>
                <div class="effect-tags">${(e.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
                  ${e.license ? `<span class="tag accent">${esc(e.license)}</span>` : ""}</div>
                <div style="margin-top:8px">${e.kind === "broll"
                  ? `<video controls preload="none" src="${esc(e.url)}"></video>`
                  : `<audio controls preload="none" src="${esc(e.url)}"></audio>`}</div>
              </div>
              <button class="ghost icon-only" data-del-effect="${esc(e.file)}" aria-label="Remove ${esc(e.file)}">${icon("trash")}</button>
            </div>`).join("")}</div>`
            : `<p class="muted">No files yet. Add one with the form on the right.</p>`}
        </section>
        <form id="addEffectForm" class="card stack">
          <div class="row" style="gap:10px"><div class="bubble">${icon("upload")}</div><div><h2>Add to ${esc(sel.name)}</h2><div class="desc">Sound or short B-roll clip.</div></div></div>
          <div class="dropzone" id="dropEffect">${icon("upload", "i-lg")}<div class="title">Drop a file here</div>
            <div class="field-hint">WAV, MP3, OGG, M4A for sounds · MP4, WEBM, MOV for B-roll</div>
            <div class="file" data-file-name></div><input id="ef_file" type="file" accept="audio/*,video/*,.wav,.mp3,.ogg,.m4a,.flac,.mp4,.webm,.mov"></div>
          <div class="field-grid">
            <div><label for="ef_kind">Type</label><select id="ef_kind"><option value="sound">Sound effect</option><option value="broll">B-roll (video)</option></select></div>
            <div><label for="ef_name">Name</label><input id="ef_name" maxlength="60" placeholder="For example: big laugh"></div>
          </div>
          <div><label for="ef_tags">Tags</label><input id="ef_tags" placeholder="laugh, loud, reaction (comma separated)"><p class="field-hint">The AI model uses these to choose effects.</p></div>
          <div class="field-grid">
            <div><label for="ef_license">Licence</label><input id="ef_license" placeholder="CC0-1.0, CC BY 4.0, Owned..."></div>
            <div><label for="ef_source">Source or author</label><input id="ef_source" placeholder="Where it came from"></div>
          </div>
          <label class="check"><input id="ef_speech" type="checkbox"> The file contains speech (it will be transcribed once and used as context)</label>
          <div class="row"><button type="submit" id="efBtn">${icon("upload")} Add effect</button><span class="small muted" id="efStatus"></span></div>
        </form>
      </div>` : emptyState("layers", "No themes yet", "Create a theme to start adding sounds and B-roll.")}
      <div class="card" style="margin-top:18px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div class="row" style="gap:12px"><div class="bubble">${icon("shieldCheck")}</div><div><strong>Licences</strong><div class="small muted">Only add files you have the right to use commercially, and record the licence each time.</div></div></div>
        <span class="small muted" id="libResult"></span>
      </div>`);

    if (sel) wireDropzone(document.getElementById("dropEffect"));
    document.querySelectorAll("[data-theme-pick]").forEach((b) => b.addEventListener("click", () => {
      libSelected = b.dataset.themePick;
      viewLibrary();
    }));
    document.getElementById("newThemeForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const t = await api("/admin/themes", { method: "POST", json: {
          name: document.getElementById("th_name").value, description: document.getElementById("th_desc").value } });
        libSelected = t.folder;
        toast(`Theme "${t.name}" created`);
        viewLibrary();
      } catch (err) { toast(err.message); }
    });
    document.getElementById("rescanBtn").addEventListener("click", async () => {
      try {
        const r = await api("/effects/rescan", { method: "POST" });
        document.getElementById("libResult").textContent = `Scanned ${r.themes} themes and ${r.effects} effects.`;
        toast("Library rescanned");
        viewLibrary();
      } catch (err) { toast(err.message); }
    });
    if (sel) {
      document.getElementById("delTheme").addEventListener("click", async () => {
        if (!confirm(`Delete the theme "${sel.name}" and all its files? Projects that used it keep their clips.`)) return;
        try { await api(`/admin/themes/${encodeURIComponent(sel.folder)}`, { method: "DELETE" }); libSelected = null; viewLibrary(); }
        catch (err) { toast(err.message); }
      });
      app.querySelectorAll("[data-del-effect]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("Remove this file from the library?")) return;
        try {
          await api(`/admin/themes/${encodeURIComponent(sel.folder)}/effects?file=${encodeURIComponent(b.dataset.delEffect)}`, { method: "DELETE" });
          viewLibrary();
        } catch (err) { toast(err.message); }
      }));
      document.getElementById("addEffectForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const file = document.getElementById("ef_file").files[0];
        if (!file) { toast("Choose a file first"); return; }
        const form = new FormData();
        form.append("file", file);
        form.append("kind", document.getElementById("ef_kind").value);
        form.append("name", document.getElementById("ef_name").value);
        form.append("tags", document.getElementById("ef_tags").value);
        form.append("license", document.getElementById("ef_license").value);
        form.append("source", document.getElementById("ef_source").value);
        form.append("speech", document.getElementById("ef_speech").checked ? "true" : "false");
        const status = document.getElementById("efStatus");
        document.getElementById("efBtn").disabled = true;
        status.textContent = "Uploading and checking the file...";
        try {
          await api(`/admin/themes/${encodeURIComponent(sel.folder)}/effects`, { method: "POST", body: form });
          toast("Effect added");
          viewLibrary();
        } catch (err) {
          status.textContent = "";
          toast(err.message);
          document.getElementById("efBtn").disabled = false;
        }
      });
    }
  }

  // -- setup ------------------------------------------------------------------------------------------
  async function viewSetup() {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("setup");
    stopPolling();
    const isAdmin = !!(session.user && session.user.role === "admin");
    const [settings, providers, models, preflight, presets, library, logoRes, brandRes] = await Promise.all([
      api("/settings"), api("/providers"), api("/models"), isAdmin ? api("/preflight") : Promise.resolve({ checks: [] }),
      api("/providers/presets"), api("/effects"),
      api("/logo"), api("/branding"),
    ]);
    const branding = brandRes.branding;
    if (token !== routeId) return;
    const v = settings.values;
    const logo = logoRes.logo;
    const logoDefaults = {
      enabled: v.default_logo_on, opacity: v.default_logo_opacity, size: v.default_logo_size,
      x: v.default_logo_x, y: v.default_logo_y,
    };
    const llmPresets = presets.presets;
    const transPresets = presets.transcription_presets;

    const checks = preflight.checks.map((c) => `
      <li class="row between" style="padding:10px 0;border-bottom:1px solid var(--border)">
        <div><strong>${esc(c.name)}</strong><div class="small muted">${esc(c.message)}</div></div>
        <span class="badge ${c.ok ? "ok" : c.level === "warning" ? "warn" : "bad"}">${c.ok ? "OK" : c.level === "warning" ? "Warning" : "Missing"}</span>
      </li>`).join("");

    const rateText = (rate) => {
      if (!rate) return "";
      const keys = Object.keys(rate);
      return keys.length ? `<div class="tiny muted">${keys.map((k) => `${esc(k)}=${esc(rate[k])}`).join(", ")}</div>` : "";
    };

    const providerRows = providers.providers.map((p) => `
      <tr>
        <td class="mono" data-label="Priority">${esc(p.priority)}</td>
        <td data-label="Provider"><strong>${esc(p.name)}</strong><div class="sub">${p.kind === "transcription" ? "Transcription" : "Language model"} · ${esc(p.preset_label)} · ${esc(p.model)}</div>
          ${p.key_hint ? `<div class="sub">Key ${esc(p.key_hint)}</div>` : ""}</td>
        <td data-label="State"><span class="badge ${p.enabled ? "ok" : ""}">${p.enabled ? "On" : "Off"}</span></td>
        <td data-label="Test">${p.last_test_ok === null ? `<span class="badge">Not tested</span>` : p.last_test_ok ? `<span class="badge ok">Connected</span>` : `<span class="badge bad">${esc(p.last_test_error || "Failed")}</span>`}</td>
        <td class="small" data-label="Usage">Today: ${p.usage_today.requests} requests, ${p.usage_today.tokens} tokens${p.usage_today.failures ? `, <span style="color:var(--danger)">${p.usage_today.failures} failures</span>` : ""}
          ${rateText(p.last_rate_limit)}
          ${p.docs_url ? `<div><a href="${esc(p.docs_url)}" target="_blank" rel="noopener">Free-tier limits</a></div>` : ""}</td>
        <td><div class="row" style="gap:6px">
          <button class="secondary sm" data-test="${esc(p.id)}">Test</button>
          <button class="secondary sm" data-toggle="${esc(p.id)}" data-enabled="${p.enabled ? 1 : 0}">${p.enabled ? "Disable" : "Enable"}</button>
          <button class="danger secondary sm" data-del="${esc(p.id)}">${icon("trash")}</button></div></td>
      </tr>`).join("");

    const modelRows = models.models.map((m) => `
      <tr><td data-label="Model"><strong>${esc(m.name)}</strong>${m.name === models.active ? ` <span class="tag accent">active</span>` : ""}</td>
        <td data-label="Status">${m.downloaded ? `<span class="badge ok">Downloaded</span>` : `<span class="badge">Not downloaded</span>`}</td>
        <td class="small muted">${m.slow_on_cpu ? "Slow on CPU" : ""}</td>
        <td>${m.downloaded ? "" : `<button class="secondary sm" data-model="${esc(m.name)}">${icon("download")} Download</button>`}</td></tr>`).join("");

    setPage(`
      <div class="page-head"><div><span class="eyebrow">${isAdmin ? "Administration" : "Your account"}</span><h1>Setup</h1>
        <p>Health, defaults, AI providers, transcription, and YouTube access for this server.</p></div></div>

      <div class="split">
        ${isAdmin ? `        <section class="card"><div class="card-head"><div class="row"><div class="bubble ok">${icon("shieldCheck")}</div><div><h2>Health check</h2><div class="desc">What this server can and cannot do right now.</div></div></div></div>
          <ul style="list-style:none;margin:0;padding:0">${checks}</ul></section>` : ""}
        <div class="stack">
          <section class="card"><div class="card-head"><div class="row"><div class="bubble">${icon("layers")}</div><div><h2>Effect library</h2><div class="desc">${library.themes.reduce((n, t) => n + t.count, 0)} files in ${library.themes.length} themes.</div></div></div>
            <a class="btn secondary sm" href="${isAdmin ? "#/library" : "#/libraries"}">Manage</a></div></section>
          <section class="card" id="ytCookies"><div class="card-head"><div class="row"><div class="bubble warn">${icon("key")}</div><div><h2>YouTube cookies</h2><div class="desc">Only needed when YouTube asks the server to prove it is not a bot. Export cookies.txt while signed in to YouTube. Everyone uses the file that was saved last.</div></div></div></div>
            <p id="ytStatus" class="small muted" style="margin-bottom:12px"></p>
            <div class="dropzone" id="dropYt" style="padding:20px">${icon("upload")}<div class="title" style="font-size:.92rem">Choose cookies.txt</div><div class="file" data-file-name></div><input id="ytFile" type="file" accept=".txt,text/plain"></div>
            <div class="row" style="margin-top:12px"><button id="ytUpload">Upload</button><button class="danger secondary" id="ytRemove">Remove</button></div>
          </section>
        </div>
      </div>

      <details class="card fold" open style="margin-top:18px">
        <summary class="card-head fold-head"><div class="row"><div class="bubble">${icon("film")}</div><div><h2>Intro and outro</h2><div class="desc">Optional videos that play before and after each clip. Each one is up to 60 seconds, with sound.</div></div></div></summary>
        <div class="stack">
          ${["intro", "outro"].map((kind) => {
            const info = branding[kind];
            return `<div class="row" style="justify-content:space-between;align-items:center">
              <div><strong>${kind === "intro" ? "Intro" : "Outro"}</strong>
                <div class="small muted">${info ? `${esc(info.name)} · ${Number(info.duration).toFixed(0)} seconds` : "Not uploaded yet"}</div></div>
              <div class="row">
                <input type="file" id="bf_${kind}" accept=".mp4,.mov,.webm,.mkv,video/*" aria-label="${kind} video">
                <button type="button" class="secondary sm" id="bu_${kind}">${icon("upload")} Upload</button>
                <button type="button" class="danger secondary sm" id="br_${kind}" ${info ? "" : "disabled"}>${icon("trash")} Remove</button>
              </div></div>`;
          }).join("")}
          <p class="small muted">Turn these on for each project or batch, or set the default for new ones in Default clip settings below.</p>
        </div>
      </details>

      <details class="card fold" open style="margin-top:18px">
        <summary class="card-head fold-head"><div class="row"><div class="bubble">${icon("sparkle")}</div><div><h2>Brand logo</h2><div class="desc">Upload your logo once. It can go on every clip. You can turn it off, or move it, for each project.</div></div></div></summary>
        <form id="logoForm" class="stack">
        <div class="row" style="align-items:flex-end">
          <div class="dropzone" id="dropLogo" style="padding:16px;flex:1 1 260px">${icon("upload")}<div class="title" style="font-size:.92rem">${logo ? "Replace the logo" : "Choose a logo"}</div>
            <div class="field-hint">A PNG with a transparent background works best. JPG and WebP work too.</div>
            <div class="file" data-file-name></div>
            <input id="logoFile" type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"></div>
          <div class="row"><button type="button" id="logoUpload">${icon("upload")} Upload</button>
            <button type="button" class="danger secondary" id="logoRemove" ${logo ? "" : "disabled"}>${icon("trash")} Remove</button></div>
        </div>
        <p class="small muted">${logo ? `Current logo: ${esc(logo.name)}` : "No logo uploaded yet."}</p>
        <div><label for="dl_orient">Preview shape</label><select id="dl_orient" style="max-width:260px">
          ${[["landscape", "Landscape 16:9"], ["vertical", "Vertical 9:16"], ["square", "Square 1:1"]]
            .map(([val, lab]) => `<option value="${val}" ${val === v.default_orientation ? "selected" : ""}>${esc(lab)}</option>`).join("")}</select></div>
        ${logoBlock("dl", logoDefaults, logo, "#dl_orient")}
        <div class="row"><button type="submit">Save logo settings</button><span class="small muted">These are the defaults for new projects.</span></div>
      </form>
      </details>

      <details class="card fold" open style="margin-top:18px">
        <summary class="card-head fold-head"><div class="row"><div class="bubble">${icon("sliders")}</div><div><h2>Default clip settings</h2><div class="desc">Used for new projects. You can change them for each project.</div></div></div></summary>
      <form id="defaultsForm" class="stack">
        <div class="field-grid">
          <div><label for="d_theme">Theme</label><select id="d_theme">${library.themes.map((t) => `<option ${t.name === v.default_theme ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></div>
          <div><label for="d_len">Clip length (seconds)</label><input id="d_len" type="number" min="1" value="${esc(v.default_clip_length)}"></div>
          <div><label for="d_count">Clips per video</label><input id="d_count" type="number" min="1" max="20" value="${esc(v.default_clip_count)}"></div>
          ${mixBlock("d", v.default_moments_per_clip, v.default_moments_min)}
          <div><label for="d_orient">Orientation</label><select id="d_orient">${["landscape", "vertical", "square"].map((o) => `<option ${o === v.default_orientation ? "selected" : ""}>${o}</option>`).join("")}</select></div>
          <div><label for="d_res">Resolution</label><select id="d_res">${["1080p", "720p"].map((o) => `<option ${o === v.default_resolution ? "selected" : ""}>${o}</option>`).join("")}</select></div>
          <div><label for="d_caps">Captions</label><select id="d_caps">${["classic", "bold", "boxed", "karaoke", "off"].map((o) => `<option ${o === v.default_captions_style ? "selected" : ""}>${o}</option>`).join("")}</select></div>
          <div><label for="d_tmode">Transcription</label><select id="d_tmode">
            <option value="local" ${v.transcription_mode === "local" ? "selected" : ""}>Local Whisper (on this server)</option>
            <option value="cloud" ${v.transcription_mode === "cloud" ? "selected" : ""}>Cloud provider, then local</option></select></div>
        </div>
        <div class="toggle-row"><label class="check"><input id="d_mirror" type="checkbox" ${v.default_mirror ? "checked" : ""}> Mirror by default</label>
          <label class="check"><input id="d_intro_on" type="checkbox" ${v.default_intro_on ? "checked" : ""}> Add intro to new projects</label>
          <label class="check"><input id="d_outro_on" type="checkbox" ${v.default_outro_on ? "checked" : ""}> Add outro to new projects</label></div>
        <div><button type="submit">Save defaults</button></div>
      </form>
      </details>

      ${isAdmin ? `      <section class="card" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("stack")}</div><div><h2>Transcription models</h2><div class="desc">Whisper runs on this server. Model: <strong>${esc(settings.whisper_model)}</strong>.</div></div></div></div>
        <div class="table-wrap"><table><thead><tr><th>Model</th><th>Status</th><th></th><th></th></tr></thead><tbody>${modelRows}</tbody></table></div>
      </section>` : ""}

      <section class="card stack" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("sparkle")}</div><div><h2>AI providers</h2><div class="desc">Tried in priority order (lowest first). If one fails or hits its limit, the next one is used. Each key is tested before it is saved.</div></div></div></div>
        <div class="notice">${icon("shieldCheck")}<span>Transcript text is sent to the language model and transcription providers you configure. Video and audio files are not sent to language models.</span></div>
        ${(providers.inherited || []).map((g) => `<div class="notice">${icon("sparkle")}<span>You have no ${g.kind === "llm" ? "language model" : "transcription"} provider of your own, so the server uses the administrator's: ${g.providers.map((p) => `<strong>${esc(p.name)}</strong> (${esc(p.preset_label)})`).join(", ")}. Add your own key below to use it instead.</span></div>`).join("")}
        <div class="table-wrap"><table><thead><tr><th>Priority</th><th>Provider</th><th>State</th><th>Test</th><th>Usage</th><th></th></tr></thead>
          <tbody>${providerRows || "<tr><td colspan='6' class='muted'>No providers yet. Add one below.</td></tr>"}</tbody></table></div>
        <form id="providerForm" class="stack" style="border-top:1px solid var(--border);padding-top:18px">
          <h3>Add a provider</h3>
          <div class="field-grid">
            <div><label for="p_kind">Type</label>
              <select id="p_kind"><option value="llm">Language model (picks clips)</option><option value="transcription">Transcription (speech to text)</option></select></div>
            <div><label for="p_preset">Service</label><select id="p_preset"></select></div>
            <div><label for="p_name">Name</label><input id="p_name" placeholder="Shown in the list"></div>
            <div><label for="p_base">Base URL</label><input id="p_base" placeholder="Leave blank for the default"></div>
            <div><label for="p_model">Model</label><input id="p_model" placeholder="Leave blank for the default"></div>
            <div><label for="p_key">API key</label><input id="p_key" type="password" autocomplete="off" placeholder="Not needed for Ollama"></div>
            <div><label for="p_prio">Priority</label><input id="p_prio" type="number" value="100"></div>
          </div>
          <div><button type="submit">${icon("plus")} Save provider</button></div>
        </form>
      </section>`);

    const kindSelect = document.getElementById("p_kind");
    const presetSelect = document.getElementById("p_preset");
    const fillPresets = () => {
      const map = kindSelect.value === "transcription" ? transPresets : llmPresets;
      presetSelect.innerHTML = Object.entries(map).map(([k, p]) => `<option value="${esc(k)}">${esc(p.label)}</option>`).join("");
    };
    kindSelect.addEventListener("change", fillPresets);
    fillPresets();

    // Brand logo: upload, remove, and save the placement defaults.
    wireDropzone(document.getElementById("dropLogo"));
    wireMix("d");
    wireLogo("dl", logo);
    document.getElementById("logoUpload").addEventListener("click", async () => {
      const f = document.getElementById("logoFile").files[0];
      if (!f) { toast("Choose an image first"); return; }
      const form = new FormData();
      form.append("file", f);
      try {
        await api("/logo", { method: "POST", body: form });
        toast("Logo saved");
        viewSetup();
      } catch (err) { toast(err.message); }
    });
    document.getElementById("logoRemove").addEventListener("click", async () => {
      if (!confirm("Remove your logo? Clips made later will not have it.")) return;
      try {
        await api("/logo", { method: "DELETE" });
        toast("Logo removed");
        viewSetup();
      } catch (err) { toast(err.message); }
    });
    document.getElementById("logoForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const L = readLogo("dl");
      try {
        await api("/settings", { method: "PUT", json: { values: {
          default_logo_on: L.enabled, default_logo_opacity: L.opacity, default_logo_size: L.size,
          default_logo_x: L.x, default_logo_y: L.y,
        }}});
        toast("Logo settings saved");
      } catch (err) { toast(err.message); }
    });

    ["intro", "outro"].forEach((kind) => {
      document.getElementById(`bu_${kind}`).addEventListener("click", async () => {
        const f = document.getElementById(`bf_${kind}`).files[0];
        if (!f) { toast("Choose a video first"); return; }
        const form = new FormData();
        form.append("file", f);
        try {
          await api(`/branding/${kind}`, { method: "POST", body: form });
          toast(`${kind === "intro" ? "Intro" : "Outro"} saved`);
          viewSetup();
        } catch (err) { toast(err.message); }
      });
      document.getElementById(`br_${kind}`).addEventListener("click", async () => {
        if (!confirm(`Remove the ${kind} video?`)) return;
        try {
          await api(`/branding/${kind}`, { method: "DELETE" });
          toast("Removed");
          viewSetup();
        } catch (err) { toast(err.message); }
      });
    });

    document.getElementById("defaultsForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        await api("/settings", { method: "PUT", json: { values: {
          default_theme: document.getElementById("d_theme").value,
          default_clip_length: Number(document.getElementById("d_len").value),
          default_clip_count: Number(document.getElementById("d_count").value),
          default_orientation: document.getElementById("d_orient").value,
          default_resolution: document.getElementById("d_res").value,
          default_captions_style: document.getElementById("d_caps").value,
          default_mirror: document.getElementById("d_mirror").checked,
          default_moments_per_clip: readMix("d").moments_per_clip,
          default_moments_min: readMix("d").moments_min,
          default_intro_on: document.getElementById("d_intro_on").checked,
          default_outro_on: document.getElementById("d_outro_on").checked,
          transcription_mode: document.getElementById("d_tmode").value,
        }}});
        toast("Defaults saved");
      } catch (err) { toast(err.message); }
    });

    document.getElementById("providerForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        await api("/providers", { method: "POST", json: {
          kind: kindSelect.value,
          preset: presetSelect.value,
          name: document.getElementById("p_name").value || null,
          base_url: document.getElementById("p_base").value || null,
          model: document.getElementById("p_model").value || null,
          api_key: document.getElementById("p_key").value || null,
          priority: Number(document.getElementById("p_prio").value || 100),
        }});
        toast("Provider saved");
        viewSetup();
      } catch (err) { toast(err.message); }
    });

    app.querySelectorAll("[data-test]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true; b.textContent = "Testing...";
      try {
        const r = await api(`/providers/${encodeURIComponent(b.dataset.test)}/test`, { method: "POST" });
        toast(r.ok ? "Connection OK" : "Failed: " + r.error);
      } catch (err) { toast(err.message); }
      viewSetup();
    }));
    app.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", async () => {
      await api(`/providers/${encodeURIComponent(b.dataset.toggle)}`, { method: "PATCH", json: { enabled: b.dataset.enabled !== "1" } });
      viewSetup();
    }));
    app.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Remove this provider?")) return;
      await api(`/providers/${encodeURIComponent(b.dataset.del)}`, { method: "DELETE" });
      viewSetup();
    }));
    app.querySelectorAll("[data-model]").forEach((b) => b.addEventListener("click", async () => {
      await api(`/models/${encodeURIComponent(b.dataset.model)}/download`, { method: "POST" });
      toast("Model download started. This can take several minutes.");
    }));

    // YouTube cookies
    wireDropzone(document.getElementById("dropYt"));
    const showYt = async () => {
      const st = await api("/admin/youtube-cookies");
      document.getElementById("ytStatus").textContent = st.saved
        ? `Saved ${fmtDate(st.saved_at)} · ${st.youtube_cookies} YouTube cookies`
        : "No cookies saved yet.";
    };
    showYt();
    document.getElementById("ytUpload").addEventListener("click", async () => {
      const f = document.getElementById("ytFile").files[0];
      if (!f) { toast("Choose the cookies.txt file first"); return; }
      const form = new FormData();
      form.append("file", f);
      try { await api("/admin/youtube-cookies", { method: "POST", body: form }); toast("Cookies saved"); showYt(); }
      catch (err) { toast(err.message); }
    });
    document.getElementById("ytRemove").addEventListener("click", async () => {
      if (!confirm("Remove the saved YouTube cookies?")) return;
      try { await api("/admin/youtube-cookies", { method: "DELETE" }); toast("Cookies removed"); showYt(); }
      catch (err) { toast(err.message); }
    });
  }

  // -- administration ----------------------------------------------------------------------------------
  async function viewAdmin() {
    const token = routeId;  // a newer page has replaced this one if this changes
    setNav("admin");
    stopPolling();
    const [users, stats, backups, registration, audit, yt, wm] = await Promise.all([
      api("/admin/users"), api("/admin/stats"), api("/admin/backups"), api("/admin/registration"), api("/admin/audit?limit=30"),
      api("/admin/platform-links"), api("/admin/watermark-covers"),
    ]);
    const ytOn = yt.open;
    const wmOn = wm.open;
    const jobs = Object.entries(stats.jobs_by_status).map(([k, v]) => `${esc(k)}: ${v}`).join(" · ") || "none";
    if (token !== routeId) return;
    const cards = [
      ["Users", stats.users, "users"], ["Projects", stats.projects, "film"], ["Clips ready", stats.clips_done, "check"],
      ["Providers", stats.providers, "sparkle"], ["Stored uploads", `${stats.stored_upload_mb} MB`, "upload"],
    ].map(([label, value, ic]) => `<div class="card stat"><div class="row between"><span class="label">${label}</span>${icon(ic)}</div><div class="value mono">${esc(value)}</div></div>`).join("");

    setPage(`
      <div class="page-head"><div><span class="eyebrow">Administration</span><h1>Administration</h1>
        <p>Users, usage, and backups for this server.</p></div></div>
      <div class="stats">${cards}</div>
      <p class="small muted" style="margin:-8px 0 18px">Jobs: ${jobs}</p>
      <section class="card">
        <div class="card-head"><div class="row"><div class="bubble">${icon("users")}</div><div><h2>Users</h2></div></div></div>
        <div class="table-wrap"><table><thead><tr><th>Email</th><th>Role</th><th>Projects</th><th>Status</th><th></th></tr></thead><tbody>
          ${users.users.map((u) => `<tr>
            <td data-label="Email" style="word-break:break-all">${esc(u.email)}</td>
            <td data-label="Role"><select data-role="${esc(u.id)}" style="width:auto;padding:7px 10px">
              <option value="user" ${u.role === "user" ? "selected" : ""}>User</option>
              <option value="admin" ${u.role === "admin" ? "selected" : ""}>Admin</option></select></td>
            <td class="mono" data-label="Projects">${esc(u.projects)}</td>
            <td data-label="Status"><span class="badge ${u.disabled ? "bad" : "ok"}">${u.disabled ? "Disabled" : "Active"}</span></td>
            <td class="row" style="gap:8px;flex-wrap:wrap">${u.role === "user" && !u.disabled && u.id !== session.user.id ? `<button class="secondary sm" data-view="${esc(u.id)}">View as</button>` : ""}
              <button class="secondary sm" data-disable="${esc(u.id)}" data-state="${u.disabled ? 0 : 1}">${u.disabled ? "Enable" : "Disable"}</button></td>
          </tr>`).join("")}
        </tbody></table></div>
      </section>
      <section class="card stack" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("users")}</div><div><h2>Sign-up</h2><div class="desc">${registration.open ? "Anyone with the link can create an account." : "Closed. Only accounts you create or the admin email can sign in."}</div></div></div>
          <button id="regBtn" class="secondary">${registration.open ? "Turn off registration" : "Turn on registration"}</button></div>
      </section>
      <section class="card stack" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("film")}</div><div><h2>YouTube links</h2><div class="desc">${ytOn ? "On. People can paste YouTube links. Cookies are set on the Setup page." : "Off. People must upload the video file."}</div></div></div>
          <button id="ytBtn" class="secondary">${ytOn ? "Turn off YouTube links" : "Turn on YouTube links"}</button></div>
      </section>
      <section class="card stack" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("sliders")}</div><div><h2>Watermark covers</h2><div class="desc">${wmOn ? "On. Users can draw boxes over a watermark on a video they uploaded." : "Off. The watermark tool is hidden from users. Turn it on only when it is needed."}</div></div></div>
          <button id="wmBtn" class="secondary">${wmOn ? "Turn off watermark covers" : "Turn on watermark covers"}</button></div>
      </section>
      <section class="card stack" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("key")}</div><div><h2>Change a user's password</h2><div class="desc">Set a new password for a user. They are signed out everywhere. At least 10 characters. To change your own password, use <a href="#/account">Account</a>.</div></div></div></div>
        <div class="row" style="gap:10px;flex-wrap:wrap">
          <select id="pwUser" style="width:auto;min-width:220px">${users.users.filter((u) => u.role !== "admin" && u.id !== session.user.id)
            .map((u) => `<option value="${esc(u.id)}">${esc(u.email)}</option>`).join("") || "<option value=''>No other users</option>"}</select>
          <input id="pwNew" type="password" autocomplete="new-password" placeholder="New password" style="width:auto;min-width:220px">
          <button id="pwResetBtn">Change password</button>
        </div>
      </section>
      <section class="card stack" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("key")}</div><div><h2>Recent admin actions</h2><div class="desc">Who viewed which account, role changes, and sign-up switches.</div></div></div></div>
        <ul style="list-style:none;margin:0;padding:0">${audit.events.map((e) => `<li class="small" style="padding:8px 0;border-bottom:1px solid var(--border)"><span class="muted">${esc(e.created_at)}</span> · ${esc(e.actor_email || "")} · <strong>${esc(e.action.replace(/_/g, " "))}</strong>${e.target_email ? " · " + esc(e.target_email) : ""}${e.detail ? " · " + esc(e.detail) : ""}</li>`).join("") || "<li class='muted'>Nothing yet.</li>"}</ul>
      </section>
      <section class="card stack" style="margin-top:18px">
        <div class="card-head"><div class="row"><div class="bubble">${icon("download")}</div><div><h2>Backups</h2><div class="desc">Database, settings, and effect manifests. The master key is never included.</div></div></div>
          <button id="backupBtn">${icon("plus")} Back up now</button></div>
        <ul style="list-style:none;margin:0;padding:0">${backups.backups.map((b) => `<li class="row between" style="padding:10px 0;border-bottom:1px solid var(--border)"><span>${esc(b.name)}</span><span class="small muted">${(b.size / 1024).toFixed(0)} KB · ${esc(b.created)}</span></li>`).join("") || "<li class='muted'>No backups yet.</li>"}</ul>
      </section>`);

    app.querySelectorAll("[data-role]").forEach((sel) => sel.addEventListener("change", async () => {
      try { await api(`/admin/users/${encodeURIComponent(sel.dataset.role)}`, { method: "PATCH", json: { role: sel.value } }); toast("Role updated"); }
      catch (err) { toast(err.message); viewAdmin(); }
    }));
    app.querySelectorAll("[data-disable]").forEach((btn) => btn.addEventListener("click", async () => {
      try { await api(`/admin/users/${encodeURIComponent(btn.dataset.disable)}`, { method: "PATCH", json: { disabled: btn.dataset.state === "1" } }); viewAdmin(); }
      catch (err) { toast(err.message); }
    }));
    document.getElementById("pwResetBtn")?.addEventListener("click", async () => {
      const uid = document.getElementById("pwUser").value;
      const pw = document.getElementById("pwNew").value;
      if (!uid) { toast("Choose a user"); return; }
      const btn = document.getElementById("pwResetBtn");
      btn.disabled = true;
      try {
        await api(`/admin/users/${encodeURIComponent(uid)}`, { method: "PATCH", json: { password: pw } });
        document.getElementById("pwNew").value = "";
        toast("Password changed. That user is signed out everywhere.");
      } catch (err) { toast(err.message); }
      finally { btn.disabled = false; }
    });
    app.querySelectorAll("[data-view]").forEach((btn) => btn.addEventListener("click", async () => {
      try { await startViewAs(btn.dataset.view); }
      catch (err) { toast(err.message); }
    }));
    document.getElementById("ytBtn").addEventListener("click", async () => {
      try {
        await api("/admin/platform-links", { method: "PUT", json: { open: !ytOn } });
        toast(ytOn ? "YouTube links are off" : "YouTube links are on");
        viewAdmin();
      } catch (err) { toast(err.message); }
    });
    document.getElementById("wmBtn").addEventListener("click", async () => {
      try {
        await api("/admin/watermark-covers", { method: "PUT", json: { open: !wmOn } });
        healthCache = null;
        toast(wmOn ? "Watermark covers are off" : "Watermark covers are on");
        viewAdmin();
      } catch (err) { toast(err.message); }
    });
    document.getElementById("regBtn").addEventListener("click", async () => {
      try {
        await api("/admin/registration", { method: "PUT", json: { open: !registration.open } });
        toast(registration.open ? "Sign-up is now closed" : "Sign-up is now open");
        viewAdmin();
      } catch (err) { toast(err.message); }
    });
    document.getElementById("backupBtn").addEventListener("click", async () => {
      try { const r = await api("/admin/backups", { method: "POST" }); toast("Backup written: " + r.name); viewAdmin(); }
      catch (err) { toast(err.message); }
    });
  }

  // -- router --------------------------------------------------------------------------------------------
  async function route() {
    const token = ++routeId;
    renderNav();
    const hash = location.hash || "#/projects";
    if (session.authRequired && !session.user && hash !== "#/login") {
      location.hash = "#/login";
      return;
    }
    try {
      if (hash === "#/login") return viewLogin();
      if (hash.startsWith("#/project/")) return await viewProject(decodeURIComponent(hash.slice("#/project/".length)));
      if (hash === "#/new") return await viewNew();
      if (hash === "#/setup") return await viewSetup();
      if (hash === "#/library") return await viewLibrary();
      if (hash === "#/libraries") return await viewLibraries();
      if (hash === "#/batches") return await viewBatches();
      if (hash.startsWith("#/batch/")) return await viewBatch(decodeURIComponent(hash.slice("#/batch/".length)));
      if (hash === "#/analytics") return await viewAnalytics();
      if (hash === "#/account") return viewAccount();
      if (hash === "#/admin") return await viewAdmin();
      stopPolling();
      return await viewProjects();
    } catch (err) {
      if (token !== routeId) return;
      setPage(`<div class="notice error">${icon("alert")}<span>${esc(err.message)}</span></div>`);
    }
  }

  async function boot() {
    initTheme();
    try {
      const me = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (me.status === 401) {
        session.authRequired = true;
        if (!(await refreshSession())) { session.user = null; }
      } else {
        const data = await me.json();
        session.authRequired = !!data.auth_required;
        session.user = data.user;
      }
    } catch (_) {
      session.user = null;
    }
    buildMoreSheet();
    if (!session.authRequired) renderNav();
    window.addEventListener("hashchange", () => { closeMenu(); route(); });
    document.getElementById("signOut").addEventListener("click", signOut);
    initMenu();
    route();
  }

  boot();
})();
