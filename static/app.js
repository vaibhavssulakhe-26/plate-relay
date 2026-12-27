/* Plate Relay — Synchronized Multi-Page Application Controller */
(function () {
  "use strict";

  const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const USER_STORAGE_KEY = "plate_relay_demo_user_id";

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function humanize(value) {
    const s = String(value ?? "").replace(/_/g, " ").trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "";
  }

  function fmtDate(value) {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    try {
      return new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(d) + " IST";
    } catch (_err) {
      const h = d.getHours();
      const mins = String(d.getMinutes()).padStart(2, "0");
      return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}, ${h % 12 || 12}:${mins} ${h < 12 ? "AM" : "PM"} IST`;
    }
  }

  function fmtClockIST(value) {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return "-- IST";
    try {
      return new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(d) + " IST";
    } catch (_err) {
      return fmtDate(d);
    }
  }

  function toDatetimeLocalValue(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toIsoWithOffset(localValue) {
    const d = new Date(localValue);
    const pad = (n) => String(n).padStart(2, "0");
    const tzOffset = -d.getTimezoneOffset();
    const sign = tzOffset >= 0 ? "+" : "-";
    const abs = Math.abs(tzOffset);
    return (
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
      `T${pad(d.getHours())}:${pad(d.getMinutes())}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
    );
  }

  // ---- Friendly error mapping -------------------------------------------
  const FIELD_LABELS = {
    food_name: "Food name", quantity: "Quantity", diet: "Diet", allergens: "Allergens",
    prepared_at: "Prepared at", pickup_deadline: "Pickup deadline", pickup_start: "Pickup start",
    expires_at: "Hard expiry", location: "Pickup location", category: "Category", photo: "Photo",
    checklist_accepted: "Safety checklist", zone: "Locality", org_name: "Organization name",
    registration_number: "Registration number", contact_person: "Contact person", address: "Address",
    reason: "Reason", code: "Pickup code", unit: "Unit", needed_by: "Needed by",
    expected_version: "Listing", preset: "Scenario",
  };

  function friendlyError(err) {
    if (!err) return "Something went wrong. Please try again.";
    if (err.fields && Object.keys(err.fields).length) {
      const parts = Object.entries(err.fields).map(([k, v]) => `${FIELD_LABELS[k] || humanize(k)}: ${v}`);
      return `Please check: ${parts.join("; ")}`;
    }
    switch (err.status) {
      case 0: return "Can't reach Plate Relay right now. Check connection and try again.";
      case 401: return "Please sign in.";
      case 403: return err.message || "Permission denied.";
      case 429: return err.message || "Too many attempts. Try again later.";
      case 404: return `${err.message || "Item not found"}. Refresh and try again.`;
      case 413: return "That upload is too large (max 200 KB).";
      default: return err.message || "Something went wrong. Please try again.";
    }
  }

  function emptyState(title, hint = "") {
    return `<div class="empty-state"><strong>${escapeHtml(title)}</strong>${hint ? `<p class="muted">${escapeHtml(hint)}</p>` : ""}</div>`;
  }

  function signInEmptyState(title, hint = "") {
    return `
      <div class="empty-state">
        <strong>${escapeHtml(title)}</strong>
        ${hint ? `<p class="muted" style="margin-bottom:10px;">${escapeHtml(hint)}</p>` : `<div style="height:8px;"></div>`}
        <button type="button" class="btn primary btn-sm" data-open-auth="login">Sign in</button>
      </div>
    `;
  }

  function errorState(err, what) {
    return `<div class="empty-state error-state"><strong>Couldn't load ${escapeHtml(what)}</strong><p class="muted">${escapeHtml(friendlyError(err))}</p></div>`;
  }

  // ---- Shared State & Clock Simulator -----------------------------------
  let users = [];
  let publicCounts = { canteen: 0, agency: 0, admin: 0 };
  let currentUser = null;
  let csrfToken = null;
  let authMode = "demo";       // "demo" (explicit PLATERELAY_DEMO_AUTH) or "real"
  let signedOut = false;
  let allBatches = [];
  let openDemands = [];
  let zonesCache = null;
  let latestStats = null;
  let latestEnforcement = null;
  const listingNames = new Map();

  let currentRoute = { view: "batches", batchId: null };
  let activeInspectorBatch = null;
  let mapInitialized = false;
  let pendingMapData = null;
  let selectedPhotoDataUrl = null;
  let selectedPhotoLocation = null;
  let cameraStream = null;
  let countdownTimer = null;

  let pendingClaimListingId = null;
  let pendingClaimExpectedVersion = null;
  let pendingReleaseListingId = null;
  let pendingFlagUnsafeListingId = null;
  let pendingPickupListingId = null;
  let pendingMissedListingId = null;
  let pendingRejectUserId = null;
  let activeReceiptListingId = null;
  let activeReceiptData = null;

  const simClock = {
    simulationMode: false,
    serverTimeMs: Date.now(),
    fetchedAtRealMs: Date.now(),
    offsetSeconds: 0,
    simulatedTimeIso: null,
  };

  function getAppNowMs() {
    if (simClock.simulationMode) return simClock.serverTimeMs;
    return simClock.serverTimeMs + (Date.now() - simClock.fetchedAtRealMs);
  }

  function getAppNowDate() { return new Date(getAppNowMs()); }
  function getAppNowIso() { return getAppNowDate().toISOString(); }

  window.PlateRelayClock = {
    isSimulationMode: () => simClock.simulationMode,
    nowMs: getAppNowMs,
    nowDate: getAppNowDate,
    nowIso: getAppNowIso,
    getState: () => ({ ...simClock }),
  };

  function rememberListingNames(rows) {
    (rows || []).forEach((r) => {
      if (r && r.id != null && r.food_name) listingNames.set(r.id, r.food_name);
    });
  }

  function listingLabel(id) {
    return listingNames.get(id) || (id != null ? `Batch #${id}` : "General");
  }

  function userName(id) {
    const u = users.find((x) => x.id === id);
    return u ? u.name : null;
  }

  function showToast(msg, isError = false) {
    const toastEl = document.getElementById("toast");
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.className = `toast ${isError ? "error" : ""}`;
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => toastEl.classList.add("hidden"), 4200);
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    const method = (options.method || "GET").toUpperCase();
    const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (authMode === "real") {
      // Real mode: HttpOnly session cookie + per-session CSRF token.
      // X-User-Id is never sent; the server derives identity from the session.
      options.credentials = "include";
      if (unsafe && csrfToken) headers["X-CSRF-Token"] = csrfToken;
    } else if (currentUser) {
      // Explicit demo mode: preserve the opt-in role-switching.
      headers["X-User-Id"] = String(currentUser.id);
    }
    if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await fetch(path, { ...options, headers });
    } catch (_networkErr) {
      const err = new Error("Network error");
      err.status = 0;
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.fields = data.fields;
      err.data = data;
      if (res.status === 401 && authMode === "real" &&
          !["/api/login", "/api/register", "/api/logout"].includes(path)) {
        currentUser = null;
        csrfToken = null;
        signedOut = true;
        updateAuthUI();
        if (options.promptAuth) showAuthModal("login");
      }
      throw err;
    }
    return data;
  }

  // ---- Clock UI Sync ----------------------------------------------------
  function formatOffsetLabel(offsetSeconds) {
    if (!offsetSeconds) return "";
    const ahead = offsetSeconds >= 0;
    const abs = Math.abs(offsetSeconds);
    const hrs = Math.floor(abs / 3600);
    const mins = Math.floor((abs % 3600) / 60);
    const secs = abs % 60;
    const parts = [];
    if (hrs) parts.push(`${hrs}h`);
    if (mins) parts.push(`${mins}m`);
    if (!hrs && !mins) parts.push(`${secs}s`);
    return `(${parts.join(" ")} ${ahead ? "ahead" : "behind"})`;
  }

  function renderSimClockReadout() {
    const el = document.getElementById("simClockReadout");
    if (el) el.textContent = fmtClockIST(getAppNowDate());
  }

  function renderSimClockBar() {
    const simBar = document.getElementById("simBar");
    const badge = document.getElementById("simModeBadge");
    const offsetEl = document.getElementById("simOffsetReadout");
    const resetBtn = document.getElementById("simResetClockBtn");
    if (simBar) simBar.classList.toggle("active", simClock.simulationMode);
    if (badge) {
      badge.innerHTML = `<span class="sig-dot ${simClock.simulationMode ? "amber" : "green"}"></span>${simClock.simulationMode ? "Simulation: ON" : "Simulation Mode: OFF"}`;
      badge.className = `status-badge ${simClock.simulationMode ? "active-green" : ""}`;
    }
    renderSimClockReadout();
    if (offsetEl) offsetEl.textContent = simClock.simulationMode ? formatOffsetLabel(simClock.offsetSeconds) : "";
    if (resetBtn) resetBtn.disabled = !simClock.simulationMode;
  }

  function applyClockState(state) {
    if (!state || !state.current_time) return;
    simClock.simulationMode = Boolean(state.simulation_mode);
    simClock.serverTimeMs = new Date(state.current_time).getTime();
    simClock.fetchedAtRealMs = Date.now();
    simClock.offsetSeconds = Number(state.offset_seconds || 0);
    simClock.simulatedTimeIso = state.simulated_time || null;
    renderSimClockBar();
  }

  async function loadClock() {
    if (authMode === "real" && !currentUser) {
      renderSimClockBar();
      return;
    }
    try {
      applyClockState(await api("/api/clock"));
    } catch (_err) {
      renderSimClockBar();
    }
  }

  async function advanceClock(delta) {
    try {
      const res = await api("/api/clock/advance", { method: "POST", body: JSON.stringify(delta), promptAuth: true });
      applyClockState(res);
      const label = delta.hours ? `+${delta.hours}h` : `+${delta.minutes}m`;
      showToast(`Simulation clock ${label}${res.expired_count ? ` (${res.expired_count} expired)` : ""}`);
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  }

  async function jumpToExpiry() {
    try {
      const res = await api("/api/clock/jump-to-expiry", { method: "POST", promptAuth: true });
      applyClockState(res);
      showToast(`Jumped to expiry of ${res.jumped_to_food_name || "next batch"} (${res.expired_count} expired)`);
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  }

  async function resetClock() {
    try {
      applyClockState(await api("/api/clock/reset", { method: "POST", promptAuth: true }));
      showToast("Simulation clock reset to live IST.");
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  }

  async function loadDemoScenarios() {
    const presetEl = document.getElementById("demoPresetSelect");
    const preset = presetEl ? presetEl.value : "all";
    try {
      const res = await api("/api/demo/scenarios", { method: "POST", body: JSON.stringify({ preset }), promptAuth: true });
      if (res.clock) applyClockState(res.clock);
      const n = res.summary?.listings_created ?? res.created_listings?.length ?? 0;
      showToast(`Loaded ${n} [SAMPLE] synthetic scenario batch${n === 1 ? "" : "es"}.`);
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  }

  // ---- Routing & Navigation ---------------------------------------------
  function parseLocation() {
    const path = window.location.pathname.replace(/\/+$/, "") || "/app";
    // The dashboard starts with food: /app is the food list; the map lives at /map.
    if (path === "/map") return { view: "home", batchId: null };
    const matchBatch = path.match(/^\/batches\/(\d+)$/);
    if (matchBatch) return { view: "batchDetail", batchId: Number(matchBatch[1]) };
    if (path === "/batches") return { view: "batches", batchId: null };
    if (path === "/donor") return { view: "donor", batchId: null };
    if (path === "/receiver") return { view: "receiver", batchId: null };
    if (path === "/audit") return { view: "audit", batchId: null };
    return { view: "batches", batchId: null };
  }

  function applyQueryFromUrl() {
    const qs = new URLSearchParams(window.location.search);
    const zEl = document.getElementById("zoneFilter");
    if (zEl && qs.has("zone")) zEl.value = qs.get("zone") || "";
    const statusEl = document.getElementById("batchStatusFilter");
    if (statusEl && qs.has("status")) statusEl.value = qs.get("status") || "all";
  }

  function navigateTo(url, { replace = false } = {}) {
    const target = new URL(url, window.location.origin);
    if (replace) window.history.replaceState({}, "", target.pathname + target.search);
    else window.history.pushState({}, "", target.pathname + target.search);
    syncRouteView();
  }

  window.navigateTo = navigateTo;

  function ensureMapInitialized(skipIntro = false) {
    if (!window.PlateRelayMap) return false;
    if (!mapInitialized) {
      mapInitialized = true;
      window.PlateRelayMap.init({
        onSelectPin: renderSelectedPinInspector,
        onNavigate: navigateTo,
        skipInitialIntro: skipIntro,
      });
      if (pendingMapData) window.PlateRelayMap.updateData(pendingMapData);
    }
    return true;
  }

  function applyInitialRouteUi() {
    currentRoute = parseLocation();
    const isMapRoute = currentRoute.view === "home";
    document.querySelectorAll(".route-view").forEach((sec) => {
      sec.classList.toggle("active", sec.dataset.view === currentRoute.view);
    });
    document.body.classList.toggle("map-route", isMapRoute);
    if (!isMapRoute) {
      document.body.classList.remove("map-intro-active");
      document.body.classList.add("map-intro-settled");
    } else if (!new URLSearchParams(window.location.search).has("listing")) {
      document.body.classList.add("map-intro-active");
      document.body.classList.remove("map-intro-settled");
    }
    const activeNavKey = currentRoute.view === "batchDetail" ? "batches" : currentRoute.view;
    document.querySelectorAll("[data-nav]").forEach((link) => {
      link.classList.toggle("active", link.dataset.nav === activeNavKey);
    });
    if (typeof window.syncNavPillCover === "function") window.syncNavPillCover(true);
  }

  async function syncRouteView() {
    stopCamera();
    currentRoute = parseLocation();
    applyQueryFromUrl();

    document.querySelectorAll(".route-view").forEach((sec) => {
      sec.classList.toggle("active", sec.dataset.view === currentRoute.view);
    });

    const isMapRoute = currentRoute.view === "home";
    const focus = isMapRoute ? focusListingFromUrl() : null;
    const enteringFreshMap = isMapRoute && !mapInitialized && !(focus && focus.zone);
    document.body.classList.toggle("map-route", isMapRoute);
    if (!isMapRoute) {
      document.body.classList.remove("map-intro-active");
      document.body.classList.add("map-intro-settled");
    } else if (enteringFreshMap) {
      document.body.classList.add("map-intro-active");
      document.body.classList.remove("map-intro-settled");
    }

    const activeNavKey = currentRoute.view === "batchDetail" ? "batches" : currentRoute.view;
    document.querySelectorAll("[data-nav]").forEach((link) => {
      link.classList.toggle("active", link.dataset.nav === activeNavKey);
    });
    if (typeof window.syncNavPillCover === "function") window.syncNavPillCover();

    const titles = {
      home: "Map — Plate Relay",
      batches: "Food available now — Plate Relay",
      batchDetail: `Batch #PR-${String(currentRoute.batchId || "").padStart(3, "0")} Inspector — Plate Relay`,
      donor: "Donor Portal — Plate Relay",
      receiver: "Receiver Portal — Plate Relay",
      audit: "Audit Trail & Receipts — Plate Relay",
    };
    document.title = titles[currentRoute.view] || "Plate Relay";

    if (currentRoute.view === "home" && window.PlateRelayMap) {
      ensureMapInitialized(Boolean(focus && focus.zone));
      window.PlateRelayMap.ensureRunning();
      renderHomeHud();
      if (focus && focus.zone) window.PlateRelayMap.focusZone(focus.zone);
    } else if (currentRoute.view === "batchDetail") {
      await loadBatchInspector(currentRoute.batchId);
    } else if (currentRoute.view === "batches") {
      await Promise.all([loadBatchesAndLists(), loadDemands(), loadStatsAndEnforcement()]);
      renderBatchesBoard();
    } else if (currentRoute.view === "donor") {
      renderDonorRoleContext();
      await Promise.all([loadProfile("donor"), loadMyListings(), loadRecovery(), loadAdminProfiles()]);
    } else if (currentRoute.view === "receiver") {
      renderReceiverRoleContext();
      await Promise.all([loadProfile("receiver"), loadDemands(), loadHistory()]);
    } else if (currentRoute.view === "audit") {
      await loadAuditAndReceipts();
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  document.addEventListener("click", (e) => {
    const link = e.target.closest("a[data-route-link]");
    if (!link) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.target === "_blank") return;
    e.preventDefault();
    navigateTo(link.getAttribute("href"));
  });

  window.addEventListener("popstate", syncRouteView);

  // ---- Urgency & Semantic Badge Helpers ---------------------------------
  function formatCountdown(deadlineIso) {
    const diff = new Date(deadlineIso).getTime() - getAppNowMs();
    if (diff <= 0) return { text: "Window closed", urgent: true };
    const mins = Math.floor(diff / 60000);
    const secs = Math.floor((diff % 60000) / 1000);
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    const text = hrs > 0 ? `${hrs}h ${String(remMins).padStart(2, "0")}m` : `${remMins}m ${String(secs).padStart(2, "0")}s`;
    return { text, urgent: mins < 30 };
  }

  const UI_ICONS = {
    inspect: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
    race: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>`,
    flag: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>`,
    receipt: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16l3-2 3 2 3-2 3 2 3-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
    cancel: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
    missed: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  };

  function sigPill(label, dot = "green", tip = "", activeGreen = false) {
    const tipAttr = tip ? ` data-tip="${escapeHtml(tip)}"` : "";
    return `<span class="status-badge ${activeGreen ? "active-green" : ""}"${tipAttr}><span class="sig-dot ${dot}" aria-hidden="true"></span>${escapeHtml(label)}</span>`;
  }

  function kvRow(label, valueHtml) {
    return `<div class="kv-row"><span class="kv-k">${escapeHtml(label)}</span><span class="kv-v">${valueHtml}</span></div>`;
  }

  function getWindowUrgencyInfo(l) {
    const nowMs = getAppNowMs();
    const startMs = new Date(l.pickup_start || l.created_at).getTime();
    const deadlineMs = new Date(l.pickup_deadline).getTime();
    const expiresMs = new Date(l.expires_at || l.pickup_deadline).getTime();
    const preparedMs = new Date(l.prepared_at).getTime();

    const holdingMins = Math.max(0, Math.floor((nowMs - preparedMs) / 60000));
    const remWindowSec = Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));
    const remExpirySec = Math.max(0, Math.floor((expiresMs - nowMs) / 1000));
    const expired = Boolean(l.flagged_unsafe || l.status === "expired" || remWindowSec <= 0 || remExpirySec <= 0);
    const upcoming = !expired && nowMs < startMs;

    let level = "normal";
    let badgeText = l.status === "collected" ? "Picked Up" : l.status === "claimed" ? "Claimed" : "Open";
    let dot = "green";

    if (l.flagged_unsafe || l.status === "cancelled") {
      level = "removed";
      badgeText = "Removed";
      dot = "crimson";
    } else if (l.status === "collected") {
      level = "collected";
      badgeText = "Picked Up";
      dot = "green";
    } else if (expired) {
      level = "expired";
      badgeText = "Expired";
      dot = "crimson";
    } else if (upcoming) {
      const minsToOpen = Math.max(1, Math.ceil((startMs - nowMs) / 60000));
      level = "upcoming";
      badgeText = `Opens ${minsToOpen}m`;
      dot = "amber";
    } else if (remWindowSec <= 15 * 60) {
      level = "critical";
      badgeText = `<15m`;
      dot = "crimson";
    } else if (remWindowSec <= 30 * 60) {
      level = "warning";
      badgeText = `<30m`;
      dot = "amber";
    }

    const totalMs = Math.max(60000, deadlineMs - startMs);
    const remainingRatio = Math.max(0, Math.min(1, (deadlineMs - nowMs) / totalMs));
    return { level, badgeText, dot, badgeClass: level === "normal" || level === "collected" ? "active-green" : "", expired, upcoming, holdingMins, remainingRatio };
  }

  function renderListingBadges(l) {
    const badges = [];
    if (l.is_sample) badges.push(sigPill("Sample", "green", "Synthetic mock batch for demonstration"));
    if (l.flagged_unsafe) badges.push(sigPill("Unsafe", "crimson", l.unsafe_reason || "Flagged unsafe and removed"));
    if (l.relist_count > 0) badges.push(sigPill(`Relist ${l.relist_count}×`, "amber", l.last_recovery_reason || "Reopened after no-show"));
    if (l.safety_badge === "not_verified") {
      const detail = (l.safety_reasons || []).map(humanize).join(", ");
      badges.push(sigPill("Safety not verified", "amber", `${detail}. Plate Relay does not certify food safety.`));
    } else if (l.donor_details_reviewed) {
      badges.push(sigPill("Details reviewed", "green", "Admin checked typed registration details (not a food inspection)"));
    }
    return badges.join(" ");
  }

  // ---- Zones & Demand Helpers -------------------------------------------
  async function loadZones() {
    if (zonesCache) return zonesCache;
    const data = await api("/api/zones");
    zonesCache = data;
    const noticeEl = document.getElementById("zoneMockNotice");
    if (noticeEl) noticeEl.textContent = data.notice || "Mock localities for demonstration only.";
    const hubNotice = document.getElementById("hubMockNotice");
    if (hubNotice) {
      hubNotice.textContent = "Map tiles use OpenStreetMap / Globe projection; donor & receiver pins remain synthetic [SAMPLE] data (no live GPS).";
    }

    const fillSelect = (id, includeAll) => {
      const sel = document.getElementById(id);
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = includeAll ? `<option value="">All localities (mock)</option>` : "";
      for (const r of data.regions || []) {
        const group = document.createElement("optgroup");
        group.label = r.name;
        for (const z of r.zones || []) {
          const opt = document.createElement("option");
          opt.value = z.id;
          opt.textContent = z.name;
          group.appendChild(opt);
        }
        sel.appendChild(group);
      }
      if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
    };

    fillSelect("zoneFilter", true);
    fillSelect("demandZone", false);
    fillSelect("postZoneSelect", false);
    applyQueryFromUrl();
    return data;
  }

  function zoneLabel(zoneId, regionId) {
    for (const r of zonesCache?.regions || []) {
      const z = (r.zones || []).find((x) => x.id === zoneId);
      if (z) return `${z.name} (${r.name.replace(" (mock)", "")})`;
    }
    return [zoneId, regionId].filter(Boolean).map(humanize).join(", ") || "Main Campus";
  }

  function getZoneQueryParams() {
    const zone = document.getElementById("zoneFilter")?.value || "";
    if (!zone) return "";
    const wider = document.getElementById("widerRegionToggle")?.checked;
    return `zone=${encodeURIComponent(zone)}&scope=${wider ? "region" : "local"}`;
  }

  function matchingDemandsForBatch(batch) {
    return openDemands.filter((d) => {
      const zoneMatch = !batch.zone || !d.zone || d.zone === batch.zone || d.region === batch.region;
      const dietMatch = d.diet === "any" || d.diet === batch.diet;
      return zoneMatch && dietMatch;
    });
  }

  // ---- Users & Role Switcher --------------------------------------------
  function updateUserBadge() {
    const badge = document.getElementById("userBadge");
    if (!badge) return;
    if (!currentUser) { badge.textContent = ""; return; }
    const st = currentUser.blocked ? "Blocked" : currentUser.approved ? "Approved" : "Pending";
    const dot = currentUser.blocked ? "crimson" : currentUser.approved ? "green" : "amber";
    badge.innerHTML = `<span class="sig-dot ${dot}"></span>${escapeHtml(humanize(currentUser.role))} · ${st}`;
    badge.className = `status-badge ${currentUser.approved && !currentUser.blocked ? "active-green" : ""}`;
    applyRoleNav();
  }

  // Navigation shows each role only the pages it can use (the server enforces the same rules).
  function applyRoleNav() {
    const role = currentUser?.role || null;
    const allowed = {
      home: true,
      batches: true,
      donor: ["canteen", "admin"].includes(role),
      receiver: ["agency", "individual", "admin"].includes(role),
      audit: ["canteen", "agency", "admin"].includes(role),
    };
    document.querySelectorAll(".pr-nav-pills [data-nav]").forEach((a) => {
      a.classList.toggle("hidden", allowed[a.dataset.nav] === false);
    });
    document.querySelectorAll('#batchesView .page-head a[href="/donor"]').forEach((a) => a.classList.toggle("hidden", !allowed.donor));
    if (typeof window.syncNavPillCover === "function") window.syncNavPillCover(true);
  }

  function canClaimBatch(l) {
    if (!currentUser || currentUser.blocked) return false;
    if (currentUser.role === "agency") return true;
    return currentUser.role === "individual" && currentUser.approved && Boolean(l.individual_claim_eligible);
  }

  function switchDemoUserByRole(role) {
    if (authMode !== "demo") return;
    const candidate = users.find((u) => u.role === role && u.approved && !u.blocked) || users.find((u) => u.role === role);
    if (!candidate) return;
    currentUser = candidate;
    localStorage.setItem(USER_STORAGE_KEY, String(candidate.id));
    const sel = document.getElementById("userSelect");
    if (sel) sel.value = String(candidate.id);
    updateUserBadge();
    refreshAllViews();
  }
  window.switchDemoUserByRole = switchDemoUserByRole;

  async function loadUsers() {
    if (authMode === "real") {
      // In real mode the directory is admin-only; non-admins never see it.
      if (currentUser && currentUser.role === "admin") {
        try {
          users = await api("/api/users");
        } catch (err) {
          users = [];
          if (err.status !== 403) console.warn("Could not load users", err);
        }
      } else {
        users = [];
      }
      try {
        const countsRes = await api("/api/directory-counts");
        publicCounts = countsRes.users || { canteen: 0, agency: 0, admin: 0 };
      } catch (_err) {
        // Ignore aggregate fetch issues when bootstrapping.
      }
      renderAdminUsers();
      return;
    }
    users = await api("/api/users");
    const sel = document.getElementById("userSelect");
    if (sel) {
      sel.innerHTML = users
        .map((u) => `<option value="${u.id}">${escapeHtml(u.name)} — ${escapeHtml(humanize(u.role))}</option>`)
        .join("");
    }
    const savedId = Number(localStorage.getItem(USER_STORAGE_KEY));
    if (savedId && users.some((u) => u.id === savedId)) {
      currentUser = users.find((u) => u.id === savedId);
    } else if (currentUser) {
      currentUser = users.find((u) => u.id === currentUser.id) || users[0];
    } else {
      currentUser = users.find((u) => u.role === "agency" && u.approved) || users[0];
    }
    if (currentUser) localStorage.setItem(USER_STORAGE_KEY, String(currentUser.id));
    if (sel && currentUser) sel.value = String(currentUser.id);
    updateUserBadge();
    renderAdminUsers();
  }

  // ---- Authentication (server-side sessions; demo role-switch is opt-in) ----
  function updateAuthUI() {
    const demo = authMode === "demo";
    document.getElementById("authLabel")?.classList.toggle("hidden", !demo);
    document.getElementById("userSelect")?.classList.toggle("hidden", !demo);
    document.getElementById("userBadge")?.classList.toggle("hidden", !demo);
    document.getElementById("authActions")?.classList.toggle("hidden", demo);
    if (demo) {
      const who = document.getElementById("authWho");
      if (who) who.textContent = "";
      document.getElementById("authBtn")?.classList.remove("hidden");
      document.getElementById("logoutBtn")?.classList.add("hidden");
    } else if (currentUser) {
      const who = document.getElementById("authWho");
      if (who) who.textContent = `${currentUser.name} · ${humanize(currentUser.role)}`;
      document.getElementById("authBtn")?.classList.add("hidden");
      document.getElementById("logoutBtn")?.classList.remove("hidden");
    } else {
      const who = document.getElementById("authWho");
      if (who) who.textContent = "Not signed in";
      document.getElementById("authBtn")?.classList.remove("hidden");
      document.getElementById("logoutBtn")?.classList.add("hidden");
    }
    applyRoleNav();
  }

  function setAuthTab(mode) {
    document.getElementById("authTabLogin")?.classList.toggle("active", mode === "login");
    document.getElementById("authTabRegister")?.classList.toggle("active", mode === "register");
    document.getElementById("loginForm")?.classList.toggle("hidden", mode !== "login");
    document.getElementById("registerForm")?.classList.toggle("hidden", mode !== "register");
  }

  function showAuthModal(mode = "login") {
    const modal = document.getElementById("authModal");
    if (!modal) return;
    modal.classList.remove("hidden");
    setAuthTab(mode);
    const err = document.getElementById("authError");
    if (err) { err.textContent = ""; err.classList.add("hidden"); }
    setTimeout(() => document.getElementById(mode === "login" ? "loginEmail" : "regEmail")?.focus(), 30);
  }

  function hideAuthModal() {
    document.getElementById("authModal")?.classList.add("hidden");
  }

  function showAuthError(message) {
    const err = document.getElementById("authError");
    if (!err) return;
    err.textContent = message;
    err.classList.remove("hidden");
  }

  async function afterAuth() {
    signedOut = false;
    updateAuthUI();
    updateUserBadge();
    await loadClock();
    await loadUsers();
    await refreshAllViews();
  }

  async function handleLogin(event) {
    event.preventDefault();
    showAuthError("");
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;
    try {
      const data = await api("/api/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      currentUser = data.user;
      csrfToken = data.csrf_token;
      hideAuthModal();
      await afterAuth();
      showToast(`Signed in as ${currentUser.name} (${humanize(currentUser.role)}).`);
    } catch (err) {
      showAuthError(friendlyError(err));
    }
  }

  async function handleRegister(event) {
    event.preventDefault();
    showAuthError("");
    const payload = {
      name: document.getElementById("regName").value.trim(),
      email: document.getElementById("regEmail").value.trim(),
      password: document.getElementById("regPassword").value,
      role: document.getElementById("regRole").value,
    };
    try {
      await api("/api/register", { method: "POST", body: JSON.stringify(payload) });
      document.getElementById("loginEmail").value = payload.email;
      document.getElementById("loginPassword").value = "";
      document.getElementById("regPassword").value = "";
      setAuthTab("login");
      showToast("Registration submitted and pending admin approval. You can sign in now.");
    } catch (err) {
      showAuthError(friendlyError(err));
    }
  }

  async function handleLogout() {
    try {
      await api("/api/logout", { method: "POST" });
    } catch (_err) {
      // Best effort: clear local state even if the session was already gone.
    }
    currentUser = null;
    csrfToken = null;
    signedOut = true;
    localStorage.removeItem(USER_STORAGE_KEY);
    updateAuthUI();
    updateUserBadge();
    await loadUsers();
    await refreshAllViews();
    showToast("Signed out.");
  }

  async function fetchAuthed(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    const method = (options.method || "GET").toUpperCase();
    if (authMode === "real") {
      options.credentials = "include";
      if (!["GET", "HEAD", "OPTIONS"].includes(method) && csrfToken) headers["X-CSRF-Token"] = csrfToken;
    } else if (currentUser) {
      headers["X-User-Id"] = String(currentUser.id);
    }
    return fetch(url, { ...options, headers });
  }

  // ---- Core Data Loaders & Sync -----------------------------------------
  async function loadBatchesAndLists() {
    if (authMode === "real" && !currentUser) {
      allBatches = [];
      window._hubBatches = [];
      const navCountEl = document.getElementById("navOpenCount");
      if (navCountEl) navCountEl.textContent = String(latestStats?.listings?.available || 0);
      return;
    }
    const zoneQs = getZoneQueryParams();
    const batchParams = new URLSearchParams(zoneQs);
    const statusSel = document.getElementById("batchStatusFilter")?.value || "all";
    const catSel = document.getElementById("batchCategoryFilter")?.value || "";
    const dietSel = document.getElementById("batchDietFilter")?.value || "";
    batchParams.set("status", statusSel);
    if (catSel) batchParams.set("category", catSel);
    if (dietSel) batchParams.set("diet", dietSel);

    const [filteredBatches, hubBatches] = await Promise.all([
      api(`/api/batches?${batchParams.toString()}`),
      api("/api/batches?status=all"),
    ]);
    allBatches = filteredBatches;
    window._hubBatches = hubBatches;
    rememberListingNames(hubBatches);

    const openCount = hubBatches.filter((b) => b.status === "available" && !b.flagged_unsafe).length;
    const navCountEl = document.getElementById("navOpenCount");
    if (navCountEl) navCountEl.textContent = String(openCount);
    if (typeof window.syncNavPillCover === "function") window.syncNavPillCover(true);
  }

  async function loadDemands() {
    if (authMode === "real" && !currentUser) {
      openDemands = [];
      renderBatchesDemandStrip();
      renderDemandsSection();
      return;
    }
    try {
      const zoneQs = getZoneQueryParams();
      openDemands = await api(`/api/demand${zoneQs ? `?${zoneQs}` : ""}`);
    } catch (_err) {
      openDemands = [];
    }
    renderBatchesDemandStrip();
    renderDemandsSection();
  }

  async function loadStatsAndEnforcement() {
    try {
      latestStats = await api("/api/stats");
    } catch (_err) {
      latestStats = null;
    }
    if (authMode === "real" && !currentUser) {
      latestEnforcement = null;
    } else {
      try {
        latestEnforcement = await api("/api/enforcement");
      } catch (_err) {
        latestEnforcement = null;
      }
    }

    const statsLine = document.getElementById("statsLine");
    if (statsLine && latestStats) {
      const c = latestStats.listings || {};
      statsLine.textContent = `Open ${c.available || 0} · Claimed ${c.claimed || 0} · Picked Up ${c.collected || 0} · Expired ${c.expired || 0} · Removed ${c.cancelled || 0} · Missed ${latestStats.missed_claims || 0}`;
    }
    if (authMode === "real" && !currentUser && latestStats?.listings) {
      const navCountEl = document.getElementById("navOpenCount");
      if (navCountEl) navCountEl.textContent = String(latestStats.listings.available || 0);
      if (typeof window.syncNavPillCover === "function") window.syncNavPillCover(true);
    }

    const enfLine = document.getElementById("enforcementLine");
    if (enfLine) {
      if (latestEnforcement) {
        const ec = latestEnforcement.counts || {};
        enfLine.textContent = `${latestEnforcement.simulation_mode ? "Sim Clock" : "Live"}: ${ec.urgent || 0} closing ≤${latestEnforcement.thresholds?.closing_soon_minutes || 30}m · ${ec.upcoming || 0} upcoming · ${ec.flagged_unsafe || 0} flagged unsafe · ${ec.expired || 0} expired`;
        enfLine.classList.remove("hidden");
      } else {
        enfLine.classList.add("hidden");
      }
    }
  }

  function derivePublicMapPartners(batches) {
    const mapById = new Map();
    (batches || []).forEach((b) => {
      if (b.canteen_id != null && !mapById.has(`c-${b.canteen_id}`)) {
        mapById.set(`c-${b.canteen_id}`, {
          id: b.canteen_id,
          name: b.canteen_name || "Canteen",
          role: "canteen",
          zone: b.zone || "main-campus",
          region: b.region || "central",
          approved: Boolean(b.donor_details_reviewed),
          blocked: false,
        });
      }
      const cl = b.latest_claim;
      if (cl && cl.agency_id != null && !mapById.has(`a-${cl.agency_id}`)) {
        mapById.set(`a-${cl.agency_id}`, {
          id: cl.agency_id,
          name: cl.agency_name || "Receiver NGO",
          role: "agency",
          zone: b.zone || "main-campus",
          region: b.region || "central",
          approved: true,
          blocked: false,
        });
      }
    });
    return Array.from(mapById.values());
  }

  async function refreshAllViews() {
    await loadZones();
    await Promise.all([
      loadBatchesAndLists(),
      loadDemands(),
      loadStatsAndEnforcement(),
      loadMyListings(),
      loadHistory(),
      loadRecovery(),
      loadAuditAndReceipts(),
      loadAdminProfiles(),
    ]);

    const batches = window._hubBatches || allBatches;
    pendingMapData = {
      users: users.length ? users : derivePublicMapPartners(batches),
      batches,
      demands: openDemands,
    };
    if (window.PlateRelayMap && mapInitialized) {
      window.PlateRelayMap.updateData(pendingMapData);
    }

    if (currentRoute.view === "home") renderHomeHud();
    if (currentRoute.view === "batches") renderBatchesBoard();
    if (currentRoute.view === "batchDetail" && currentRoute.batchId != null) {
      await loadBatchInspector(currentRoute.batchId);
    }
    if (currentRoute.view === "donor") {
      renderDonorRoleContext();
      await loadProfile("donor");
    }
    if (currentRoute.view === "receiver") {
      renderReceiverRoleContext();
      await loadProfile("receiver");
    }
  }

  // ---- Route 1: Map Hub HUD ---------------------------------------------
  function renderHomeHud() {
    const pool = window._hubBatches || allBatches || [];
    const open = pool.filter((b) => b.status === "available" && !b.flagged_unsafe);
    const claimed = pool.filter((b) => b.status === "claimed");
    const collected = pool.filter((b) => b.status === "collected");
    const urgent = open.filter((b) => {
      const uw = getWindowUrgencyInfo(b);
      return uw.level === "warning" || uw.level === "critical";
    });
    const issues = pool.filter((b) => b.status === "expired" || b.flagged_unsafe || b.recovery_needed);

    const sc = !pool.length && latestStats?.listings ? latestStats.listings : null;
    const openCount = sc ? (sc.available || 0) : open.length;
    const claimedCount = sc ? (sc.claimed || 0) : claimed.length;
    const collectedCount = sc ? (sc.collected || 0) : collected.length;
    const issueCount = sc ? ((sc.expired || 0) + (sc.cancelled || 0)) : issues.length;

    const donors = users.filter((u) => u.role === "canteen" && u.approved && !u.blocked);
    const receivers = users.filter((u) => u.role === "agency" && u.approved && !u.blocked);
    const donorCount = donors.length || publicCounts.canteen || 0;
    const receiverCount = receivers.length || publicCounts.agency || 0;
    const activeTotal = openCount + claimedCount;
    const demandQtyTotal = openDemands.reduce((acc, d) => acc + (Number(d.quantity) || 0), 0);

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };
    setTxt("hubOpenCount", openCount);
    setTxt("hubUrgentCount", urgent.length);
    setTxt("hubClaimedCount", claimedCount);
    setTxt("hubIssueCount", issueCount);
    setTxt("hubTotalActive", activeTotal);
    setTxt("hubUrgentDelta", `${urgent.length} urgent · ${collectedCount} collected`);
    setTxt("hubPartnerCountSub", `${donorCount} Donors · ${receiverCount} NGOs`);
    setTxt("hubDonorCountPill", `${donorCount} Donors`);
    setTxt("hubReceiverCountPill", `${receiverCount} Receivers`);
    setTxt("hubPeakDemandQty", demandQtyTotal);

    const stabilityEl = document.getElementById("hubStabilityPill");
    if (stabilityEl) {
      const denom = Math.max(1, activeTotal + issueCount);
      const healthyRatio = Math.max(0.14, Math.min(0.86, (openCount + collectedCount - urgent.length * 0.4) / denom));
      stabilityEl.style.left = `${Math.round(healthyRatio * 100)}%`;
    }

    const barsEl = document.getElementById("hubPulseBars");
    if (barsEl) {
      const liveSlots = Math.min(14, Math.max(2, activeTotal + collectedCount));
      barsEl.innerHTML = Array.from({ length: 14 }, (_, idx) =>
        `<span class="pulse-bar-seg ${idx < liveSlots ? "live" : ""}" style="height:${9 + ((idx * 6) % 14)}px;"></span>`
      ).join("");
    }

    const focused = focusListingFromUrl();
    const nextBatch = focused || open[0] || claimed[0] || pool[0];
    const heroCode = document.getElementById("heroBatchCode");
    const heroBadge = document.getElementById("heroUrgencyBadge");
    const heroBody = document.getElementById("heroBatchContent");
    if (heroBody && heroCode && heroBadge) {
      if (!nextBatch) {
        if (authMode === "real" && !currentUser) {
          heroCode.textContent = openCount ? `${openCount} OPEN` : "#PR-LOCKED";
          heroBadge.innerHTML = `<span class="sig-dot ${openCount ? "green" : "amber"}"></span>${openCount ? "Sign in" : "Idle"}`;
          heroBadge.className = `status-badge ${openCount ? "active-green" : ""}`;
          heroBody.innerHTML = `
            <div class="muted">${openCount ? `${openCount} open surplus batch${openCount === 1 ? "" : "es"} ready.` : "Sign in to view live batch details."}</div>
            <div class="hud-card-actions">
              <button type="button" class="btn primary btn-sm" data-open-auth="login">Sign in</button>
              <a href="/batches" data-route-link class="icon-btn-sm" aria-label="View batches" data-tip="Open Batches board">${UI_ICONS.inspect}</a>
            </div>
          `;
        } else {
          heroCode.textContent = "#PR-NONE";
          heroBadge.innerHTML = `<span class="sig-dot"></span>Idle`;
          heroBody.innerHTML = `
            <div class="muted">No active surplus</div>
            <div class="hud-card-actions">
              <button type="button" class="btn primary btn-sm" onclick="document.getElementById('loadDemoScenariosBtn')?.click()">Load Demo</button>
            </div>
          `;
        }
      } else {
        const uw = getWindowUrgencyInfo(nextBatch);
        const cd = formatCountdown(nextBatch.pickup_deadline);
        heroCode.textContent = `#PR-${String(nextBatch.id).padStart(3, "0")}`;
        heroBadge.innerHTML = `<span class="sig-dot ${uw.dot}"></span>${escapeHtml(uw.badgeText)}`;
        heroBadge.className = `status-badge ${uw.badgeClass}`;
        const pct = Math.max(8, Math.round(uw.remainingRatio * 100));
        heroBody.innerHTML = `
          <div style="font-weight:700;font-size:0.9rem;">${escapeHtml(nextBatch.food_name)}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="kv-list">
            ${kvRow("Qty", `<span class="tabular-nums">${escapeHtml(nextBatch.quantity)}</span>`)}
            ${kvRow("Serves", escapeHtml(servesText(nextBatch)))}
            ${kvRow("Window", `<span class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(nextBatch.pickup_deadline)}">${nextBatch.status === "collected" ? "Picked Up" : cd.text}</span>`)}
            ${kvRow("Deadline", `<span class="tabular-nums">${fmtDate(nextBatch.pickup_deadline)}</span>`)}
            ${kvRow("Donor", escapeHtml(nextBatch.canteen_name))}
            ${kvRow("Zone", escapeHtml(zoneLabel(nextBatch.zone, nextBatch.region)))}
            ${kvRow("Location", escapeHtml(nextBatch.location))}
            ${kvRow("Status", escapeHtml(humanize(nextBatch.status)))}
            ${kvRow("Allergens", nextBatch.allergens?.length ? escapeHtml(nextBatch.allergens.join(", ")) : "None")}
          </div>
          <div class="next-step"><strong>Next:</strong> ${escapeHtml(nextStepText(nextBatch))}</div>
          <div class="badge-row">${renderListingBadges(nextBatch)}</div>
          <div class="hud-card-actions">
            <a href="/batches/${nextBatch.id}" data-route-link class="btn primary btn-sm" data-tip="Inspect locks & recovery">Inspect</a>
            <a href="/batches" data-route-link class="icon-btn-sm" aria-label="View all batches" data-tip="View all ${pool.length} batches">${UI_ICONS.inspect}</a>
          </div>
        `;
      }
    }
  }

  function renderSelectedPinInspector(user) {
    const titleEl = document.getElementById("pinInspectorTitle");
    const bodyEl = document.getElementById("pinInspectorBody");
    if (!titleEl || !bodyEl) return;
    if (!user) {
      titleEl.textContent = "Select a map pin";
      bodyEl.innerHTML = `<p class="muted">Click any Donor or Receiver marker.</p>`;
      return;
    }

    const pool = window._hubBatches || allBatches || [];
    const isDonor = user.role === "canteen";
    titleEl.textContent = user.name;
    const stDot = user.blocked ? "crimson" : user.approved ? "green" : "amber";
    const stText = user.blocked ? "Blocked" : user.approved ? "Verified" : "Pending";

    if (isDonor) {
      const batches = pool.filter((b) => b.canteen_id === user.id && (b.status === "available" || b.status === "claimed"));
      const batchRows = batches.slice(0, 2).map((b) => `
        <a href="/batches/${b.id}" data-route-link class="kv-row" style="text-decoration:none;">
          <span class="kv-k" style="color:var(--green);">${escapeHtml(b.food_name)}</span>
          <span class="kv-v tabular-nums">${escapeHtml(b.quantity)}</span>
        </a>
      `).join("");
      bodyEl.innerHTML = `
        <div class="kv-list">
          ${kvRow("Role", `Donor · ${sigPill(stText, stDot)}`)}
          ${kvRow("Zone", escapeHtml(zoneLabel(user.zone, user.region)))}
          ${batchRows}
        </div>
        <div class="hud-card-actions">
          <a href="/batches?zone=${encodeURIComponent(user.zone || "")}" data-route-link class="btn primary btn-sm" data-tip="Open batches in ${escapeHtml(zoneLabel(user.zone, user.region))}">Zone Batches</a>
        </div>
      `;
    } else {
      const claims = pool.filter((b) => b.latest_claim?.agency_id === user.id && b.latest_claim?.status === "active");
      const demands = openDemands.filter((d) => d.agency_id === user.id);
      bodyEl.innerHTML = `
        <div class="kv-list">
          ${kvRow("Role", `Receiver · ${sigPill(stText, stDot)}`)}
          ${kvRow("Zone", escapeHtml(zoneLabel(user.zone, user.region)))}
          ${kvRow("Claims / Demands", `<span class="tabular-nums">${claims.length} / ${demands.length}</span>`)}
        </div>
        <div class="hud-card-actions">
          <a href="/batches?zone=${encodeURIComponent(user.zone || "")}" data-route-link class="btn primary btn-sm" data-tip="Open batches near receiver">Zone Batches</a>
          <a href="/receiver" data-route-link class="icon-btn-sm" aria-label="Receiver portal" data-tip="Open Receiver Portal">${UI_ICONS.inspect}</a>
        </div>
      `;
    }
  }

  // ---- Route 2: Batches Board (/batches) --------------------------------
  function renderBatchesDemandStrip() {
    const strip = document.getElementById("batchesDemandStrip");
    if (!strip) return;
    if (!openDemands.length) {
      strip.innerHTML = `<span class="muted">No active demands</span>`;
      return;
    }
    strip.innerHTML = openDemands
      .map((d) => `<span class="demand-tag-chip tabular-nums" data-tip="${escapeHtml(zoneLabel(d.zone, d.region))}"><strong>${escapeHtml(d.agency_name)}</strong> · ${d.quantity} ${escapeHtml(d.unit)} (${escapeHtml(humanize(d.diet))})</span>`)
      .join("");
  }

  // ---- Food list helpers ----------------------------------------------
  // "Serves" only uses stored data: a number of plates/meals/portions in the quantity, else "plates".
  function servesText(l) {
    const m = String(l.quantity || "").match(/(\d+)\s*(plates?|meals?|portions?|servings?|boxes?|packets?)/i);
    if (m) return `About ${m[1]} ${/box|packet/i.test(m[2]) ? m[2].toLowerCase() : "plates"}`;
    return "Plates (see quantity)";
  }

  function nextStepText(l) {
    const role = currentUser?.role;
    if (!currentUser) return "Sign in to claim, post or request food.";
    if (l.status !== "available") return l.status === "claimed" ? "Claimed: waiting for pickup with the receiver's code." : `This batch is ${humanize(l.status).toLowerCase()}.`;
    if (role === "agency") return currentUser.approved ? "Claim it before the deadline, then collect with your 4-digit pickup code." : "Your account needs admin approval before you can claim.";
    if (role === "canteen") return currentUser.id === l.canteen_id ? "Your listing: confirm the pickup with the receiver's code." : "Another donor's listing.";
    if (role === "individual") return l.individual_claim_eligible && currentUser.approved
      ? "You may claim this small batch (10 plates or fewer), or offer to help."
      : "Offer to help, or post a food request on the Receiver page.";
    if (role === "admin") return "Watch the deadline; flag the batch if it is unsafe.";
    return "Browse only.";
  }

  function renderRoleHint() {
    const el = document.getElementById("roleHint");
    if (!el) return;
    const role = currentUser?.role;
    el.textContent = !currentUser ? "Browse food available now. Sign in to claim, post or request food."
      : role === "canteen" ? "Donor: post surplus on the Donor page, then confirm each pickup with the receiver's code."
      : role === "agency" ? "Receiver organisation: claim a batch before its deadline and collect it with your pickup code."
      : role === "individual" ? "Individual: browse food, post a food request or offer to help."
      : role === "admin" ? "Admin: approve accounts and profiles, and watch urgent or flagged batches."
      : "";
  }

  function focusListingFromUrl() {
    const id = Number(new URLSearchParams(window.location.search).get("listing"));
    if (!id) return null;
    const pool = window._hubBatches || allBatches || [];
    return pool.find((b) => b.id === id) || null;
  }

  function renderBatchesBoard() {
    renderRoleHint();
    const grid = document.getElementById("listingsGrid");
    if (!grid) return;

    const search = (document.getElementById("batchSearchInput")?.value || "").trim().toLowerCase();
    const matchDemandOnly = Boolean(document.getElementById("matchDemandOnlyToggle")?.checked);

    const visible = allBatches.filter((b) => {
      if (search) {
        const hay = `${b.food_name} ${b.canteen_name} ${b.location} ${(b.allergens || []).join(" ")} ${b.zone || ""}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      if (matchDemandOnly && matchingDemandsForBatch(b).length === 0) return false;
      return true;
    });

    if (!visible.length) {
      grid.innerHTML = authMode === "real" && !currentUser
        ? signInEmptyState("Sign in to browse surplus batches", "Live listings, pickup windows, and claiming actions require an authenticated session.")
        : emptyState("No matching batches", "Adjust filters or Load Demo.");
      return;
    }

    const isAgency = currentUser?.role === "agency";
    grid.innerHTML = visible
      .map((l) => {
        const cd = formatCountdown(l.pickup_deadline);
        const uw = getWindowUrgencyInfo(l);
        const isOwner = currentUser?.role === "canteen" && currentUser?.id === l.canteen_id;
        const canFlag = (isOwner || currentUser?.role === "admin") && ["available", "claimed"].includes(l.status) && !l.flagged_unsafe;
        const claimLocked = Boolean(l.claiming_locked || uw.expired || l.status !== "available");
        const canRace = l.status === "available" && !claimLocked && (simClock.simulationMode || currentUser?.role === "admin") && ["admin", "canteen", "agency"].includes(currentUser?.role);
        const matched = matchingDemandsForBatch(l);
        const heldHrs = Math.floor(uw.holdingMins / 60);
        const heldRem = uw.holdingMins % 60;
        const heldText = heldHrs > 0 ? `${heldHrs}h ${heldRem}m` : `${uw.holdingMins}m`;

        return `
          <article class="card batch-card">
            <div class="card-top">
              <div>
                <div class="mono-id muted">#PR-${String(l.id).padStart(3, "0")} · v${l.lock_version || 1}</div>
                <a href="/batches/${l.id}" data-route-link class="batch-title-link">${escapeHtml(l.food_name)}</a>
              </div>
              <span class="status-badge ${uw.badgeClass}" data-urgency-listing="${l.id}"><span class="sig-dot ${uw.dot}"></span>${escapeHtml(l.audit_status || uw.badgeText)}</span>
            </div>

            <div class="countdown-bar">
              <span class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(l.pickup_deadline)}">${l.status === "collected" ? "Picked Up" : cd.text}</span>
              <span class="muted tabular-nums">${escapeHtml(l.quantity)} · ${escapeHtml(humanize(l.category || "cooked"))}</span>
            </div>

            <div class="badge-row">
              ${renderListingBadges(l)}
              ${matched.length ? sigPill(`${matched.length} demand`, "green", "Matches open receiver demand tag", true) : ""}
              ${l.recovery_needed ? sigPill("Recovery", "crimson", "Missed pickup pending recovery") : ""}
            </div>

            ${l.window_caution ? `<div class="window-caution-box">${escapeHtml(l.window_caution)}</div>` : ""}

            <div class="kv-list">
              ${kvRow("Quantity", `<span class="tabular-nums">${escapeHtml(l.quantity)}</span>`)}
              ${kvRow("Serves", escapeHtml(servesText(l)))}
              ${kvRow("Donor", escapeHtml(l.canteen_name))}
              ${kvRow("Zone", escapeHtml(zoneLabel(l.zone, l.region)))}
              ${kvRow("Status", escapeHtml(humanize(l.status)))}
              ${kvRow("Allergens", l.allergens?.length ? escapeHtml(l.allergens.join(", ")) : "None")}
              ${kvRow("Held", `<span class="tabular-nums">${heldText}</span>`)}
              ${kvRow("Location", escapeHtml(l.location))}
              ${kvRow("Deadline", `<span class="tabular-nums">${fmtDate(l.pickup_deadline)}</span>`)}
              ${l.latest_claim ? kvRow("Claimed By", `${escapeHtml(l.latest_claim.agency_name)}${l.my_pickup_code ? ` · <span class="pickup-code">${escapeHtml(l.my_pickup_code)}</span>` : ""}`) : ""}
            </div>
            <div class="next-step"><strong>Next:</strong> ${escapeHtml(nextStepText(l))}</div>

            <div class="card-actions" style="margin-top:auto;padding-top:4px;">
              ${canClaimBatch(l) && l.status === "available" ? `<button type="button" class="btn primary btn-sm" data-claim-btn="${l.id}" ${claimLocked ? "disabled" : ""} onclick="openClaimModal(${l.id}, null, ${l.lock_version || 1})" data-tip="Claim with acceptance checklist">${claimLocked ? "Locked" : "Claim"}</button>` : ""}
              <a href="/map?listing=${l.id}" data-route-link class="btn secondary btn-sm" data-tip="Open the map focused on this batch">Inspect</a>
              <a href="/batches/${l.id}" data-route-link class="icon-btn-sm" aria-label="Full record" data-tip="Full record: lock, recovery & audit">${UI_ICONS.inspect}</a>
              ${canRace ? `<button type="button" class="icon-btn-sm" aria-label="Simulate Race" data-tip="Simulate 2-Agency Atomic Race" onclick="simulateCompetingRace(${l.id})">${UI_ICONS.race}</button>` : ""}
              ${canFlag ? `<button type="button" class="icon-btn-sm" aria-label="Flag Unsafe" data-tip="Flag & remove unsafe/spoiled batch" onclick="openFlagUnsafeModal(${l.id})">${UI_ICONS.flag}</button>` : ""}
            </div>
          </article>
        `;
      })
      .join("");
  }

  // ---- Route 3: Batch Inspector (/batches/[id]) ------------------------
  async function loadBatchInspector(lid) {
    const container = document.getElementById("batchInspectorContainer");
    const titleEl = document.getElementById("inspectorTitle");
    const subEl = document.getElementById("inspectorSubtitle");
    if (!container) return;

    try {
      const canReadAudit = authMode === "demo" || Boolean(currentUser);
      const [batch, auditRes] = await Promise.all([
        api(`/api/listings/${lid}`),
        canReadAudit ? api(`/api/audit?listing_id=${lid}`).catch(() => ({ events: [] })) : Promise.resolve({ events: [] }),
      ]);
      activeInspectorBatch = batch;
      rememberListingNames([batch]);

      if (titleEl) titleEl.textContent = `#PR-${String(batch.id).padStart(3, "0")} · ${batch.food_name}`;
      if (subEl) subEl.textContent = `${batch.canteen_name} · ${zoneLabel(batch.zone, batch.region)} · v${batch.lock_version || 1}`;

      const uw = getWindowUrgencyInfo(batch);
      const cd = formatCountdown(batch.pickup_deadline);
      const isAgency = currentUser?.role === "agency";
      const isOwner = currentUser?.role === "canteen" && currentUser?.id === batch.canteen_id;
      const isAdmin = currentUser?.role === "admin";
      const canRecover = (isOwner || isAdmin) && batch.recovery_needed;
      const claimLocked = Boolean(batch.claiming_locked || uw.expired || batch.status !== "available");
      const rec = batch.recovery || {};
      const evs = auditRes.events || [];
      const isCollected = batch.status === "collected";
      const isClaimed = batch.status === "claimed" || isCollected;

      container.innerHTML = `
        <div class="lifecycle-stepper" aria-label="Batch lifecycle">
          <div class="step-node ${batch.checklist_accepted ? "done" : "active"}">
            <span class="step-num">1</span>
            <span>Open Window</span>
          </div>
          <div class="step-node ${isClaimed ? "done" : "active"}">
            <span class="step-num">2</span>
            <span>Lock v${batch.lock_version || 1}</span>
          </div>
          <div class="step-node ${isCollected ? "done" : batch.status === "claimed" ? "active" : ""}">
            <span class="step-num">3</span>
            <span>Handover Code</span>
          </div>
          <div class="step-node ${isCollected ? "done" : ""}">
            <span class="step-num">4</span>
            <span>${isCollected ? "Receipt Sealed" : batch.recovery_needed ? "Recovery" : "Audit"}</span>
          </div>
        </div>

        <div class="stack-col">
          <section class="card">
            <div class="card-top">
              <h2>${escapeHtml(batch.food_name)}</h2>
              <div class="card-actions">
                <span class="status-badge ${uw.badgeClass}"><span class="sig-dot ${uw.dot}"></span>${escapeHtml(batch.audit_status || uw.badgeText)}</span>
                ${renderListingBadges(batch)}
              </div>
            </div>
            ${batch.photo_url ? `<img class="listing-photo" src="${escapeHtml(batch.photo_url)}" alt="${escapeHtml(batch.food_name)}" style="margin-bottom:10px;" />` : ""}
            ${batch.photo_url && batch.photo_capture ? `<p class="capture-meta">${escapeHtml(batch.photo_capture.label || "Captured in app")} · ${fmtDate(batch.photo_capture.captured_at)}${batch.photo_capture.approx_lat != null ? ` · approx. ${Number(batch.photo_capture.approx_lat).toFixed(2)}°, ${Number(batch.photo_capture.approx_lng).toFixed(2)}°` : ""} · location reported by the device</p>` : ""}
            ${batch.window_caution ? `<div class="window-caution-box" style="margin-bottom:8px;">${escapeHtml(batch.window_caution)}</div>` : ""}
            <div class="kv-list">
              ${kvRow("Quantity", `<span class="tabular-nums">${escapeHtml(batch.quantity)}</span>`)}
              ${kvRow("Type", `${escapeHtml(humanize(batch.category))} · ${batch.diet === "veg" ? "Veg" : "Non-veg"}`)}
              ${kvRow("Donor", escapeHtml(batch.canteen_name))}
              ${kvRow("Location", escapeHtml(batch.location))}
              ${kvRow("Prepared", `<span class="tabular-nums">${fmtDate(batch.prepared_at)}</span>`)}
              ${kvRow("Pickup Window", `<span class="tabular-nums">${fmtDate(batch.pickup_start)} &rarr; ${fmtDate(batch.pickup_deadline)}</span>`)}
              ${kvRow("Hard Expiry", `<span class="tabular-nums">${fmtDate(batch.expires_at)}</span>`)}
              ${kvRow("Countdown", `<span class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(batch.pickup_deadline)}">${isCollected ? "Picked Up" : cd.text}</span>`)}
              ${kvRow("Allergens", batch.allergens?.length ? escapeHtml(batch.allergens.join(", ")) : "None")}
              ${kvRow("Checklist", batch.checklist_accepted ? "Ticked (not inspected)" : "Not ticked")}
            </div>
          </section>

          <section class="card">
            <div class="card-top">
              <div style="display:flex;align-items:center;gap:6px;">
                <h3>No-Show Recovery</h3>
                <button type="button" class="icon-btn-sm" aria-label="Recovery buffer info" data-tip="Relisting permitted only if >=15m buffer remains before hard expiry (max 3 relists).">?</button>
              </div>
              ${sigPill(`Relist ${batch.relist_count || 0}/3`, rec.can_relist ? "green" : "amber")}
            </div>
            <div class="buffer-meter">
              ${kvRow("Remaining Buffer", `<strong class="tabular-nums">${rec.remaining_buffer_minutes ?? 0}m</strong>`)}
              ${rec.block_reason ? `<div class="muted" style="margin-top:4px;">${escapeHtml(rec.block_reason)}</div>` : ""}
            </div>
            ${canRecover ? `
              <div class="stack" style="margin-top:8px;">
                <input type="text" id="inspectorRecoveryReason" value="${escapeHtml(rec.can_relist ? "No-show recovery; reopening" : (rec.block_reason || "Expired past safe buffer"))}" />
                <div class="card-actions">
                  ${rec.can_relist ? `<button type="button" class="btn primary btn-sm" onclick="recoverBatchFromInspector(${batch.id}, 'relist')">Relist OPEN</button>` : ""}
                  <button type="button" class="btn secondary btn-sm" onclick="recoverBatchFromInspector(${batch.id}, 'expire')">Mark Expired</button>
                </div>
              </div>
            ` : ""}
          </section>
        </div>

        <div class="stack-col">
          <section class="card">
            <div class="card-top">
              <div style="display:flex;align-items:center;gap:6px;">
                <h3>Atomic Lock</h3>
                <button type="button" class="icon-btn-sm" aria-label="Lock explanation" data-tip="Optimistic lock_version + SQLite unique active-claim index guarantee only one agency wins concurrent claims.">?</button>
              </div>
              <span class="status-badge mono-id">v${batch.lock_version || 1}</span>
            </div>
            <div class="lock-meter">
              ${kvRow("State", `<span class="transition-pill">${escapeHtml(batch.audit_status)}</span>`)}
              ${batch.latest_claim ? kvRow("Holder", `${escapeHtml(batch.latest_claim.agency_name)} (${escapeHtml(humanize(batch.latest_claim.status))})`) : kvRow("Holder", "Unclaimed")}
              ${batch.my_pickup_code ? kvRow("Your Code", `<span class="pickup-code">${escapeHtml(batch.my_pickup_code)}</span>`) : ""}
            </div>
            <div class="card-actions" style="margin-top:8px;">
              ${batch.status === "available" && !claimLocked && ["admin", "canteen", "agency"].includes(currentUser?.role) ? `<button type="button" class="btn secondary btn-sm" data-tip="Simulate 2 competing agencies racing" onclick="simulateCompetingRace(${batch.id})">${UI_ICONS.race} <span>Simulate Race</span></button>` : ""}
              ${isCollected ? `<button type="button" class="btn primary btn-sm" data-tip="Open handover receipt" onclick="openReceiptModal(${batch.id})">${UI_ICONS.receipt} <span>Receipt</span></button>` : ""}
            </div>
          </section>

          <section class="card">
            <div class="card-top"><h3>Role Actions</h3></div>
            ${canClaimBatch(batch) && batch.status === "available" && !claimLocked ? `
              <div class="checklist-fieldset">
                <legend>Acceptance Checklist</legend>
                <label class="checkbox-line"><input type="checkbox" class="inspector-claim-check" /> Arrive before <span class="tabular-nums">${fmtDate(batch.pickup_deadline)}</span>.</label>
                <label class="checkbox-line"><input type="checkbox" class="inspector-claim-check" /> Clean insulated transport ready.</label>
                <label class="checkbox-line"><input type="checkbox" class="inspector-claim-check" /> Not food-safety certified.</label>
              </div>
              <button type="button" id="inspectorClaimBtn" class="btn primary btn-lg" style="margin-top:10px;" disabled onclick="submitInspectorClaim(${batch.id}, ${batch.lock_version || 1})">Confirm Claim (v${batch.lock_version || 1})</button>
            ` : ""}

            ${["agency", "individual"].includes(currentUser?.role) && batch.latest_claim?.agency_id === currentUser?.id && batch.latest_claim?.status === "active" ? `
              <div class="card-actions">
                <button type="button" class="btn secondary btn-sm" onclick="openReleaseModal(${batch.id})">Release Claim</button>
              </div>
            ` : ""}

            ${isOwner && batch.status === "claimed" ? `
              <div class="stack">
                <label>4-Digit Receiver Code
                  <input type="text" id="inspectorPickupCode" maxlength="4" inputmode="numeric" class="mono-input tabular-nums" placeholder="0000" />
                </label>
                <div class="card-actions">
                  <button type="button" class="btn primary btn-sm" onclick="confirmInspectorPickup(${batch.id})">Confirm Pickup</button>
                  <button type="button" class="btn secondary btn-sm" onclick="openMissedModal(${batch.id})" data-tip="Mark receiver no-show">${UI_ICONS.missed} <span>Missed</span></button>
                </div>
              </div>
            ` : ""}

            ${canVolunteer() && ["available", "claimed"].includes(batch.status) && !batch.flagged_unsafe ? `
              <details class="volunteer-inline">
                <summary>Offer to help with this batch</summary>
                <textarea id="inspectorVolunteerNote" maxlength="280" rows="2" placeholder="e.g. I can help carry trays at the pickup time"></textarea>
                <div class="form-inline-actions">
                  <button type="button" class="btn secondary btn-sm" onclick="offerHelpForListing(${batch.id})">Offer to help</button>
                  <span id="inspectorVolunteerMsg" class="muted" role="status"></span>
                </div>
                <p class="muted">Records your offer for the canteen to see; no automatic matching.</p>
              </details>
            ` : ""}
            ${isOwner ? `<div id="inspectorVolunteerOffers" class="stack" data-listing="${batch.id}"></div>` : ""}

            <div class="card-actions" style="margin-top:8px;">
              ${authMode === "real" && !currentUser ? `<button type="button" class="btn primary btn-sm" data-open-auth="login">Sign in to act</button>` : ""}
              ${isOwner && batch.status === "available" ? `<button type="button" class="icon-btn-sm" aria-label="Cancel Listing" data-tip="Cancel unclaimed batch" onclick="cancelListing(${batch.id})">${UI_ICONS.cancel}</button>` : ""}
              ${(isOwner || isAdmin) && ["available", "claimed"].includes(batch.status) && !batch.flagged_unsafe ? `<button type="button" class="icon-btn-sm" aria-label="Flag Unsafe" data-tip="Flag & remove unsafe/spoiled batch" onclick="openFlagUnsafeModal(${batch.id})">${UI_ICONS.flag}</button>` : ""}
            </div>
          </section>
        </div>

        <section class="card inspector-full">
          <div class="card-top">
            <h3>Batch Transitions</h3>
            <a href="/audit" data-route-link class="icon-btn-sm" aria-label="Open Audit Console" data-tip="Full append-only audit log">${UI_ICONS.receipt}</a>
          </div>
          <div class="stack">
            ${evs.length ? evs.map(renderAuditEventRow).join("") : emptyState("No transitions recorded")}
          </div>
        </section>
      `;

      const offersEl = document.getElementById("inspectorVolunteerOffers");
      if (offersEl) {
        api("/api/volunteer").then((offers) => {
          const here = offers.filter((o) => o.listing_id === batch.id && o.status === "open");
          offersEl.innerHTML = here.length
            ? `<h4 class="muted" style="margin:8px 0 2px;">Offers to help (${here.length})</h4>` + here.map((o) => `<div class="row-card"><div><strong>${escapeHtml(o.user_name)}</strong> <span class="badge neutral">${escapeHtml(humanize(o.user_role))}</span><div class="muted">${escapeHtml(o.note)}</div></div></div>`).join("")
            : "";
        }).catch(() => { offersEl.innerHTML = ""; });
      }

      document.querySelectorAll(".inspector-claim-check").forEach((cb) => {
        cb.addEventListener("change", () => {
          const allOk = [...document.querySelectorAll(".inspector-claim-check")].every((x) => x.checked);
          const btn = document.getElementById("inspectorClaimBtn");
          if (btn) btn.disabled = !allOk;
        });
      });
    } catch (err) {
      container.innerHTML = errorState(err, `batch #${lid}`);
    }
  }

  window.submitInspectorClaim = async (lid, expectedVersion) => {
    try {
      const res = await api(`/api/listings/${lid}/claim`, {
        method: "POST",
        body: JSON.stringify({ checklist_accepted: true, expected_version: expectedVersion }),
      });
      showToast(`Atomic claim succeeded! Handover code: ${res.pickup_code}`);
      await refreshAllViews();
    } catch (err) {
      if (err.status === 409 && err.data?.conflict) {
        showClaimConflictModal(err.message, err.data.conflict, err.data.alternatives);
        await refreshAllViews();
      } else {
        showToast(friendlyError(err), true);
      }
    }
  };

  window.confirmInspectorPickup = async (lid) => {
    const code = (document.getElementById("inspectorPickupCode")?.value || "").trim();
    if (!/^\d{4}$/.test(code)) return showToast("Enter a 4-digit numeric handover code.", true);
    try {
      await api(`/api/listings/${lid}/pickup`, { method: "POST", body: JSON.stringify({ code }) });
      showToast("Pickup confirmed! Handover receipt generated.");
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  window.recoverBatchFromInspector = async (lid, action) => {
    const reason = (document.getElementById("inspectorRecoveryReason")?.value || "").trim();
    try {
      await api(`/api/listings/${lid}/recover`, {
        method: "POST",
        body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
      });
      showToast(action === "relist" ? `Batch #${lid} relisted as OPEN.` : `Batch #${lid} marked EXPIRED.`);
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  // ---- Route 4: Donor Hub (/donor) --------------------------------------
  function renderDonorRoleContext() {
    const notice = document.getElementById("donorRoleNotice");
    const actions = document.getElementById("donorRolePromptActions");
    const adminCard = document.getElementById("adminSectionCard");
    if (!notice || !actions) return;

    const isCanteenOrAdmin = currentUser && ["canteen", "admin"].includes(currentUser.role);
    if (adminCard) adminCard.classList.toggle("hidden", currentUser?.role !== "admin");
    if (!isCanteenOrAdmin) {
      notice.classList.remove("hidden");
      if (authMode === "demo") {
        notice.innerHTML = `
          <span>Currently acting as <strong>${escapeHtml(currentUser?.name || "Visitor")} (${escapeHtml(humanize(currentUser?.role || ""))})</strong>. Switch to a Donor Canteen to publish surplus or confirm handovers.</span>
          <button type="button" class="btn primary btn-sm" onclick="switchDemoUserByRole('canteen')">Switch to Central Canteen</button>
        `;
      } else if (!currentUser) {
        notice.innerHTML = `
          <span>Sign in with a <strong>Donor Canteen</strong> account to publish surplus batches or confirm pickup handovers.</span>
          <button type="button" class="btn primary btn-sm" data-open-auth="login">Sign in</button>
        `;
      } else {
        notice.innerHTML = `
          <span>Currently acting as <strong>${escapeHtml(currentUser.name)} (${escapeHtml(humanize(currentUser.role))})</strong>. Only donor organisation accounts publish surplus or confirm handovers.</span>
        `;
      }
    } else {
      notice.classList.add("hidden");
    }
    // Demo-only role switching; with real accounts these buttons could never work, so they are hidden.
    actions.innerHTML = authMode === "demo"
      ? `<button type="button" class="btn secondary btn-sm" onclick="switchDemoUserByRole('admin')">Switch to Admin</button>`
      : "";
  }

  function prefillPostWindow() {
    const form = document.getElementById("postForm");
    if (!form) return;
    const base = getAppNowMs();
    form.elements.prepared_at.value = toDatetimeLocalValue(base - 20 * 60000);
    form.elements.pickup_start.value = toDatetimeLocalValue(base);
    form.elements.pickup_deadline.value = toDatetimeLocalValue(base + 120 * 60000);
    form.elements.expires_at.value = toDatetimeLocalValue(base + 180 * 60000);
    if (currentUser?.zone && form.elements.zone) form.elements.zone.value = currentUser.zone;
    updatePublishState();
  }

  async function loadMyListings() {
    const listEl = document.getElementById("myListingsList");
    if (!listEl) return;
    if (!currentUser) {
      listEl.innerHTML = authMode === "real"
        ? signInEmptyState("Sign in to view donor listings", "Sign in as a donor canteen to track active postings and 4-digit handover codes.")
        : emptyState("No active user");
      return;
    }
    try {
      const rows = await api("/api/my/listings");
      rememberListingNames(rows);
      if (!rows.length) {
        listEl.innerHTML = emptyState("No listings for active user yet", "Use the surplus composer to publish time-windowed food.");
        return;
      }
      listEl.innerHTML = rows.map((row) => `
        <div class="row-card">
          <div>
            <a href="/batches/${row.id}" data-route-link class="batch-title-link" style="font-size:0.9rem;">#PR-${String(row.id).padStart(3, "0")} · ${escapeHtml(row.food_name)}</a>
            <div class="muted tabular-nums">${escapeHtml(row.quantity)} · ${escapeHtml(humanize(row.status))} · ${fmtDate(row.pickup_deadline)}</div>
            <div class="badge-row">${renderListingBadges(row)} ${row.claimed_by_name ? sigPill(row.claimed_by_name, "green") : ""}</div>
          </div>
          <div class="card-actions">
            ${row.pickup_code && row.claim_status === "active" ? `<span class="pickup-code">${escapeHtml(row.pickup_code)}</span>` : ""}
            ${currentUser.role === "canteen" && currentUser.id === row.canteen_id && row.status === "claimed" ? `
              <button type="button" class="btn primary btn-sm" onclick="openPickupCodeModal(${row.id})">Confirm</button>
              <button type="button" class="icon-btn-sm" aria-label="Mark Missed" data-tip="Mark missed pickup" onclick="openMissedModal(${row.id})">${UI_ICONS.missed}</button>
            ` : ""}
            ${(currentUser.role === "admin" || currentUser.id === row.canteen_id) && ["available", "claimed"].includes(row.status) && !row.flagged_unsafe ? `
              <button type="button" class="icon-btn-sm" aria-label="Flag Unsafe" data-tip="Flag & remove unsafe batch" onclick="openFlagUnsafeModal(${row.id})">${UI_ICONS.flag}</button>
            ` : ""}
            ${row.status === "collected" ? `<button type="button" class="icon-btn-sm" aria-label="View Receipt" data-tip="Handover Receipt" onclick="openReceiptModal(${row.id})">${UI_ICONS.receipt}</button>` : ""}
          </div>
        </div>
      `).join("");
    } catch (err) {
      listEl.innerHTML = errorState(err, "donor listings");
    }
  }

  // ---- Route 5: Receiver Hub (/receiver) --------------------------------
  function renderReceiverRoleContext() {
    const notice = document.getElementById("receiverRoleNotice");
    if (!notice) return;
    const isAgency = currentUser?.role === "agency";
    const isIndividual = currentUser?.role === "individual";
    // Receivers (agencies and individuals) can post food requests; only agencies claim batches.
    const canRequest = (isAgency || isIndividual) && currentUser?.approved && !currentUser?.blocked;
    if (isIndividual) {
      notice.classList.remove("hidden");
      notice.innerHTML = currentUser.approved
        ? `<span>Signed in as an <strong>individual</strong>. You can post food requests and offer to help. Claiming batches is for receiver organisations.</span>`
        : `<span>Your individual account is <strong>pending admin approval</strong>. Requests and volunteer offers unlock once approved.</span>`;
    } else if (!isAgency) {
      notice.classList.remove("hidden");
      if (authMode === "demo") {
        notice.innerHTML = `
          <span>Currently acting as <strong>${escapeHtml(currentUser?.name || "Visitor")} (${escapeHtml(humanize(currentUser?.role || ""))})</strong>. Switch to a Verified Receiver NGO to broadcast demands or claim surplus.</span>
          <button type="button" class="btn primary btn-sm" onclick="switchDemoUserByRole('agency')">Switch to Helping Hands NGO</button>
        `;
      } else if (!currentUser) {
        notice.innerHTML = `
          <span>Sign in with a <strong>Receiver NGO</strong> or <strong>Individual</strong> account to post food requests, claim surplus, or offer volunteer help.</span>
          <button type="button" class="btn primary btn-sm" data-open-auth="login">Sign in</button>
        `;
      } else {
        notice.innerHTML = `
          <span>Currently acting as <strong>${escapeHtml(currentUser.name)} (${escapeHtml(humanize(currentUser.role))})</strong>. Receiver organisations claim surplus; receivers and individuals post food requests.</span>
        `;
      }
    } else {
      notice.classList.add("hidden");
    }
    const formCard = document.getElementById("demandFormCard");
    if (formCard) formCard.querySelectorAll("input, select, button").forEach((el) => (el.disabled = !canRequest));
    renderVolunteerSection();
  }

  // ---- Volunteer offers (interest only; no matching or dispatch) ---------
  function canVolunteer() {
    return ["canteen", "agency", "individual"].includes(currentUser?.role) && currentUser?.approved && !currentUser?.blocked;
  }

  async function renderVolunteerSection() {
    const card = document.getElementById("volunteerCard");
    const listEl = document.getElementById("volunteerList");
    if (!card || !listEl) return;
    const allowed = canVolunteer();
    document.querySelectorAll("#volunteerForm textarea, #volunteerForm button").forEach((el) => { el.disabled = !allowed; });
    if (!currentUser || currentUser.role === "admin") { listEl.innerHTML = ""; return; }
    if (!allowed) { listEl.innerHTML = emptyState("Volunteering unlocks after admin approval"); return; }
    try {
      const offers = await api("/api/volunteer");
      const mine = offers.filter((o) => o.user_id === currentUser.id);
      listEl.innerHTML = mine.length ? mine.map((o) => `
        <div class="row-card">
          <div>
            <strong>${escapeHtml(o.note)}</strong>
            <div class="muted">${o.listing_id ? `For ${escapeHtml(listingLabel(o.listing_id))} · ` : "General offer · "}${escapeHtml(humanize(o.status))} · ${fmtDate(o.created_at)}</div>
          </div>
          ${o.status === "open" ? `<button type="button" class="btn secondary btn-sm" onclick="withdrawVolunteerOffer(${o.id})">Withdraw</button>` : ""}
        </div>`).join("") : emptyState("No offers yet");
    } catch (err) {
      listEl.innerHTML = errorState(err, "volunteer offers");
    }
  }

  async function submitVolunteerOffer(note, listingId, msgEl) {
    try {
      await api("/api/volunteer", { method: "POST", body: JSON.stringify({ note, ...(listingId ? { listing_id: listingId } : {}) }) });
      if (msgEl) msgEl.textContent = "Thanks, your offer is recorded.";
      showToast("Offer to help recorded.");
      await renderVolunteerSection();
      return true;
    } catch (err) {
      if (msgEl) msgEl.textContent = friendlyError(err);
      return false;
    }
  }

  window.withdrawVolunteerOffer = async (id) => {
    try {
      await api(`/api/volunteer/${id}/withdraw`, { method: "POST" });
      showToast("Offer withdrawn.");
      await renderVolunteerSection();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  window.offerHelpForListing = async (lid) => {
    const note = document.getElementById("inspectorVolunteerNote");
    const msg = document.getElementById("inspectorVolunteerMsg");
    if (!note || !note.value.trim()) { if (msg) msg.textContent = "Add a short note about how you can help."; return; }
    if (await submitVolunteerOffer(note.value.trim(), lid, msg)) note.value = "";
  };

  function renderDemandsSection() {
    const listEl = document.getElementById("demandList");
    if (!listEl) return;
    if (authMode === "real" && !currentUser) {
      listEl.innerHTML = signInEmptyState("Sign in to view receiver demands", "Active zone demand tags require a signed-in account.");
      return;
    }
    if (!openDemands.length) {
      listEl.innerHTML = emptyState("No open demand requests", "Receivers (agencies or individuals) can post food requests above.");
      return;
    }
    listEl.innerHTML = openDemands.map((d) => `
      <div class="row-card">
        <div>
          <strong>${escapeHtml(d.agency_name)} needs <span class="tabular-nums">${d.quantity}</span> ${escapeHtml(d.unit)}</strong>
          ${d.requester_role === "individual" ? `<span class="badge neutral">Individual</span>` : ""}
          <span class="badge neutral">${d.diet === "any" ? "Any diet" : d.diet === "veg" ? "Veg" : "Non-veg"}</span>
          <div class="muted tabular-nums">${escapeHtml(zoneLabel(d.zone, d.region))} (mock) · Needed by ${fmtDate(d.needed_by)}</div>
        </div>
        ${["agency", "individual"].includes(currentUser?.role) && d.agency_id === currentUser.id
          ? `<button type="button" class="btn secondary btn-sm" onclick="closeDemand(${d.id})">Close Tag</button>`
          : ""}
      </div>
    `).join("");
  }

  window.closeDemand = async (id) => {
    try {
      await api(`/api/demand/${id}/close`, { method: "POST" });
      showToast("Demand tag closed.");
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  async function loadHistory() {
    const claimsEl = document.getElementById("claimsList");
    const eventsEl = document.getElementById("eventsList");
    if (!claimsEl || !eventsEl) return;
    if (!currentUser) {
      claimsEl.innerHTML = authMode === "real"
        ? signInEmptyState("Sign in to view receiver claims", "Sign in with a verified receiver agency account to inspect claims and codes.")
        : emptyState("No active user");
      eventsEl.innerHTML = "";
      return;
    }
    try {
      const data = await api("/api/history");
      const claims = data.claims || [];
      const events = data.events || [];
      claimsEl.innerHTML = claims.length ? claims.map((c) => {
        const isAgency = currentUser.role === "agency";
        const isCanteen = currentUser.role === "canteen";
        return `
          <div class="row-card">
            <div>
              <a href="/batches/${c.listing_id}" data-route-link class="batch-title-link" style="font-size:0.9rem;">${escapeHtml(listingLabel(c.listing_id))}</a>
              <div class="muted">${escapeHtml(humanize(c.status))} · ${escapeHtml(userName(c.agency_id) || "Agency")}</div>
            </div>
            <div class="card-actions">
              ${c.pickup_code ? `<span class="pickup-code" data-tip="Handover code">${escapeHtml(c.pickup_code)}</span>` : ""}
              ${c.status === "collected" ? `<button type="button" class="icon-btn-sm" aria-label="Receipt" data-tip="Handover Receipt" onclick="openReceiptModal(${c.listing_id})">${UI_ICONS.receipt}</button>` : ""}
              ${c.status === "active" && isAgency ? `<button type="button" class="btn secondary btn-sm" onclick="openReleaseModal(${c.listing_id})">Release</button>` : ""}
              ${c.status === "active" && isCanteen ? `
                <button type="button" class="btn primary btn-sm" onclick="openPickupCodeModal(${c.listing_id})">Confirm</button>
                <button type="button" class="icon-btn-sm" aria-label="Missed" data-tip="Mark missed" onclick="openMissedModal(${c.listing_id})">${UI_ICONS.missed}</button>
              ` : ""}
            </div>
          </div>
        `;
      }).join("") : emptyState("No claims yet");

      eventsEl.innerHTML = events.length ? events.slice(0, 20).map((ev) => `
        <div class="row-card">
          <div>
            <span class="badge neutral">${escapeHtml(humanize(ev.type))}</span>
            <strong>${escapeHtml(listingLabel(ev.listing_id))}</strong>
            ${ev.detail ? `<span class="muted">· ${escapeHtml(ev.detail)}</span>` : ""}
          </div>
          <div class="muted tabular-nums">${escapeHtml(ev.actor_name || userName(ev.actor_id) || "System")} · ${fmtDate(ev.created_at)}</div>
        </div>
      `).join("") : emptyState("No account activity yet");
    } catch (err) {
      claimsEl.innerHTML = errorState(err, "claims");
      eventsEl.innerHTML = "";
    }
  }

  // ---- Profiles & Admin Queue -------------------------------------------
  async function loadProfile(target) {
    const form = document.getElementById(target === "receiver" ? "receiverProfileForm" : "profileForm");
    const badge = document.getElementById(target === "receiver" ? "receiverProfileStatusBadge" : "profileStatusBadge");
    const errBox = document.getElementById(target === "receiver" ? "receiverProfileError" : "profileError");
    const rejBox = document.getElementById(target === "receiver" ? "receiverProfileRejectionNote" : "profileRejectionNote");
    if (!form || !badge) return;

    errBox.classList.add("hidden");
    rejBox.classList.add("hidden");

    if (!currentUser) {
      badge.innerHTML = authMode === "real"
        ? `<span class="sig-dot amber"></span>Sign in required`
        : `<span class="sig-dot amber"></span>No active user`;
      badge.className = "status-badge";
      form.querySelectorAll("input, button").forEach((el) => (el.disabled = true));
      return;
    }

    const allowedRole = target === "receiver" ? "agency" : "canteen";
    if (currentUser.role !== allowedRole) {
      badge.textContent = humanize(currentUser.role);
      badge.className = "status-badge neutral";
      form.querySelectorAll("input, button").forEach((el) => (el.disabled = true));
      return;
    }

    form.querySelectorAll("input, button").forEach((el) => (el.disabled = false));
    try {
      const p = await api("/api/profile");
      form.elements.org_name.value = p.org_name || "";
      form.elements.registration_number.value = p.registration_number || "";
      form.elements.contact_person.value = p.contact_person || "";
      form.elements.address.value = p.address || "";
      badge.innerHTML = `<span class="sig-dot ${p.status === "verified" ? "green" : p.status === "rejected" ? "crimson" : "amber"}"></span>${escapeHtml(humanize(p.status))}`;
      badge.className = `status-badge ${p.status === "verified" ? "active-green" : ""}`;
      if (p.status === "rejected" && p.rejection_reason) {
        rejBox.textContent = `Rejected: ${p.rejection_reason}`;
        rejBox.classList.remove("hidden");
      }
    } catch (err) {
      if (err.status === 404) {
        form.reset();
        badge.innerHTML = `<span class="sig-dot amber"></span>Not submitted`;
        badge.className = "status-badge";
      } else {
        errBox.textContent = friendlyError(err);
        errBox.classList.remove("hidden");
      }
    }
  }

  function bindProfileForm(formId, errId, target) {
    const form = document.getElementById(formId);
    const errBox = document.getElementById(errId);
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errBox.classList.add("hidden");
      const fd = new FormData(e.target);
      try {
        await api("/api/profile", {
          method: "PUT",
          body: JSON.stringify({
            org_name: String(fd.get("org_name") || "").trim(),
            registration_number: String(fd.get("registration_number") || "").trim(),
            contact_person: String(fd.get("contact_person") || "").trim(),
            address: String(fd.get("address") || "").trim(),
          }),
        });
        showToast("Verification profile saved (pending admin review).");
        await refreshAllViews();
        await loadProfile(target);
      } catch (err) {
        errBox.textContent = friendlyError(err);
        errBox.classList.remove("hidden");
      }
    });
  }

  function renderAdminUsers() {
    const el = document.getElementById("adminUsersList");
    if (!el) return;
    if (authMode === "real" && (!currentUser || currentUser.role !== "admin")) {
      el.innerHTML = emptyState("Admin access required", "Only administrators can manage accounts.");
      return;
    }
    el.innerHTML = users.map((u) => `
      <div class="row-card">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <strong>${escapeHtml(u.name)}</strong>
          ${sigPill(humanize(u.role), "green")}
          ${sigPill(u.approved ? "Approved" : "Pending", u.approved ? "green" : "amber", "", u.approved)}
          ${u.blocked ? sigPill("Blocked", "crimson") : ""}
        </div>
        <div class="card-actions">
          ${!u.approved ? `<button type="button" class="btn primary btn-sm" onclick="approveUser(${u.id})">Approve</button>` : ""}
          ${!u.blocked ? `<button type="button" class="btn secondary btn-sm" onclick="blockUser(${u.id})">Block</button>` : `<button type="button" class="btn secondary btn-sm" onclick="unblockUser(${u.id})">Unblock</button>`}
        </div>
      </div>
    `).join("");
  }

  async function loadAdminProfiles() {
    const el = document.getElementById("adminProfilesList");
    if (!el) return;
    if (!currentUser || currentUser.role !== "admin") {
      el.innerHTML = emptyState("Admin review only");
      return;
    }
    try {
      const profiles = await api("/api/admin/profiles");
      el.innerHTML = profiles.length ? profiles.map((p) => `
        <div class="row-card">
          <div>
            <strong>${escapeHtml(p.org_name)}</strong>
            ${sigPill(humanize(p.role), "green")}
            ${sigPill(humanize(p.status), p.status === "verified" ? "green" : p.status === "rejected" ? "crimson" : "amber", "", p.status === "verified")}
            <div class="muted">${escapeHtml(p.registration_type)}: <span class="mono-id">${escapeHtml(p.registration_number)}</span></div>
          </div>
          <div class="card-actions">
            ${p.status !== "verified" ? `<button type="button" class="btn primary btn-sm" onclick="verifyProfile(${p.user_id})">Verify</button>` : ""}
            ${p.status !== "rejected" ? `<button type="button" class="btn secondary btn-sm" onclick="openRejectProfileModal(${p.user_id})">Reject</button>` : ""}
          </div>
        </div>
      `).join("") : emptyState("No profiles waiting");
    } catch (err) {
      el.innerHTML = errorState(err, "verification queue");
    }
  }

  window.approveUser = async (id) => {
    try { await api(`/api/users/${id}/approve`, { method: "POST" }); showToast("User approved."); await loadUsers(); }
    catch (err) { showToast(friendlyError(err), true); }
  };
  window.blockUser = async (id) => {
    try { await api(`/api/users/${id}/block`, { method: "POST" }); showToast("User blocked."); await loadUsers(); await refreshAllViews(); }
    catch (err) { showToast(friendlyError(err), true); }
  };
  window.unblockUser = async (id) => {
    try { await api(`/api/users/${id}/unblock`, { method: "POST" }); showToast("User unblocked."); await loadUsers(); await refreshAllViews(); }
    catch (err) { showToast(friendlyError(err), true); }
  };
  window.verifyProfile = async (userId) => {
    try { await api(`/api/admin/profiles/${userId}/verify`, { method: "POST" }); showToast("Profile verified."); await loadUsers(); await refreshAllViews(); }
    catch (err) { showToast(friendlyError(err), true); }
  };

  // ---- No-Show Recovery Queue -------------------------------------------
  async function loadRecovery() {
    const pendingEl = document.getElementById("recoveryPendingList");
    const resolvedEl = document.getElementById("recoveryResolvedList");
    const countPill = document.getElementById("recoveryCountPill");
    if (!pendingEl || !resolvedEl) return;

    if (!currentUser || !["canteen", "admin"].includes(currentUser.role)) {
      if (countPill) { countPill.textContent = authMode === "real" && !currentUser ? "Sign in required" : "Donor/Admin only"; countPill.className = "status-badge neutral"; }
      pendingEl.innerHTML = authMode === "real" && !currentUser
        ? signInEmptyState("Sign in for no-show recovery", "Donor canteens and administrators can relist or expire missed pickups.")
        : emptyState("For donors and admins", authMode === "demo" ? "Switch to Central Canteen or Admin to process missed-pickup recovery." : "Sign in with a donor canteen or admin account to process missed pickups.");
      resolvedEl.innerHTML = "";
      return;
    }

    try {
      const data = await api("/api/recovery");
      const pending = data.pending || [];
      const resolved = data.resolved || [];
      if (countPill) {
        countPill.innerHTML = `<span class="sig-dot ${pending.length ? "crimson" : "green"}"></span>${pending.length} pending`;
        countPill.className = `status-badge ${pending.length === 0 ? "active-green" : ""}`;
      }
      pendingEl.innerHTML = pending.length ? pending.map((item) => {
        const defaultReason = item.can_relist
          ? `No-show recovery`
          : (item.block_reason || "Expired past safe buffer");
        return `
          <div class="row-card" style="flex-direction:column;align-items:stretch;">
            <div class="card-top" style="margin-bottom:4px;">
              <div>
                <a href="/batches/${item.listing_id}" data-route-link class="batch-title-link" style="font-size:0.9rem;">#PR-${String(item.listing_id).padStart(3, "0")} · ${escapeHtml(item.food_name)}</a>
                <div class="muted">${escapeHtml(item.canteen_name)} · ${escapeHtml(item.missed_claim.agency_name)}</div>
              </div>
              ${sigPill(`${item.remaining_buffer_minutes}m buffer`, item.can_relist ? "green" : "crimson")}
            </div>
            <div class="card-actions">
              <input type="text" id="recReason-${item.listing_id}" value="${escapeHtml(defaultReason)}" style="flex:1;min-width:180px;" />
              ${item.can_relist ? `<button type="button" class="btn primary btn-sm" onclick="recoverBatch(${item.listing_id}, 'relist')">Relist</button>` : ""}
              <button type="button" class="btn secondary btn-sm" onclick="recoverBatch(${item.listing_id}, 'expire')">Expire</button>
            </div>
          </div>
        `;
      }).join("") : emptyState("No pending missed pickups");

      resolvedEl.innerHTML = resolved.length ? resolved.map((item) => `
        <div class="row-card">
          <div>
            <strong>${escapeHtml(item.food_name)}</strong>
            <span class="badge neutral">${escapeHtml(humanize(item.recovery_status || item.status))}</span>
            <div class="muted">Missed by ${escapeHtml(item.missed_claim.agency_name)} · ${escapeHtml(item.last_recovery_reason || "")}</div>
          </div>
          <span class="badge neutral">${escapeHtml(humanize(item.status))}</span>
        </div>
      `).join("") : emptyState("No recovery decisions yet");
    } catch (err) {
      pendingEl.innerHTML = errorState(err, "no-show recovery");
    }
  }

  window.recoverBatch = async (listingId, action) => {
    const input = document.getElementById(`recReason-${listingId}`);
    const reason = input ? input.value.trim() : "";
    try {
      await api(`/api/listings/${listingId}/recover`, {
        method: "POST",
        body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
      });
      showToast(action === "relist" ? `${listingLabel(listingId)} reopened.` : `${listingLabel(listingId)} expired.`);
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  // ---- Route 6: Audit Trail & Handover Receipts -------------------------
  function renderAuditEventRow(ev) {
    const transition = ev.previous_status || ev.new_status
      ? `${ev.previous_status || "NEW"} → ${ev.new_status || "—"}`
      : humanize(ev.type);
    return `
      <div class="row-card">
        <div>
          <div class="badge-row" style="margin-top:0;margin-bottom:3px;">
            <span class="mono-id muted">#EV-${String(ev.id).padStart(3, "0")}</span>
            <span class="transition-pill">${escapeHtml(transition)}</span>
            ${ev.is_sample ? sigPill("Sample", "green") : ""}
          </div>
          <div>
            ${ev.listing_id != null
              ? `<a href="/batches/${ev.listing_id}" data-route-link class="batch-title-link" style="font-size:0.9rem;">#PR-${String(ev.listing_id).padStart(3, "0")} · ${escapeHtml(ev.food_name || listingLabel(ev.listing_id))}</a>`
              : `<strong>Account Event</strong>`}
          </div>
          <div class="muted">${escapeHtml(ev.actor_name || "System")}${ev.reason ? ` · ${escapeHtml(ev.reason)}` : ""}</div>
        </div>
        <div style="text-align:right;">
          <div class="muted tabular-nums">${fmtClockIST(ev.created_at)}</div>
          <span class="hash-chip" data-tip="${escapeHtml(ev.entry_hash || "Legacy")}">${ev.entry_hash ? `SHA:${ev.entry_hash.slice(0, 8)}` : "Legacy"}</span>
        </div>
      </div>
    `;
  }

  function buildAuditQueryParams() {
    const params = new URLSearchParams();
    const b = document.getElementById("auditBatchFilter")?.value;
    const t = document.getElementById("auditTypeFilter")?.value;
    const s = document.getElementById("auditStatusFilter")?.value;
    if (b) params.set("listing_id", b);
    if (t) params.set("type", t);
    if (s) params.set("status", s);
    return params;
  }

  function populateSelectOptions(sel, defaultLabel, items, formatLabel) {
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = [`<option value="">${escapeHtml(defaultLabel)}</option>`]
      .concat(items.map((item) => {
        const val = typeof item === "object" ? String(item.value) : String(item);
        const label = formatLabel ? formatLabel(item) : val;
        return `<option value="${escapeHtml(val)}">${escapeHtml(label)}</option>`;
      }))
      .join("");
    if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }

  async function loadAuditTrail() {
    const eventsEl = document.getElementById("auditEventsList");
    const banner = document.getElementById("auditIntegrityBanner");
    const integrityText = document.getElementById("auditIntegrityText");
    if (!eventsEl) return;
    if (!currentUser) {
      if (banner && integrityText) {
        banner.classList.remove("warn");
        integrityText.textContent = authMode === "real"
          ? "Sign in to inspect the append-only SHA-256 audit chain."
          : "Select an account to view audit events.";
      }
      eventsEl.innerHTML = authMode === "real"
        ? signInEmptyState("Sign in to inspect audit trail", "Audit events require an authenticated canteen, receiver NGO, or admin session.")
        : emptyState("No active user");
      return;
    }

    try {
      const qs = buildAuditQueryParams().toString();
      const [filtered, unfiltered] = await Promise.all([
        api(`/api/audit${qs ? `?${qs}` : ""}`),
        qs ? api("/api/audit") : Promise.resolve(null),
      ]);
      const meta = unfiltered || filtered;
      const batchesMap = new Map();
      (meta.events || []).forEach((ev) => {
        if (ev.listing_id != null && !batchesMap.has(ev.listing_id)) {
          batchesMap.set(ev.listing_id, { value: ev.listing_id, label: `#PR-${ev.listing_id} · ${ev.food_name || "Listing"}` });
        }
      });
      populateSelectOptions(document.getElementById("auditBatchFilter"), "All Batches", Array.from(batchesMap.values()).sort((a, b) => b.value - a.value), (x) => x.label);
      populateSelectOptions(document.getElementById("auditTypeFilter"), "All Event Types", meta.available_types || [], humanize);
      populateSelectOptions(document.getElementById("auditStatusFilter"), "All Statuses", meta.available_statuses || [], humanize);

      if (banner && integrityText && filtered.integrity) {
        const ok = Boolean(filtered.integrity.integrity_ok);
        banner.classList.toggle("warn", !ok);
        integrityText.textContent = ok
          ? `SHA-256 Chain Intact: ${filtered.integrity.hashed_events || 0} of ${filtered.integrity.total_events || 0} entries tamper-sealed (append-only).`
          : `Integrity warning: ${filtered.integrity.chain_breaks || 0} break(s) detected.`;
      }

      const events = filtered.events || [];
      eventsEl.innerHTML = events.length ? events.map(renderAuditEventRow).join("") : emptyState("No audit entries match filters");
    } catch (err) {
      eventsEl.innerHTML = errorState(err, "audit trail");
    }
  }

  async function loadReceipts() {
    const el = document.getElementById("receiptsList");
    if (!el) return;
    if (!currentUser) {
      el.innerHTML = authMode === "real"
        ? signInEmptyState("Sign in to view handover receipts", "Handover receipts become visible after signing in.")
        : emptyState("No active user");
      return;
    }
    try {
      const receipts = await api("/api/receipts");
      const batchVal = document.getElementById("auditBatchFilter")?.value;
      const filtered = batchVal ? receipts.filter((r) => r.batch.listing_id === Number(batchVal)) : receipts;
      if (!filtered.length) {
        el.innerHTML = emptyState("No handover receipts yet", "Complete a pickup handover using the receiver's 4-digit code.");
        return;
      }
      el.innerHTML = filtered.map((r) => `
        <div class="row-card">
          <div>
            <strong class="mono-id">${escapeHtml(r.receipt_id)}</strong> · <strong>${escapeHtml(r.batch.food_name)}</strong>
            ${r.is_sample ? sigPill("Sample", "green") : ""}
            <div class="muted tabular-nums">${escapeHtml(r.donor.label)} &rarr; ${escapeHtml(r.receiver.label)} · ${escapeHtml(r.batch.quantity)} · ${fmtDate(r.handover.collected_at || r.generated_at)}</div>
          </div>
          <div class="card-actions">
            <span class="pickup-code">${escapeHtml(r.handover.handover_code)}</span>
            <button type="button" class="icon-btn-sm" aria-label="View Receipt" data-tip="View / Print Handover Receipt" onclick="openReceiptModal(${r.batch.listing_id})">${UI_ICONS.receipt}</button>
            <button type="button" class="btn secondary btn-sm" onclick="downloadReceipt(${r.batch.listing_id}, 'json')" data-tip="Export JSON receipt">JSON</button>
            <button type="button" class="btn secondary btn-sm" onclick="downloadReceipt(${r.batch.listing_id}, 'text')" data-tip="Export text receipt">TXT</button>
          </div>
        </div>
      `).join("");
    } catch (err) {
      el.innerHTML = errorState(err, "handover receipts");
    }
  }

  async function loadAuditAndReceipts() {
    await Promise.all([loadAuditTrail(), loadReceipts()]);
  }

  function triggerFileDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  window.downloadReceipt = async (listingId, format = "json") => {
    try {
      const res = await fetchAuthed(`/api/listings/${listingId}/receipt?format=${encodeURIComponent(format)}`);
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const text = await res.text();
      const ext = format === "text" ? "txt" : "json";
      triggerFileDownload(`platerelay-receipt-${listingId}.${ext}`, text, format === "text" ? "text/plain;charset=utf-8" : "application/json");
      showToast(`Handover receipt exported (${ext.toUpperCase()}).`);
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  window.openReceiptModal = async (listingId) => {
    const modal = document.getElementById("receiptModal");
    if (!modal) return;
    try {
      const [receipt, textRes] = await Promise.all([
        api(`/api/listings/${listingId}/receipt`),
        fetchAuthed(`/api/listings/${listingId}/receipt?format=text`).then((r) => r.text()),
      ]);
      activeReceiptListingId = listingId;
      activeReceiptData = receipt;

      document.getElementById("receiptModalMeta").textContent = `${receipt.receipt_id} · ${fmtClockIST(receipt.generated_at)}${receipt.simulation_mode ? " (Sim Clock)" : ""}`;
      document.getElementById("receiptModalBadges").innerHTML = [
        `<span class="badge emerald">${escapeHtml(humanize(receipt.handover.status))}</span>`,
        receipt.is_sample ? `<span class="badge sample-tag">Sample / Mock Data</span>` : "",
      ].join(" ");
      document.getElementById("receiptNonCertNotice").textContent = receipt.non_certification_notice;

      const b = receipt.batch;
      document.getElementById("receiptModalBody").innerHTML = `
        <div class="receipt-box">
          <h4>Batch Details</h4>
          <div><strong>Food:</strong> ${escapeHtml(b.food_name)}</div>
          <div><strong>Category / Diet:</strong> ${escapeHtml(humanize(b.category))} · ${b.diet === "veg" ? "Veg" : "Non-veg"}</div>
          <div><strong>Quantity:</strong> <span class="tabular-nums">${escapeHtml(b.quantity)}</span></div>
          <div><strong>Allergens:</strong> ${b.allergens?.length ? escapeHtml(b.allergens.join(", ")) : "None listed"}</div>
          <div><strong>Location:</strong> ${escapeHtml(b.location)}</div>
        </div>
        <div class="receipt-box">
          <h4>Donor &amp; Receiver</h4>
          <div><strong>Donor:</strong> ${escapeHtml(receipt.donor.label)}</div>
          <div><strong>Donor Details Reviewed:</strong> ${receipt.donor.details_reviewed ? "Yes (admin checked)" : "No"}</div>
          <div><strong>Receiver:</strong> ${escapeHtml(receipt.receiver.label)}</div>
          <div><strong>Receiver Approved:</strong> ${receipt.receiver.approved ? "Yes" : "No"}</div>
          <div><strong>Checklist:</strong> ${escapeHtml(receipt.safety_checklist.status_label)}</div>
        </div>
        <div class="receipt-box">
          <h4>Handover Evidence</h4>
          <div><strong>Handover Code:</strong> <span class="pickup-code">${escapeHtml(receipt.handover.handover_code)}</span></div>
          <div><strong>Claim ID:</strong> <span class="mono-id">${escapeHtml(receipt.handover.claim_id)}</span></div>
          <div><strong>Claimed At:</strong> <span class="tabular-nums">${fmtDate(receipt.handover.claimed_at)}</span></div>
          <div><strong>Picked Up At:</strong> <span class="tabular-nums">${receipt.handover.collected_at ? fmtDate(receipt.handover.collected_at) : "Recorded"}</span></div>
        </div>
      `;
      const preEl = document.getElementById("receiptTextPreview");
      if (preEl) { preEl.textContent = textRes; preEl.classList.add("hidden"); }
      const toggleBtn = document.getElementById("toggleReceiptTextBtn");
      if (toggleBtn) toggleBtn.textContent = "Text View";
      modal.classList.remove("hidden");
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  async function exportDemoEvidence() {
    try {
      const qs = buildAuditQueryParams().toString();
      const bundle = await api(`/api/audit/export${qs ? `?${qs}` : ""}`, { promptAuth: true });
      triggerFileDownload("platerelay-audit-evidence.json", JSON.stringify(bundle, null, 2), "application/json");
      showToast(`Exported ${bundle.events.length} audit events and ${bundle.handover_receipts.length} receipts.`);
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  }

  // ---- Modals & Action Handlers -----------------------------------------
  window.openClaimModal = (id, name = null, lockVersion = null) => {
    pendingClaimListingId = id;
    pendingClaimExpectedVersion = lockVersion;
    const label = name || listingLabel(id);
    document.getElementById("claimModalTitle").textContent = `Claiming: ${label} (Lock v${lockVersion || 1})`;
    document.querySelectorAll(".claim-check").forEach((cb) => (cb.checked = false));
    document.getElementById("confirmClaimBtn").disabled = true;
    document.getElementById("claimModal").classList.remove("hidden");
  };

  function showClaimConflictModal(message, conflict, alternatives) {
    const modal = document.getElementById("claimConflictModal");
    if (!modal) return;
    document.getElementById("claimConflictReasonBadge").textContent = conflict?.reason ? humanize(conflict.reason) : "Locked";
    document.getElementById("claimConflictSummary").innerHTML = `
      <div><strong>${escapeHtml(message)}</strong></div>
      <div class="muted" style="margin-top:4px;color:var(--crimson-ink);">
        ${conflict?.food_name ? `${escapeHtml(conflict.food_name)} · ` : ""}Status: ${escapeHtml(humanize(conflict?.current_status || conflict?.audit_status || "locked"))}${conflict?.claimed_by_agency ? ` · Taken by <strong>${escapeHtml(conflict.claimed_by_agency)}</strong>` : ""}
      </div>
    `;
    const isAgency = currentUser?.role === "agency";
    const altsEl = document.getElementById("claimConflictAlternatives");
    altsEl.innerHTML = (alternatives || []).length ? alternatives.map((alt) => `
      <div class="alternative-card">
        <div>
          <strong>${escapeHtml(alt.food_name)}</strong>
          ${alt.same_zone ? `<span class="badge emerald">Same zone</span>` : alt.same_region ? `<span class="badge neutral">Same region</span>` : ""}
          <div class="muted tabular-nums">${escapeHtml(alt.canteen_name)} · ${escapeHtml(alt.quantity)} · until ${fmtDate(alt.pickup_deadline)}</div>
        </div>
        ${isAgency ? `<button type="button" class="btn primary btn-sm" onclick="claimAlternativeFromConflict(${alt.id}, null, ${alt.lock_version || 1})">Claim Alternative</button>` : `<a href="/batches/${alt.id}" data-route-link class="btn secondary btn-sm" onclick="document.getElementById('claimConflictModal').classList.add('hidden')">Inspect</a>`}
      </div>
    `).join("") : emptyState("No alternative open batches available");
    modal.classList.remove("hidden");
  }

  window.claimAlternativeFromConflict = (id, label, lockVersion) => {
    document.getElementById("claimConflictModal")?.classList.add("hidden");
    window.openClaimModal(id, label || listingLabel(id), lockVersion);
  };

  window.simulateCompetingRace = async (listingId) => {
    try {
      const res = await api(`/api/listings/${listingId}/simulate-race`, { method: "POST", promptAuth: true });
      showToast(`Atomic race: ${res.winner.agency_name} won; ${res.loser.agency_name} received 409 conflict.`);
      showClaimConflictModal(
        `${res.loser.agency_name} raced for #PR-${listingId}, but ${res.winner.agency_name} acquired the atomic lock first.`,
        res.loser.conflict,
        res.loser.alternatives
      );
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  window.cancelListing = async (id) => {
    try {
      await api(`/api/listings/${id}/cancel`, { method: "POST" });
      showToast("Listing cancelled.");
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  };

  window.openPickupCodeModal = (listingId, name = null) => {
    pendingPickupListingId = listingId;
    document.getElementById("pickupModalTitle").textContent = `Handover confirmation for ${name || listingLabel(listingId)}`;
    document.getElementById("pickupCodeInput").value = "";
    document.getElementById("pickupCodeModal").classList.remove("hidden");
  };

  window.openMissedModal = (listingId) => {
    pendingMissedListingId = listingId;
    document.getElementById("missedReasonInput").value = "";
    document.getElementById("missedModal").classList.remove("hidden");
  };

  window.openReleaseModal = (listingId) => {
    pendingReleaseListingId = listingId;
    document.getElementById("releaseReasonInput").value = "";
    document.getElementById("releaseModal").classList.remove("hidden");
  };

  window.openFlagUnsafeModal = (listingId, name = null) => {
    pendingFlagUnsafeListingId = listingId;
    document.getElementById("flagUnsafeModalTitle").textContent = `Flagging & removing: ${name || listingLabel(listingId)}`;
    document.getElementById("flagUnsafeReasonInput").value = "";
    document.getElementById("flagUnsafeModal").classList.remove("hidden");
  };

  window.openRejectProfileModal = (userId, orgName = null) => {
    pendingRejectUserId = userId;
    document.getElementById("rejectProfileModalTitle").textContent = `Rejecting profile for ${orgName || userName(userId) || `User #${userId}`}`;
    document.getElementById("rejectProfileReasonInput").value = "";
    document.getElementById("rejectProfileModal").classList.remove("hidden");
  };

  // ---- In-app photo capture (camera only, no gallery) + device location ----
  // The photo is optional. It is attached only together with the device location; if the
  // camera or location is refused, the listing can still be published without a photo.
  function photoStatus(text) {
    const el = document.getElementById("postPhotoPreview");
    if (el) el.textContent = text || "";
  }

  function setPhotoUi(mode) {
    const show = (id, on) => document.getElementById(id)?.classList.toggle("hidden", !on);
    show("photoOpenCameraBtn", mode === "idle");
    show("photoTakeBtn", mode === "live");
    show("photoCancelBtn", mode === "live");
    show("photoRemoveBtn", mode === "captured");
    show("photoVideo", mode === "live");
    show("photoPreviewImg", mode === "captured");
  }

  function stopCamera() {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    const video = document.getElementById("photoVideo");
    if (video) {
      video.srcObject = null;
      if (!selectedPhotoDataUrl) setPhotoUi("idle");
    }
  }

  function clearCapturedPhoto() {
    selectedPhotoDataUrl = null;
    selectedPhotoLocation = null;
    const img = document.getElementById("photoPreviewImg");
    if (img) img.removeAttribute("src");
    setPhotoUi("idle");
  }

  function frameToJpegUnder200KB(video) {
    const maxBytes = 200 * 1024;
    let width = video.videoWidth;
    let height = video.videoHeight;
    if (!width || !height) throw new Error("The camera is not ready yet.");
    if (width > 1024 || height > 1024) {
      const scale = 1024 / Math.max(width, height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      for (const q of [0.85, 0.72, 0.6, 0.45, 0.35]) {
        const dataUrl = canvas.toDataURL("image/jpeg", q);
        const approxBytes = Math.ceil((dataUrl.split(",")[1].length * 3) / 4);
        if (approxBytes <= maxBytes) return { dataUrl, approxBytes };
      }
      width = Math.round(width * 0.8);
      height = Math.round(height * 0.8);
    }
    throw new Error("Could not make the photo small enough (under 200 KB).");
  }

  function getDeviceLocation() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error("Location is not available in this browser."));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          if (Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy > 0) loc.accuracy_m = Math.min(100000, pos.coords.accuracy);
          resolve(loc);
        },
        (err) => reject(new Error(err && err.code === 1 ? "Location permission was refused." : "Could not get your location.")),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    });
  }

  async function openCamera() {
    clearCapturedPhoto();
    if (!navigator.mediaDevices?.getUserMedia) {
      photoStatus("This browser cannot open the camera here. You can publish without a photo.");
      return;
    }
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      const video = document.getElementById("photoVideo");
      const takeBtn = document.getElementById("photoTakeBtn");
      if (takeBtn) takeBtn.disabled = true;  // enabled once the camera delivers a frame
      video.addEventListener("loadeddata", () => { if (takeBtn) takeBtn.disabled = false; }, { once: true });
      video.srcObject = cameraStream;
      setPhotoUi("live");
      photoStatus("Starting the camera...");
      await video.play();
      photoStatus("Camera is on. Point it at the food and press Take photo.");
    } catch (err) {
      stopCamera();
      setPhotoUi("idle");
      photoStatus(err && err.name === "NotAllowedError"
        ? "Camera permission was refused. You can publish without a photo."
        : "Could not open the camera. You can publish without a photo.");
    }
  }

  async function takePhoto() {
    const video = document.getElementById("photoVideo");
    let shot;
    try {
      shot = frameToJpegUnder200KB(video);
    } catch (err) {
      photoStatus(err.message);
      return;
    }
    stopCamera();
    photoStatus("Photo taken. Asking for your location...");
    try {
      const loc = await getDeviceLocation();
      selectedPhotoDataUrl = shot.dataUrl;
      selectedPhotoLocation = loc;
      document.getElementById("photoPreviewImg").src = shot.dataUrl;
      setPhotoUi("captured");
      const acc = loc.accuracy_m ? ` (±${Math.round(loc.accuracy_m)} m)` : "";
      photoStatus(`Photo ready, ${Math.round(shot.approxBytes / 1024)} KB. Location attached${acc}, as reported by your device.`);
    } catch (err) {
      clearCapturedPhoto();
      photoStatus(`${err.message} The photo was not attached; you can still publish without it.`);
    }
  }

  function updatePublishState() {
    const form = document.getElementById("postForm");
    if (!form) return;
    const req = ["food_name", "quantity", "prepared_at", "pickup_deadline", "location"];
    const fieldsOk = req.every((n) => form.elements[n] && String(form.elements[n].value || "").trim() !== "");
    const boxes = [...document.querySelectorAll('input[name="safety_check"]')];
    const allChecked = boxes.length > 0 && boxes.every((b) => b.checked);
    const btn = document.getElementById("publishListingBtn");
    if (btn) btn.disabled = !(fieldsOk && allChecked);
  }

  // ---- Countdown Ticker (1s) --------------------------------------------
  function startCountdownTick() {
    clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      renderSimClockReadout();
      document.querySelectorAll(".countdown[data-deadline]").forEach((el) => {
        const cd = formatCountdown(el.dataset.deadline);
        if (el.textContent !== "Collected") {
          el.textContent = cd.text;
          el.classList.toggle("urgent", cd.urgent);
        }
      });
      (allBatches || []).forEach((l) => {
        const uw = getWindowUrgencyInfo(l);
        const badgeEl = document.querySelector(`[data-urgency-listing="${l.id}"]`);
        if (badgeEl) {
          badgeEl.innerHTML = `<span class="sig-dot ${uw.dot}"></span>${escapeHtml(l.status === "collected" ? "Picked Up" : (l.audit_status || uw.badgeText))}`;
          badgeEl.className = `status-badge ${uw.badgeClass}`;
        }
        const btnEl = document.querySelector(`[data-claim-btn="${l.id}"]`);
        if (btnEl && uw.expired) {
          btnEl.disabled = true;
          btnEl.textContent = "Locked";
        }
      });
    }, 1000);
  }

  // ---- DOM Event Wiring & Init ------------------------------------------
  function wireEvents() {
    // Modal actions
    document.querySelectorAll(".claim-check").forEach((cb) => {
      cb.addEventListener("change", () => {
        document.getElementById("confirmClaimBtn").disabled = ![...document.querySelectorAll(".claim-check")].every((c) => c.checked);
      });
    });
    document.getElementById("cancelClaimModal")?.addEventListener("click", () => document.getElementById("claimModal").classList.add("hidden"));
    document.getElementById("confirmClaimBtn")?.addEventListener("click", async () => {
      try {
        const res = await api(`/api/listings/${pendingClaimListingId}/claim`, {
          method: "POST",
          body: JSON.stringify({
            checklist_accepted: true,
            ...(pendingClaimExpectedVersion != null ? { expected_version: pendingClaimExpectedVersion } : {}),
          }),
        });
        document.getElementById("claimModal").classList.add("hidden");
        showToast(`Claimed! Handover code: ${res.pickup_code}`);
        await refreshAllViews();
      } catch (err) {
        document.getElementById("claimModal").classList.add("hidden");
        if (err.status === 409 && err.data?.conflict) {
          showClaimConflictModal(err.message, err.data.conflict, err.data.alternatives);
          await refreshAllViews();
        } else {
          showToast(friendlyError(err), true);
        }
      }
    });

    document.getElementById("closeClaimConflictModal")?.addEventListener("click", () => document.getElementById("claimConflictModal").classList.add("hidden"));

    document.getElementById("cancelPickupModal")?.addEventListener("click", () => document.getElementById("pickupCodeModal").classList.add("hidden"));
    document.getElementById("confirmPickupModalBtn")?.addEventListener("click", async () => {
      const code = (document.getElementById("pickupCodeInput")?.value || "").trim();
      if (!/^\d{4}$/.test(code)) return showToast("Enter a valid 4-digit handover code.", true);
      try {
        await api(`/api/listings/${pendingPickupListingId}/pickup`, { method: "POST", body: JSON.stringify({ code }) });
        document.getElementById("pickupCodeModal").classList.add("hidden");
        showToast("Pickup confirmed! Handover receipt created.");
        await refreshAllViews();
      } catch (err) {
        showToast(friendlyError(err), true);
      }
    });

    document.getElementById("cancelMissedModal")?.addEventListener("click", () => document.getElementById("missedModal").classList.add("hidden"));
    document.getElementById("confirmMissedBtn")?.addEventListener("click", async () => {
      const reason = (document.getElementById("missedReasonInput")?.value || "").trim();
      try {
        const res = await api(`/api/listings/${pendingMissedListingId}/missed`, {
          method: "POST",
          body: JSON.stringify(reason ? { reason } : {}),
        });
        document.getElementById("missedModal").classList.add("hidden");
        showToast(`Marked missed. Batch status: ${humanize(res.status)}.`);
        await refreshAllViews();
      } catch (err) {
        showToast(friendlyError(err), true);
      }
    });

    document.getElementById("cancelReleaseModal")?.addEventListener("click", () => document.getElementById("releaseModal").classList.add("hidden"));
    document.getElementById("confirmReleaseBtn")?.addEventListener("click", async () => {
      const reason = (document.getElementById("releaseReasonInput")?.value || "").trim();
      if (!reason) return showToast("Reason is required.", true);
      try {
        const res = await api(`/api/listings/${pendingReleaseListingId}/release`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
        document.getElementById("releaseModal").classList.add("hidden");
        showToast(`Claim released. Status: ${humanize(res.status)}.`);
        await refreshAllViews();
      } catch (err) {
        showToast(friendlyError(err), true);
      }
    });

    document.querySelectorAll(".flag-preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById("flagUnsafeReasonInput").value = btn.dataset.reason || "";
      });
    });
    document.getElementById("cancelFlagUnsafeModal")?.addEventListener("click", () => document.getElementById("flagUnsafeModal").classList.add("hidden"));
    document.getElementById("confirmFlagUnsafeBtn")?.addEventListener("click", async () => {
      const reason = (document.getElementById("flagUnsafeReasonInput")?.value || "").trim();
      if (!reason) return showToast("Reason is required.", true);
      try {
        await api(`/api/listings/${pendingFlagUnsafeListingId}/flag-unsafe`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
        document.getElementById("flagUnsafeModal").classList.add("hidden");
        showToast("Batch flagged unsafe and removed.");
        await refreshAllViews();
      } catch (err) {
        showToast(friendlyError(err), true);
      }
    });

    document.getElementById("cancelRejectProfileModal")?.addEventListener("click", () => document.getElementById("rejectProfileModal").classList.add("hidden"));
    document.getElementById("confirmRejectProfileBtn")?.addEventListener("click", async () => {
      const reason = (document.getElementById("rejectProfileReasonInput")?.value || "").trim();
      if (!reason) return showToast("Rejection reason is required.", true);
      try {
        await api(`/api/admin/profiles/${pendingRejectUserId}/reject`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
        document.getElementById("rejectProfileModal").classList.add("hidden");
        showToast("Profile rejected.");
        await loadUsers();
        await refreshAllViews();
      } catch (err) {
        showToast(friendlyError(err), true);
      }
    });

    // Receipt Modal controls
    document.getElementById("toggleReceiptTextBtn")?.addEventListener("click", () => {
      const pre = document.getElementById("receiptTextPreview");
      const hiddenNow = pre.classList.toggle("hidden");
      document.getElementById("toggleReceiptTextBtn").textContent = hiddenNow ? "Text View" : "Hide Text View";
    });
    document.getElementById("closeReceiptModal")?.addEventListener("click", () => document.getElementById("receiptModal").classList.add("hidden"));
    document.getElementById("downloadReceiptJsonBtn")?.addEventListener("click", () => {
      if (activeReceiptListingId != null) window.downloadReceipt(activeReceiptListingId, "json");
    });
    document.getElementById("downloadReceiptTextBtn")?.addEventListener("click", () => {
      if (activeReceiptListingId != null) window.downloadReceipt(activeReceiptListingId, "text");
    });
    document.getElementById("printReceiptBtn")?.addEventListener("click", () => {
      if (!activeReceiptData) return;
      document.body.classList.add("printing-receipt");
      const cleanup = () => document.body.classList.remove("printing-receipt");
      window.addEventListener("afterprint", cleanup, { once: true });
      window.print();
      setTimeout(cleanup, 1000);
    });

    // Surplus Composer & Profile Forms
    bindProfileForm("profileForm", "profileError", "donor");
    bindProfileForm("receiverProfileForm", "receiverProfileError", "receiver");

    document.getElementById("prefillWindowBtn")?.addEventListener("click", prefillPostWindow);

    // Info-only buttons (the header ⓘ and the "?" buttons) only had hover tooltips, so tapping
    // them on a phone did nothing. Show the same text as a toast on click/tap as well.
    document.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-tip]");
      if (!btn || btn.hasAttribute("onclick")) return;
      if (btn.id === "complianceInfoBtn" || btn.textContent.trim() === "?") showToast(btn.dataset.tip);
    });

    document.getElementById("photoOpenCameraBtn")?.addEventListener("click", openCamera);
    document.getElementById("photoTakeBtn")?.addEventListener("click", takePhoto);
    document.getElementById("photoCancelBtn")?.addEventListener("click", () => { stopCamera(); clearCapturedPhoto(); photoStatus(""); });
    document.getElementById("photoRemoveBtn")?.addEventListener("click", () => { clearCapturedPhoto(); photoStatus("Photo removed."); });
    document.addEventListener("visibilitychange", () => { if (document.hidden) stopCamera(); });

    const postForm = document.getElementById("postForm");
    if (postForm) {
      postForm.addEventListener("input", updatePublishState);
      postForm.addEventListener("change", updatePublishState);
      postForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const errBox = document.getElementById("postError");
        errBox.classList.add("hidden");
        const fd = new FormData(e.target);
        const allergens = String(fd.get("allergens") || "").split(",").map((s) => s.trim()).filter(Boolean);
        try {
          const created = await api("/api/listings", {
            method: "POST",
            body: JSON.stringify({
              food_name: fd.get("food_name"),
              quantity: fd.get("quantity"),
              diet: fd.get("diet"),
              category: fd.get("category") || "cooked",
              zone: fd.get("zone") || currentUser?.zone || "main-campus",
              allergens,
              prepared_at: toIsoWithOffset(fd.get("prepared_at")),
              pickup_deadline: toIsoWithOffset(fd.get("pickup_deadline")),
              location: fd.get("location"),
              checklist_accepted: true,
              allow_individual_claims: Boolean(document.getElementById("allowIndividualClaims")?.checked),
              ...(fd.get("pickup_start") ? { pickup_start: toIsoWithOffset(fd.get("pickup_start")) } : {}),
              ...(fd.get("expires_at") ? { expires_at: toIsoWithOffset(fd.get("expires_at")) } : {}),
              ...(selectedPhotoDataUrl && selectedPhotoLocation ? { photo: selectedPhotoDataUrl, photo_location: selectedPhotoLocation } : {}),
            }),
          });
          e.target.reset();
          stopCamera();
          clearCapturedPhoto();
          photoStatus("");
          updatePublishState();
          showToast("Surplus batch published!");
          await refreshAllViews();
          navigateTo(`/batches/${created.id}`);
        } catch (err) {
          errBox.textContent = friendlyError(err);
          errBox.classList.remove("hidden");
        }
      });
    }

    document.getElementById("volunteerForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const note = document.getElementById("volunteerNote");
      const msg = document.getElementById("volunteerMsg");
      if (!note.value.trim()) return;
      if (await submitVolunteerOffer(note.value.trim(), null, msg)) note.value = "";
    });

    document.getElementById("demandForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = document.getElementById("demandFormMsg");
      try {
        await api("/api/demand", {
          method: "POST",
          body: JSON.stringify({
            quantity: parseInt(document.getElementById("demandQty").value, 10),
            unit: document.getElementById("demandUnit").value.trim(),
            diet: document.getElementById("demandDiet").value,
            zone: document.getElementById("demandZone").value,
            needed_by: toIsoWithOffset(document.getElementById("demandNeededBy").value),
          }),
        });
        e.target.reset();
        const nb = document.getElementById("demandNeededBy");
        if (nb) nb.value = toDatetimeLocalValue(getAppNowMs() + 120 * 60000);
        if (msg) msg.textContent = "Demand tag published.";
        await refreshAllViews();
      } catch (err) {
        if (msg) msg.textContent = friendlyError(err);
      }
    });

    // Filters & Refresh buttons
    document.getElementById("userSelect")?.addEventListener("change", async (e) => {
      if (authMode !== "demo") return;
      currentUser = users.find((u) => String(u.id) === e.target.value) || users[0];
      if (currentUser) localStorage.setItem(USER_STORAGE_KEY, String(currentUser.id));
      updateUserBadge();
      await refreshAllViews();
    });

    ["batchStatusFilter", "batchCategoryFilter", "batchDietFilter", "zoneFilter", "widerRegionToggle"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", async () => {
        await refreshAllViews();
      });
    });
    document.getElementById("batchSearchInput")?.addEventListener("input", renderBatchesBoard);
    document.getElementById("matchDemandOnlyToggle")?.addEventListener("change", renderBatchesBoard);

    document.getElementById("refreshBtn")?.addEventListener("click", refreshAllViews);
    document.getElementById("refreshInspectorBtn")?.addEventListener("click", () => {
      if (currentRoute.batchId != null) loadBatchInspector(currentRoute.batchId);
    });
    document.getElementById("refreshMyListingsBtn")?.addEventListener("click", loadMyListings);
    document.getElementById("refreshRecoveryBtn")?.addEventListener("click", loadRecovery);
    document.getElementById("refreshHistoryBtn")?.addEventListener("click", loadHistory);
    document.getElementById("refreshAdminBtn")?.addEventListener("click", () => { loadUsers(); loadAdminProfiles(); });
    document.getElementById("refreshProfilesBtn")?.addEventListener("click", loadAdminProfiles);

    document.getElementById("auditBatchFilter")?.addEventListener("change", loadAuditAndReceipts);
    document.getElementById("auditTypeFilter")?.addEventListener("change", loadAuditTrail);
    document.getElementById("auditStatusFilter")?.addEventListener("change", loadAuditTrail);
    document.getElementById("clearAuditFiltersBtn")?.addEventListener("click", () => {
      document.getElementById("auditBatchFilter").value = "";
      document.getElementById("auditTypeFilter").value = "";
      document.getElementById("auditStatusFilter").value = "";
      loadAuditAndReceipts();
    });
    document.getElementById("refreshAuditBtn")?.addEventListener("click", loadAuditAndReceipts);
    document.getElementById("exportEvidenceBtn")?.addEventListener("click", exportDemoEvidence);

    // Authentication (session login/register/logout; demo selector is separate)
    document.getElementById("authBtn")?.addEventListener("click", () => showAuthModal("login"));
    document.addEventListener("click", (e) => {
      const trigger = e.target.closest("[data-open-auth]");
      if (!trigger) return;
      const mode = trigger.getAttribute("data-open-auth") === "register" ? "register" : "login";
      showAuthModal(mode);
    });
    document.getElementById("authCloseBtn")?.addEventListener("click", hideAuthModal);
    document.getElementById("authTabLogin")?.addEventListener("click", () => setAuthTab("login"));
    document.getElementById("authTabRegister")?.addEventListener("click", () => setAuthTab("register"));
    document.getElementById("loginForm")?.addEventListener("submit", handleLogin);
    document.getElementById("registerForm")?.addEventListener("submit", handleRegister);
    document.getElementById("logoutBtn")?.addEventListener("click", handleLogout);
    document.getElementById("authModal")?.addEventListener("click", (e) => {
      if (e.target.id === "authModal") hideAuthModal();
    });

    // Sticky Simulation Dock Controls
    document.getElementById("simPlus15mBtn")?.addEventListener("click", () => advanceClock({ minutes: 15 }));
    document.getElementById("simPlus1hBtn")?.addEventListener("click", () => advanceClock({ hours: 1 }));
    document.getElementById("simJumpExpiryBtn")?.addEventListener("click", jumpToExpiry);
    document.getElementById("simResetClockBtn")?.addEventListener("click", resetClock);
    document.getElementById("loadDemoScenariosBtn")?.addEventListener("click", loadDemoScenarios);
  }

  // ---- Body-Mounted Floating Tooltip (Never Clipped or Blocked) ---------
  function initFloatingTooltips() {
    let tipEl = document.getElementById("prTooltip");
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.id = "prTooltip";
      tipEl.className = "pr-tooltip";
      tipEl.setAttribute("role", "tooltip");
      tipEl.setAttribute("aria-hidden", "true");
      document.body.appendChild(tipEl);
    }
    let activeTarget = null;

    function hideTip() {
      activeTarget = null;
      tipEl.classList.remove("is-visible");
      tipEl.setAttribute("aria-hidden", "true");
    }

    function showTip(target) {
      const text = target && target.getAttribute("data-tip");
      if (!text) {
        hideTip();
        return;
      }
      activeTarget = target;
      tipEl.textContent = text;
      tipEl.setAttribute("aria-hidden", "false");
      tipEl.style.left = "0px";
      tipEl.style.top = "0px";

      const rect = target.getBoundingClientRect();
      const tw = tipEl.offsetWidth || 160;
      const th = tipEl.offsetHeight || 28;
      const margin = 10;

      const placeBelow = Boolean(target.closest(".pr-header-wrap")) || rect.top - th - 10 < margin;
      let top = placeBelow ? rect.bottom + 8 : rect.top - th - 8;
      if (top + th > window.innerHeight - margin) {
        top = Math.max(margin, rect.top - th - 8);
      }
      if (top < margin) {
        top = Math.min(window.innerHeight - th - margin, rect.bottom + 8);
      }

      let left = rect.left + rect.width / 2 - tw / 2;
      left = Math.max(margin, Math.min(left, window.innerWidth - tw - margin));

      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
      tipEl.classList.add("is-visible");
    }

    document.addEventListener("mouseover", (e) => {
      const t = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
      if (t) showTip(t);
    });
    document.addEventListener("mouseout", (e) => {
      if (!activeTarget) return;
      const rel = e.relatedTarget;
      const next = rel && rel.closest ? rel.closest("[data-tip]") : null;
      if (!next || next !== activeTarget) {
        if (next) showTip(next);
        else hideTip();
      }
    });
    document.addEventListener("focusin", (e) => {
      const t = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
      if (t) showTip(t);
    });
    document.addEventListener("focusout", (e) => {
      if (!activeTarget) return;
      const rel = e.relatedTarget;
      if (!rel || !activeTarget.contains(rel)) hideTip();
    });
    document.addEventListener("mousedown", hideTip);
    window.addEventListener("scroll", hideTip, true);
    window.addEventListener("resize", hideTip);
  }

  // ---- Header Sliding Nav Cover (Follows Cursor Across Header Tabs) ----
  function initSlidingNavCover() {
    const nav = document.querySelector(".pr-nav-pills");
    const cover = document.getElementById("navPillCover");
    if (!nav || !cover) return;
    let hoveredLink = null;

    function placeCover(target, instant = false) {
      if (!target) {
        cover.style.opacity = "0";
        return;
      }
      if (instant) nav.classList.add("no-cover-anim");
      nav.classList.add("has-cover");
      cover.style.width = `${Math.round(target.offsetWidth)}px`;
      cover.style.transform = `translateX(${Math.round(target.offsetLeft)}px)`;
      cover.style.opacity = "1";
      if (instant) {
        void cover.offsetWidth;
        nav.classList.remove("no-cover-anim");
      }
    }

    function syncActiveCover(instant = false) {
      const target = hoveredLink || nav.querySelector(".nav-pill.active");
      placeCover(target, instant);
    }

    window.syncNavPillCover = syncActiveCover;

    nav.querySelectorAll(".nav-pill").forEach((pill) => {
      pill.addEventListener("mouseenter", () => { hoveredLink = pill; placeCover(pill); });
      pill.addEventListener("focus", () => { hoveredLink = pill; placeCover(pill); });
      pill.addEventListener("click", () => { hoveredLink = pill; placeCover(pill); });
    });
    nav.addEventListener("mouseleave", () => { hoveredLink = null; syncActiveCover(); });
    nav.addEventListener("focusout", (e) => {
      if (!nav.contains(e.relatedTarget)) { hoveredLink = null; syncActiveCover(); }
    });
    window.addEventListener("resize", () => syncActiveCover(true));
    if (typeof window.ResizeObserver === "function") {
      new window.ResizeObserver(() => syncActiveCover(true)).observe(nav);
    }
    window.requestAnimationFrame(() => syncActiveCover(true));
  }

  // ---- Boot Sequence ----------------------------------------------------
  (async function init() {
    initFloatingTooltips();
    initSlidingNavCover();
    applyInitialRouteUi();
    wireEvents();
    if (currentRoute.view === "home") {
      ensureMapInitialized(new URLSearchParams(window.location.search).has("listing"));
    }

    let authenticated = false;
    try {
      const status = await api("/api/auth/status");
      authMode = status.demo_mode ? "demo" : "real";
      updateAuthUI();
      if (authMode === "demo") {
        await loadUsers();
        if (!currentUser) {
          currentUser = users.find((u) => u.role === "agency" && u.approved) || users[0];
          if (currentUser) localStorage.setItem(USER_STORAGE_KEY, String(currentUser.id));
        }
        updateUserBadge();
        authenticated = true;
      } else {
        try {
          const me = await api("/api/me");
          currentUser = me.user;
          csrfToken = me.csrf_token;
          signedOut = false;
          updateAuthUI();
          updateUserBadge();
          authenticated = true;
        } catch (err) {
          if (err.status === 401) {
            currentUser = null;
            csrfToken = null;
            signedOut = true;
            updateAuthUI();
            updateUserBadge();
          } else {
            throw err;
          }
        }
      }
    } catch (err) {
      currentUser = null;
      csrfToken = null;
      signedOut = true;
      updateAuthUI();
    }
    await loadClock();
    await loadUsers();
    await refreshAllViews();

    // Pre-populate clean time defaults anchored on active clock
    prefillPostWindow();
    const nb = document.getElementById("demandNeededBy");
    if (nb && !nb.value) nb.value = toDatetimeLocalValue(getAppNowMs() + 120 * 60000);

    await syncRouteView();
    startCountdownTick();
  })();
})();
