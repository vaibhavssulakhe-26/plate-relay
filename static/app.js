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
      case 401: return "Please choose a demo user first.";
      case 403: return err.message || "Permission denied for active demo user.";
      case 404: return `${err.message || "Item not found"}. Refresh and try again.`;
      case 413: return "That upload is too large (max 200 KB).";
      default: return err.message || "Something went wrong. Please try again.";
    }
  }

  function emptyState(title, hint = "") {
    return `<div class="empty-state"><strong>${escapeHtml(title)}</strong>${hint ? `<p class="muted">${escapeHtml(hint)}</p>` : ""}</div>`;
  }

  function errorState(err, what) {
    return `<div class="empty-state error-state"><strong>Couldn't load ${escapeHtml(what)}</strong><p class="muted">${escapeHtml(friendlyError(err))}</p></div>`;
  }

  // ---- Shared State & Clock Simulator -----------------------------------
  let users = [];
  let currentUser = null;
  let allBatches = [];
  let openDemands = [];
  let zonesCache = null;
  let latestStats = null;
  let latestEnforcement = null;
  const listingNames = new Map();

  let currentRoute = { view: "home", batchId: null };
  let activeInspectorBatch = null;
  let selectedPhotoDataUrl = null;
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
    if (currentUser) headers["X-User-Id"] = String(currentUser.id);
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
      badge.textContent = simClock.simulationMode ? "Simulation Mode: ACTIVE" : "Simulation Mode: OFF (Live)";
      badge.className = `status-badge ${simClock.simulationMode ? "amber" : "emerald"}`;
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
    try {
      applyClockState(await api("/api/clock"));
    } catch (_err) {
      renderSimClockBar();
    }
  }

  async function advanceClock(delta) {
    try {
      const res = await api("/api/clock/advance", { method: "POST", body: JSON.stringify(delta) });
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
      const res = await api("/api/clock/jump-to-expiry", { method: "POST" });
      applyClockState(res);
      showToast(`Jumped to expiry of ${res.jumped_to_food_name || "next batch"} (${res.expired_count} expired)`);
      await refreshAllViews();
    } catch (err) {
      showToast(friendlyError(err), true);
    }
  }

  async function resetClock() {
    try {
      applyClockState(await api("/api/clock/reset", { method: "POST" }));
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
      const res = await api("/api/demo/scenarios", { method: "POST", body: JSON.stringify({ preset }) });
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
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    const matchBatch = path.match(/^\/batches\/(\d+)$/);
    if (matchBatch) return { view: "batchDetail", batchId: Number(matchBatch[1]) };
    if (path === "/batches" || path === "/app") return { view: "batches", batchId: null };
    if (path === "/donor") return { view: "donor", batchId: null };
    if (path === "/receiver") return { view: "receiver", batchId: null };
    if (path === "/audit") return { view: "audit", batchId: null };
    return { view: "home", batchId: null };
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

  async function syncRouteView() {
    currentRoute = parseLocation();
    applyQueryFromUrl();

    document.querySelectorAll(".route-view").forEach((sec) => {
      sec.classList.toggle("active", sec.dataset.view === currentRoute.view);
    });

    const activeNavKey = currentRoute.view === "batchDetail" ? "batches" : currentRoute.view;
    document.querySelectorAll("[data-nav]").forEach((link) => {
      link.classList.toggle("active", link.dataset.nav === activeNavKey);
    });

    const titles = {
      home: "Plate Relay — Map Hub (HLT-WM-06)",
      batches: "Surplus Batches — Plate Relay",
      batchDetail: `Batch #PR-${String(currentRoute.batchId || "").padStart(3, "0")} Inspector — Plate Relay`,
      donor: "Donor Portal — Plate Relay",
      receiver: "Receiver Portal — Plate Relay",
      audit: "Audit Trail & Receipts — Plate Relay",
    };
    document.title = titles[currentRoute.view] || "Plate Relay";

    if (currentRoute.view === "home" && window.PlateRelayMap) {
      window.PlateRelayMap.ensureRunning();
      renderHomeHud();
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
    let badgeText = l.status === "collected" ? "Picked up" : l.status === "claimed" ? "Claimed" : "Open window";
    let badgeClass = l.status === "collected" || l.status === "available" ? "emerald" : "neutral";

    if (l.flagged_unsafe || l.status === "cancelled") {
      level = "removed";
      badgeText = l.flagged_unsafe ? "Removed: unsafe/spoiled" : "Removed";
      badgeClass = "crimson";
    } else if (l.status === "collected") {
      level = "collected";
      badgeText = "PICKED_UP";
      badgeClass = "emerald";
    } else if (expired) {
      level = "expired";
      badgeText = "EXPIRED";
      badgeClass = "crimson";
    } else if (upcoming) {
      const minsToOpen = Math.max(1, Math.ceil((startMs - nowMs) / 60000));
      level = "upcoming";
      badgeText = `Opens in ${minsToOpen}m`;
      badgeClass = "amber";
    } else if (remWindowSec <= 15 * 60) {
      level = "critical";
      badgeText = `<15m critical`;
      badgeClass = "crimson";
    } else if (remWindowSec <= 30 * 60) {
      level = "warning";
      badgeText = `<30m closing soon`;
      badgeClass = "amber";
    }

    const totalMs = Math.max(60000, deadlineMs - startMs);
    const remainingRatio = Math.max(0, Math.min(1, (deadlineMs - nowMs) / totalMs));
    return { level, badgeText, badgeClass, expired, upcoming, holdingMins, remainingRatio };
  }

  function renderListingBadges(l) {
    const badges = [];
    if (l.is_sample) badges.push(`<span class="badge sample-tag">Sample / Mock Data</span>`);
    if (l.flagged_unsafe) badges.push(`<span class="badge crimson" title="${escapeHtml(l.unsafe_reason || "")}">Removed: Unsafe</span>`);
    if (l.relist_count > 0) badges.push(`<span class="badge neutral">Relisted ${l.relist_count}×</span>`);
    if (l.safety_badge === "not_verified") {
      const detail = (l.safety_reasons || []).map(humanize).join(", ");
      badges.push(`<span class="badge amber" title="${escapeHtml(detail)}">Safety not verified</span>`);
    } else if (l.donor_details_reviewed) {
      badges.push(`<span class="badge emerald" title="Admin checked registration details (not a food inspection)">Donor details reviewed</span>`);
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
    badge.textContent = `${humanize(currentUser.role)} · ${st}`;
    badge.className = `status-badge ${currentUser.blocked ? "crimson" : currentUser.approved ? "emerald" : "amber"}`;
  }

  function switchDemoUserByRole(role) {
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

  // ---- Core Data Loaders & Sync -----------------------------------------
  async function loadBatchesAndLists() {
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
  }

  async function loadDemands() {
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
    try {
      latestEnforcement = await api("/api/enforcement");
    } catch (_err) {
      latestEnforcement = null;
    }

    const statsLine = document.getElementById("statsLine");
    if (statsLine && latestStats) {
      const c = latestStats.listings || {};
      statsLine.textContent = `Open ${c.available || 0} · Claimed ${c.claimed || 0} · Picked Up ${c.collected || 0} · Expired ${c.expired || 0} · Removed ${c.cancelled || 0} · Missed ${latestStats.missed_claims || 0}`;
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

    if (window.PlateRelayMap) {
      window.PlateRelayMap.updateData({
        users,
        batches: window._hubBatches || allBatches,
        demands: openDemands,
      });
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

    const donors = users.filter((u) => u.role === "canteen" && u.approved && !u.blocked);
    const receivers = users.filter((u) => u.role === "agency" && u.approved && !u.blocked);
    const partnerTotal = donors.length + receivers.length;
    const activeTotal = open.length + claimed.length;
    const demandQtyTotal = openDemands.reduce((acc, d) => acc + (Number(d.quantity) || 0), 0);

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };
    setTxt("hubOpenCount", open.length);
    setTxt("hubUrgentCount", urgent.length);
    setTxt("hubClaimedCount", claimed.length);
    setTxt("hubIssueCount", issues.length);
    setTxt("hubTotalActive", activeTotal);
    setTxt("hubUrgentDelta", `+${urgent.length} <30m urgent · ${collected.length} collected`);
    setTxt("hubPartnerRatio", partnerTotal ? (receivers.length / Math.max(1, partnerTotal)).toFixed(2) : "0.00");
    setTxt("hubPartnerCountSub", `${donors.length} Donors · ${receivers.length} NGOs`);
    setTxt("hubDonorCountPill", `${donors.length} Approved Donors`);
    setTxt("hubReceiverCountPill", `${receivers.length} Verified Receivers`);
    setTxt("hubPeakDemandQty", demandQtyTotal);

    // Safe buffer stability gauge position (live healthy ratio)
    const stabilityEl = document.getElementById("hubStabilityPill");
    if (stabilityEl) {
      const denom = Math.max(1, activeTotal + issues.length);
      const healthyRatio = Math.max(0.14, Math.min(0.86, (open.length + collected.length - urgent.length * 0.4) / denom));
      stabilityEl.style.left = `${Math.round(healthyRatio * 100)}%`;
      stabilityEl.className = `scale-pill ${issues.length > open.length ? "crimson" : urgent.length > 0 ? "amber" : "emerald"}`;
    }

    // Visual KPI distribution bar (ui1.mp4 Fleet Efficiency strip)
    const barsEl = document.getElementById("hubPulseBars");
    if (barsEl) {
      const buckets = [
        ...Array(Math.max(2, open.length)).fill("var(--emerald)"),
        ...Array(urgent.length).fill("var(--amber)"),
        ...Array(claimed.length).fill("#3B82F6"),
        ...Array(issues.length).fill("var(--crimson)"),
      ].slice(0, 18);
      while (buckets.length < 10) buckets.push("rgba(203, 213, 225, 0.5)");
      barsEl.innerHTML = buckets
        .map((c, idx) => `<span class="pulse-bar-seg" style="background:${c};height:${10 + ((idx * 7) % 18)}px;"></span>`)
        .join("");
    }

    // Soonest Closing Hero Card (with ui1.mp4 route connector nodes)
    const nextBatch = open[0] || claimed[0] || pool[0];
    const heroCode = document.getElementById("heroBatchCode");
    const heroBadge = document.getElementById("heroUrgencyBadge");
    const heroBody = document.getElementById("heroBatchContent");
    if (heroBody && heroCode && heroBadge) {
      if (!nextBatch) {
        heroCode.textContent = "#PR-NONE";
        heroBadge.textContent = "Idle";
        heroBadge.className = "status-badge neutral";
        heroBody.innerHTML = `
          <p class="muted">No surplus batches loaded yet.</p>
          <button type="button" class="btn primary btn-sm" onclick="document.getElementById('loadDemoScenariosBtn')?.click()">Load [SAMPLE] Scenarios</button>
        `;
      } else {
        const uw = getWindowUrgencyInfo(nextBatch);
        const cd = formatCountdown(nextBatch.pickup_deadline);
        heroCode.textContent = `#PR-${String(nextBatch.id).padStart(3, "0")}`;
        heroBadge.textContent = uw.badgeText;
        heroBadge.className = `status-badge ${uw.badgeClass}`;
        const pct = Math.max(8, Math.round(uw.remainingRatio * 100));
        const fillCls = uw.level === "critical" || uw.expired ? "crimson" : uw.level === "warning" ? "amber" : "emerald";
        heroBody.innerHTML = `
          <div><strong>${escapeHtml(nextBatch.food_name)}</strong> · <span class="tabular-nums">${escapeHtml(nextBatch.quantity)}</span></div>
          <div class="countdown-bar">
            <span class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(nextBatch.pickup_deadline)}">${nextBatch.status === "collected" ? "Picked Up" : cd.text}</span>
            <span class="muted tabular-nums">${fmtDate(nextBatch.pickup_deadline)}</span>
          </div>
          <div class="progress-track"><div class="progress-fill ${fillCls}" style="width:${pct}%"></div></div>
          <div class="route-connector">
            <div class="route-node">${escapeHtml(nextBatch.canteen_name)} (${escapeHtml(nextBatch.location)})</div>
            <div class="route-node dest">${escapeHtml(nextBatch.latest_claim?.agency_name || zoneLabel(nextBatch.zone, nextBatch.region))}</div>
          </div>
          <div class="badge-row">${renderListingBadges(nextBatch)}</div>
          <div class="hud-card-actions">
            <a href="/batches/${nextBatch.id}" data-route-link class="btn primary btn-sm">Inspect Batch</a>
            <a href="/batches" data-route-link class="btn secondary btn-sm">View All (${pool.length})</a>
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
      titleEl.textContent = "Select a Donor or Receiver Pin";
      bodyEl.innerHTML = `<p class="muted">Click any marker on the map to inspect verification state, live batches, or demand tags.</p>`;
      return;
    }

    const pool = window._hubBatches || allBatches || [];
    const isDonor = user.role === "canteen";
    titleEl.textContent = user.name;
    const statusBadge = user.blocked
      ? `<span class="status-badge crimson">Blocked</span>`
      : user.approved
        ? `<span class="status-badge emerald">Approved Partner</span>`
        : `<span class="status-badge amber">Pending Approval</span>`;

    if (isDonor) {
      const batches = pool.filter((b) => b.canteen_id === user.id && (b.status === "available" || b.status === "claimed"));
      const batchRows = batches.slice(0, 3).map((b) => `
        <a href="/batches/${b.id}" data-route-link class="row-card" style="text-decoration:none;padding:8px 10px;">
          <div>
            <strong>${escapeHtml(b.food_name)}</strong>
            <div class="muted tabular-nums">${escapeHtml(b.quantity)} · ${escapeHtml(b.audit_status || humanize(b.status))}</div>
          </div>
          <span class="status-badge ${getWindowUrgencyInfo(b).badgeClass}">${escapeHtml(getWindowUrgencyInfo(b).badgeText)}</span>
        </a>
      `).join("");
      bodyEl.innerHTML = `
        <div class="badge-row">${statusBadge} <span class="badge neutral">Donor · ${escapeHtml(zoneLabel(user.zone, user.region))}</span></div>
        <div class="stack" style="margin-top:8px;">${batchRows || emptyState("No active surplus", "Switch to Donor or Load Demo Scenarios.")}</div>
        <div class="hud-card-actions" style="margin-top:8px;">
          <a href="/batches?zone=${encodeURIComponent(user.zone || "")}" data-route-link class="btn primary btn-sm">Filter Zone Batches</a>
        </div>
      `;
    } else {
      const claims = pool.filter((b) => b.latest_claim?.agency_id === user.id && b.latest_claim?.status === "active");
      const demands = openDemands.filter((d) => d.agency_id === user.id);
      bodyEl.innerHTML = `
        <div class="badge-row">${statusBadge} <span class="badge neutral">Receiver · ${escapeHtml(zoneLabel(user.zone, user.region))}</span></div>
        <p class="muted" style="margin-top:6px;">Active claims: <strong class="tabular-nums">${claims.length}</strong> · Open demand tags: <strong class="tabular-nums">${demands.length}</strong></p>
        ${demands.slice(0, 2).map((d) => `<div class="demand-tag-chip" style="margin-top:4px;">Needs ${d.quantity} ${escapeHtml(d.unit)} (${escapeHtml(humanize(d.diet))})</div>`).join("")}
        <div class="hud-card-actions" style="margin-top:8px;">
          <a href="/batches?zone=${encodeURIComponent(user.zone || "")}" data-route-link class="btn primary btn-sm">Zone Batches</a>
          <a href="/receiver" data-route-link class="btn secondary btn-sm">Receiver Portal</a>
        </div>
      `;
    }
  }

  // ---- Route 2: Batches Board (/batches) --------------------------------
  function renderBatchesDemandStrip() {
    const strip = document.getElementById("batchesDemandStrip");
    if (!strip) return;
    if (!openDemands.length) {
      strip.innerHTML = `<span class="muted">No active demand requests in this locality filter.</span>`;
      return;
    }
    strip.innerHTML = openDemands
      .map((d) => `<span class="demand-tag-chip tabular-nums"><strong>${escapeHtml(d.agency_name)}</strong>: ${d.quantity} ${escapeHtml(d.unit)} · ${escapeHtml(humanize(d.diet))} · ${escapeHtml(zoneLabel(d.zone, d.region))}</span>`)
      .join("");
  }

  function renderBatchesBoard() {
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
      grid.innerHTML = emptyState(
        "No surplus batches match these filters",
        "Try selecting All Batches, clearing filters, or loading [SAMPLE] Demo Scenarios."
      );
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
        const canRace = l.status === "available" && !claimLocked && (simClock.simulationMode || currentUser?.role === "admin");
        const matched = matchingDemandsForBatch(l);
        const statusCls = l.flagged_unsafe || l.status === "cancelled"
          ? "status-removed"
          : l.status === "expired"
            ? "status-expired"
            : l.status === "claimed"
              ? "status-claimed"
              : uw.level === "critical"
                ? "urgency-critical"
                : uw.level === "warning"
                  ? "urgency-warning"
                  : "";
        const heldHrs = Math.floor(uw.holdingMins / 60);
        const heldRem = uw.holdingMins % 60;
        const heldText = heldHrs > 0 ? `${heldHrs}h ${heldRem}m` : `${uw.holdingMins}m`;

        return `
          <article class="card batch-card ${statusCls}">
            <div class="card-top">
              <div>
                <span class="mono-id muted">#PR-${String(l.id).padStart(3, "0")} · v${l.lock_version || 1}</span>
                <div>
                  <a href="/batches/${l.id}" data-route-link class="batch-title-link">${escapeHtml(l.food_name)}</a>
                </div>
                <div class="muted tabular-nums">${escapeHtml(l.quantity)} · ${escapeHtml(humanize(l.category || "cooked"))} · ${l.diet === "veg" ? "Veg" : "Non-veg"}</div>
              </div>
              <span class="status-badge ${uw.badgeClass}" data-urgency-listing="${l.id}">${escapeHtml(l.audit_status || uw.badgeText)}</span>
            </div>

            <div class="countdown-bar">
              <span class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(l.pickup_deadline)}">${l.status === "collected" ? "Collected" : cd.text}</span>
              <span class="badge ${uw.badgeClass}">${escapeHtml(uw.badgeText)}</span>
            </div>

            <div class="badge-row">
              ${renderListingBadges(l)}
              ${matched.length ? `<span class="badge emerald">Matches ${matched.length} demand${matched.length > 1 ? "s" : ""}</span>` : ""}
              ${l.recovery_needed ? `<span class="badge crimson">Needs No-Show Recovery</span>` : ""}
            </div>

            ${l.window_caution ? `<div class="window-caution-box">${escapeHtml(l.window_caution)}</div>` : ""}

            <dl class="facts-grid">
              <div><dt>Donor</dt><dd>${escapeHtml(l.canteen_name)}</dd></div>
              <div><dt>Locality (Mock)</dt><dd>${escapeHtml(zoneLabel(l.zone, l.region))}</dd></div>
              <div><dt>Allergens</dt><dd>${l.allergens?.length ? escapeHtml(l.allergens.join(", ")) : "None listed"}</dd></div>
              <div><dt>Held Since Prep</dt><dd class="tabular-nums">${heldText}</dd></div>
              <div><dt>Location</dt><dd>${escapeHtml(l.location)}</dd></div>
              <div><dt>Deadline</dt><dd class="tabular-nums">${fmtDate(l.pickup_deadline)}</dd></div>
            </dl>

            ${l.latest_claim ? `<div class="muted">Latest claim: <strong>${escapeHtml(l.latest_claim.agency_name)}</strong> (${escapeHtml(humanize(l.latest_claim.status))})${l.my_pickup_code ? ` · Code <span class="pickup-code">${escapeHtml(l.my_pickup_code)}</span>` : ""}</div>` : ""}

            <div class="card-actions" style="margin-top:auto;">
              <a href="/batches/${l.id}" data-route-link class="btn secondary btn-sm">Inspect Batch</a>
              ${isAgency && l.status === "available" ? `<button type="button" class="btn primary btn-sm" data-claim-btn="${l.id}" ${claimLocked ? "disabled" : ""} onclick="openClaimModal(${l.id}, this.closest('.batch-card').querySelector('.batch-title-link').textContent, ${l.lock_version || 1})">${claimLocked ? "Locked" : "Claim Food"}</button>` : ""}
              ${canRace ? `<button type="button" class="btn secondary btn-sm" onclick="simulateCompetingRace(${l.id})">Simulate 2-Agency Race</button>` : ""}
              ${canFlag ? `<button type="button" class="btn danger-outline btn-sm" onclick="openFlagUnsafeModal(${l.id}, this.closest('.batch-card').querySelector('.batch-title-link').textContent)">Flag Unsafe</button>` : ""}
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
      const [batch, auditRes] = await Promise.all([
        api(`/api/listings/${lid}`),
        api(`/api/audit?listing_id=${lid}`).catch(() => ({ events: [] })),
      ]);
      activeInspectorBatch = batch;
      rememberListingNames([batch]);

      if (titleEl) titleEl.textContent = `#PR-${String(batch.id).padStart(3, "0")} · ${batch.food_name}`;
      if (subEl) subEl.textContent = `${batch.canteen_name} · ${zoneLabel(batch.zone, batch.region)} (mock) · Lock v${batch.lock_version || 1}`;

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
      const isBadEnd = batch.flagged_unsafe || batch.status === "expired" || batch.status === "cancelled";

      container.innerHTML = `
        <div class="lifecycle-stepper" aria-label="Batch rescue lifecycle">
          <div class="step-node ${batch.checklist_accepted ? "done" : "active"}">
            <span class="step-num">1</span>
            <span>Open Window &amp; Checklist</span>
          </div>
          <div class="step-node ${isClaimed ? "done" : isBadEnd ? "warn" : "active"}">
            <span class="step-num">2</span>
            <span>Atomic Lock (v${batch.lock_version || 1})</span>
          </div>
          <div class="step-node ${isCollected ? "done" : batch.status === "claimed" ? "active" : isBadEnd ? "warn" : ""}">
            <span class="step-num">3</span>
            <span>Receiver Handover Code</span>
          </div>
          <div class="step-node ${isCollected ? "done" : isBadEnd ? "warn" : ""}">
            <span class="step-num">4</span>
            <span>${isCollected ? "Receipt Sealed" : batch.recovery_needed ? "Recovery Needed" : isBadEnd ? "Closed / Removed" : "Audit Seal"}</span>
          </div>
        </div>

        <div class="stack-col">
          <section class="card glass-panel">
            <div class="card-top">
              <div>
                <span class="eyebrow-label">Batch Window &amp; Safety Overview</span>
                <h2>${escapeHtml(batch.food_name)}</h2>
              </div>
              <div class="card-actions">
                <span class="status-badge ${uw.badgeClass}">${escapeHtml(batch.audit_status || uw.badgeText)}</span>
                ${renderListingBadges(batch)}
              </div>
            </div>
            ${batch.photo_url ? `<img class="listing-photo" src="${escapeHtml(batch.photo_url)}" alt="${escapeHtml(batch.food_name)}" style="margin-bottom:12px;" />` : ""}
            ${batch.window_caution ? `<div class="window-caution-box" style="margin-bottom:10px;">${escapeHtml(batch.window_caution)}</div>` : ""}
            ${batch.safety_badge === "not_verified" ? `<div class="window-caution-box" style="margin-bottom:10px;"><strong>Safety not verified:</strong> ${(batch.safety_reasons || []).map(humanize).join(", ")}. Plate Relay never certifies food safety.</div>` : ""}
            <dl class="facts-grid">
              <div><dt>Quantity</dt><dd class="tabular-nums">${escapeHtml(batch.quantity)}</dd></div>
              <div><dt>Category / Diet</dt><dd>${escapeHtml(humanize(batch.category))} · ${batch.diet === "veg" ? "Veg" : "Non-veg"}</dd></div>
              <div><dt>Donor</dt><dd>${escapeHtml(batch.canteen_name)}</dd></div>
              <div><dt>Pickup Location</dt><dd>${escapeHtml(batch.location)}</dd></div>
              <div><dt>Prepared At</dt><dd class="tabular-nums">${fmtDate(batch.prepared_at)}</dd></div>
              <div><dt>Pickup Window</dt><dd class="tabular-nums">${fmtDate(batch.pickup_start)} &rarr; ${fmtDate(batch.pickup_deadline)}</dd></div>
              <div><dt>Hard Expiry</dt><dd class="tabular-nums">${fmtDate(batch.expires_at)}</dd></div>
              <div><dt>Countdown</dt><dd class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(batch.pickup_deadline)}">${batch.status === "collected" ? "Collected" : cd.text}</dd></div>
              <div><dt>Allergens</dt><dd>${batch.allergens?.length ? escapeHtml(batch.allergens.join(", ")) : "None listed"}</dd></div>
              <div><dt>Safety Checklist</dt><dd>${batch.checklist_accepted ? "Donor self-checklist ticked" : "Not ticked"}</dd></div>
            </dl>
          </section>

          <!-- Missed-Pickup Recovery Controls -->
          <section class="card">
            <div class="card-top">
              <div>
                <span class="eyebrow-label">Feature 8 · Missed-Pickup Recovery</span>
                <h3>No-Show Recovery &amp; Relist Controls</h3>
              </div>
              <span class="status-badge neutral tabular-nums">Relisted ${batch.relist_count || 0} / 3</span>
            </div>
            <div class="buffer-meter ${rec.can_relist ? "ok" : "bad"}">
              <div><strong>Safe Buffer Check:</strong> <span class="tabular-nums">${rec.remaining_buffer_minutes ?? 0}m</span> remaining before hard expiry (${fmtDate(batch.expires_at)}). Minimum required to relist: 15m.</div>
              ${rec.block_reason ? `<div class="muted" style="margin-top:4px;">${escapeHtml(rec.block_reason)}</div>` : ""}
            </div>
            ${canRecover ? `
              <div class="stack" style="margin-top:10px;">
                <label>Recovery Reason / Note
                  <input type="text" id="inspectorRecoveryReason" value="${escapeHtml(rec.can_relist ? "No-show recovery; reopening remaining window" : (rec.block_reason || "No safe buffer left"))}" />
                </label>
                <div class="card-actions">
                  ${rec.can_relist ? `<button type="button" class="btn emerald" onclick="recoverBatchFromInspector(${batch.id}, 'relist')">Relist as OPEN</button>` : ""}
                  <button type="button" class="btn danger" onclick="recoverBatchFromInspector(${batch.id}, 'expire')">Mark EXPIRED</button>
                </div>
              </div>
            ` : `<p class="muted" style="margin-top:8px;">Recovery controls activate when a claimed batch passes pickup deadline without handover (for Donor owner or Admin).${batch.last_recovery_reason ? ` Last note: ${escapeHtml(batch.last_recovery_reason)}` : ""}</p>`}
          </section>
        </div>

        <div class="stack-col">
          <!-- Atomic Claim Lock Card -->
          <section class="card">
            <div class="card-top">
              <div>
                <span class="eyebrow-label">Feature 6 · Atomic Concurrency Lock</span>
                <h3>Atomic Lock Status</h3>
              </div>
              <span class="status-badge neutral mono-id">Lock v${batch.lock_version || 1}</span>
            </div>
            <div class="lock-meter">
              <div><strong>Audit Status:</strong> <span class="transition-pill">${escapeHtml(batch.audit_status)}</span></div>
              <div><strong>Enforcement Guard:</strong> Single conditional UPDATE + SQLite unique active-claim index (only 1 winner).</div>
              ${batch.latest_claim ? `<div><strong>Latest Claim:</strong> ${escapeHtml(batch.latest_claim.agency_name)} (${escapeHtml(humanize(batch.latest_claim.status))}) at <span class="tabular-nums">${fmtDate(batch.latest_claim.created_at)}</span></div>` : `<div><strong>Claim State:</strong> Unclaimed — lock open to verified receivers.</div>`}
              ${batch.my_pickup_code ? `<div><strong>Your Private Handover Code:</strong> <span class="pickup-code">${escapeHtml(batch.my_pickup_code)}</span></div>` : ""}
            </div>
            ${batch.status === "available" && !claimLocked ? `
              <div class="card-actions" style="margin-top:10px;">
                <button type="button" class="btn secondary btn-sm" onclick="simulateCompetingRace(${batch.id})">Simulate 2-Agency Race</button>
              </div>
            ` : ""}
            ${batch.status === "collected" ? `
              <div class="card-actions" style="margin-top:10px;">
                <button type="button" class="btn primary btn-sm" onclick="openReceiptModal(${batch.id})">View / Print Handover Receipt</button>
              </div>
            ` : ""}
          </section>

          <!-- Pre-Pickup Acceptance Checklist & Role Actions -->
          <section class="card">
            <div class="card-top">
              <div>
                <span class="eyebrow-label">Feature 5 · Role Handover Controls</span>
                <h3>Pre-Pickup Acceptance &amp; Actions</h3>
              </div>
            </div>
            ${isAgency && batch.status === "available" && !claimLocked ? `
              <div class="checklist-fieldset">
                <legend>Pre-Pickup Acceptance Checklist (All 3 required)</legend>
                <label class="checkbox-line"><input type="checkbox" class="inspector-claim-check" /> Confirm pickup arrival before <span class="tabular-nums">${fmtDate(batch.pickup_deadline)}</span>.</label>
                <label class="checkbox-line"><input type="checkbox" class="inspector-claim-check" /> Clean insulated food-safe containers ready for transport.</label>
                <label class="checkbox-line"><input type="checkbox" class="inspector-claim-check" /> Acknowledge Plate Relay does not certify food safety.</label>
              </div>
              <button type="button" id="inspectorClaimBtn" class="btn primary btn-lg" style="margin-top:10px;" disabled onclick="submitInspectorClaim(${batch.id}, ${batch.lock_version || 1})">Confirm Atomic Claim (Lock v${batch.lock_version || 1})</button>
            ` : ""}

            ${isAgency && batch.latest_claim?.agency_id === currentUser?.id && batch.latest_claim?.status === "active" ? `
              <div class="card-actions">
                <button type="button" class="btn danger" onclick="openReleaseModal(${batch.id})">Release Active Claim</button>
              </div>
            ` : ""}

            ${isOwner && batch.status === "claimed" ? `
              <div class="stack">
                <label>Confirm Handover with Receiver's 4-Digit Code
                  <input type="text" id="inspectorPickupCode" maxlength="4" inputmode="numeric" class="mono-input tabular-nums" placeholder="0000" />
                </label>
                <div class="card-actions">
                  <button type="button" class="btn emerald" onclick="confirmInspectorPickup(${batch.id})">Confirm Handover Pickup</button>
                  <button type="button" class="btn danger" onclick="openMissedModal(${batch.id})">Mark No-Show / Missed</button>
                </div>
              </div>
            ` : ""}

            ${isOwner && batch.status === "available" ? `
              <div class="card-actions" style="margin-top:8px;">
                <button type="button" class="btn secondary btn-sm" onclick="cancelListing(${batch.id})">Cancel Unclaimed Listing</button>
              </div>
            ` : ""}

            ${(isOwner || isAdmin) && ["available", "claimed"].includes(batch.status) && !batch.flagged_unsafe ? `
              <div class="card-actions" style="margin-top:8px;">
                <button type="button" class="btn danger-outline btn-sm" onclick="openFlagUnsafeModal(${batch.id})">Flag &amp; Remove Unsafe / Spoiled</button>
              </div>
            ` : ""}

            ${!isAgency && !isOwner && !isAdmin ? `<p class="muted">Switch demo user to Donor or Verified Receiver to trigger role actions.</p>` : ""}
          </section>
        </div>

        <!-- Per-Batch Audit Timeline -->
        <section class="card inspector-full">
          <div class="card-top">
            <div>
              <span class="eyebrow-label">Feature 9 · Append-Only Audit Log</span>
              <h3>Batch Transition Timeline</h3>
            </div>
            <a href="/audit" data-route-link class="btn secondary btn-sm">Full Audit Console</a>
          </div>
          <div class="stack">
            ${evs.length ? evs.map(renderAuditEventRow).join("") : emptyState("No audit transitions recorded for this batch")}
          </div>
        </section>
      `;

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
      notice.innerHTML = `
        <span>Currently acting as <strong>${escapeHtml(currentUser?.name || "Visitor")} (${escapeHtml(humanize(currentUser?.role || ""))})</strong>. Switch to a Donor Canteen to publish surplus or confirm handovers.</span>
        <button type="button" class="btn primary btn-sm" onclick="switchDemoUserByRole('canteen')">Switch to Central Canteen</button>
      `;
    } else {
      notice.classList.add("hidden");
    }
    actions.innerHTML = `<button type="button" class="btn secondary btn-sm" onclick="switchDemoUserByRole('admin')">Switch to Admin</button>`;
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
    if (!listEl || !currentUser) return;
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
            <a href="/batches/${row.id}" data-route-link class="batch-title-link" style="font-size:0.92rem;">#PR-${String(row.id).padStart(3, "0")} · ${escapeHtml(row.food_name)}</a>
            <div class="muted tabular-nums">${escapeHtml(row.quantity)} · ${escapeHtml(humanize(row.status))} · until ${fmtDate(row.pickup_deadline)}</div>
            <div class="badge-row">${renderListingBadges(row)} ${row.claimed_by_name ? `<span class="badge neutral">Claimed by ${escapeHtml(row.claimed_by_name)}</span>` : ""}</div>
          </div>
          <div class="card-actions">
            ${row.pickup_code && row.claim_status === "active" ? `<span class="pickup-code">${escapeHtml(row.pickup_code)}</span>` : ""}
            ${currentUser.role === "canteen" && currentUser.id === row.canteen_id && row.status === "claimed" ? `
              <button type="button" class="btn emerald btn-sm" onclick="openPickupCodeModal(${row.id})">Confirm Pickup</button>
              <button type="button" class="btn danger btn-sm" onclick="openMissedModal(${row.id})">Missed</button>
            ` : ""}
            ${(currentUser.role === "admin" || currentUser.id === row.canteen_id) && ["available", "claimed"].includes(row.status) && !row.flagged_unsafe ? `
              <button type="button" class="btn danger-outline btn-sm" onclick="openFlagUnsafeModal(${row.id})">Flag Unsafe</button>
            ` : ""}
            ${row.status === "collected" ? `<button type="button" class="btn secondary btn-sm" onclick="openReceiptModal(${row.id})">Receipt</button>` : ""}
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
    if (!isAgency) {
      notice.classList.remove("hidden");
      notice.innerHTML = `
        <span>Currently acting as <strong>${escapeHtml(currentUser?.name || "Visitor")} (${escapeHtml(humanize(currentUser?.role || ""))})</strong>. Switch to a Verified Receiver NGO to broadcast demands or claim surplus.</span>
        <button type="button" class="btn primary btn-sm" onclick="switchDemoUserByRole('agency')">Switch to Helping Hands NGO</button>
      `;
    } else {
      notice.classList.add("hidden");
    }
    const formCard = document.getElementById("demandFormCard");
    if (formCard) formCard.querySelectorAll("input, select, button").forEach((el) => (el.disabled = !isAgency));
  }

  function renderDemandsSection() {
    const listEl = document.getElementById("demandList");
    if (!listEl) return;
    if (!openDemands.length) {
      listEl.innerHTML = emptyState("No open demand requests", "Agencies can post zone demand tags above.");
      return;
    }
    listEl.innerHTML = openDemands.map((d) => `
      <div class="row-card">
        <div>
          <strong>${escapeHtml(d.agency_name)} needs <span class="tabular-nums">${d.quantity}</span> ${escapeHtml(d.unit)}</strong>
          <span class="badge neutral">${d.diet === "any" ? "Any diet" : d.diet === "veg" ? "Veg" : "Non-veg"}</span>
          <div class="muted tabular-nums">${escapeHtml(zoneLabel(d.zone, d.region))} (mock) · Needed by ${fmtDate(d.needed_by)}</div>
        </div>
        ${currentUser?.role === "agency" && d.agency_id === currentUser.id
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
    if (!claimsEl || !eventsEl || !currentUser) return;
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
              <a href="/batches/${c.listing_id}" data-route-link class="batch-title-link" style="font-size:0.92rem;">${escapeHtml(listingLabel(c.listing_id))}</a>
              <div class="muted">Claim status: <strong>${escapeHtml(humanize(c.status))}</strong> · ${escapeHtml(userName(c.agency_id) || "Agency")}${c.reason ? ` · ${escapeHtml(c.reason)}` : ""}</div>
            </div>
            <div class="card-actions">
              ${c.pickup_code ? `<span class="pickup-code" title="Show this code at handover">${escapeHtml(c.pickup_code)}</span>` : ""}
              ${c.status === "collected" ? `<button type="button" class="btn secondary btn-sm" onclick="openReceiptModal(${c.listing_id})">Handover Receipt</button>` : ""}
              ${c.status === "active" && isAgency ? `<button type="button" class="btn secondary btn-sm" onclick="openReleaseModal(${c.listing_id})">Release</button>` : ""}
              ${c.status === "active" && isCanteen ? `
                <button type="button" class="btn emerald btn-sm" onclick="openPickupCodeModal(${c.listing_id})">Confirm Pickup</button>
                <button type="button" class="btn danger btn-sm" onclick="openMissedModal(${c.listing_id})">Mark Missed</button>
              ` : ""}
            </div>
          </div>
        `;
      }).join("") : emptyState("No claims yet", "Claim surplus food from Batches to receive a handover code.");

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
    if (!form || !badge || !currentUser) return;

    errBox.classList.add("hidden");
    rejBox.classList.add("hidden");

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
      badge.textContent = humanize(p.status);
      badge.className = `status-badge ${p.status === "verified" ? "emerald" : p.status === "rejected" ? "crimson" : "amber"}`;
      if (p.status === "rejected" && p.rejection_reason) {
        rejBox.textContent = `Rejected: ${p.rejection_reason}`;
        rejBox.classList.remove("hidden");
      }
    } catch (err) {
      if (err.status === 404) {
        form.reset();
        badge.textContent = "Not submitted";
        badge.className = "status-badge amber";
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
    el.innerHTML = users.map((u) => `
      <div class="row-card">
        <div>
          <strong>${escapeHtml(u.name)}</strong>
          <span class="badge neutral">${escapeHtml(humanize(u.role))}</span>
          <span class="badge ${u.approved ? "emerald" : "amber"}">${u.approved ? "Approved" : "Pending"}</span>
          ${u.blocked ? `<span class="badge crimson">Blocked</span>` : ""}
        </div>
        <div class="card-actions">
          ${!u.approved ? `<button type="button" class="btn primary btn-sm" onclick="approveUser(${u.id})">Approve</button>` : ""}
          ${!u.blocked ? `<button type="button" class="btn danger btn-sm" onclick="blockUser(${u.id})">Block</button>` : `<button type="button" class="btn secondary btn-sm" onclick="unblockUser(${u.id})">Unblock</button>`}
        </div>
      </div>
    `).join("");
  }

  async function loadAdminProfiles() {
    const el = document.getElementById("adminProfilesList");
    if (!el) return;
    if (!currentUser || currentUser.role !== "admin") {
      el.innerHTML = emptyState("Admin review only", "Switch demo user to Admin to verify/reject partner profiles.");
      return;
    }
    try {
      const profiles = await api("/api/admin/profiles");
      el.innerHTML = profiles.length ? profiles.map((p) => `
        <div class="row-card">
          <div>
            <strong>${escapeHtml(p.org_name)}</strong>
            <span class="badge neutral">${escapeHtml(humanize(p.role))}</span>
            <span class="badge ${p.status === "verified" ? "emerald" : p.status === "rejected" ? "crimson" : "amber"}">${escapeHtml(humanize(p.status))}</span>
            <div class="muted">${escapeHtml(p.registration_type)}: <span class="mono-id">${escapeHtml(p.registration_number)}</span> · ${escapeHtml(p.contact_person)}</div>
            <div class="muted">${escapeHtml(p.address)}${p.rejection_reason ? ` · Rejected: ${escapeHtml(p.rejection_reason)}` : ""}</div>
          </div>
          <div class="card-actions">
            ${p.status !== "verified" ? `<button type="button" class="btn emerald btn-sm" onclick="verifyProfile(${p.user_id})">Verify</button>` : ""}
            ${p.status !== "rejected" ? `<button type="button" class="btn danger btn-sm" onclick="openRejectProfileModal(${p.user_id})">Reject</button>` : ""}
          </div>
        </div>
      `).join("") : emptyState("No profiles waiting for review");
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
      if (countPill) { countPill.textContent = "Donor/Admin only"; countPill.className = "status-badge neutral"; }
      pendingEl.innerHTML = emptyState("For donors and admins", "Switch to Central Canteen or Admin to process missed-pickup recovery.");
      resolvedEl.innerHTML = "";
      return;
    }

    try {
      const data = await api("/api/recovery");
      const pending = data.pending || [];
      const resolved = data.resolved || [];
      if (countPill) {
        countPill.textContent = `${pending.length} pending`;
        countPill.className = `status-badge ${pending.length ? "crimson" : "emerald"}`;
      }
      pendingEl.innerHTML = pending.length ? pending.map((item) => {
        const defaultReason = item.can_relist
          ? `No-show by ${item.missed_claim.agency_name}; relisting open window`
          : (item.block_reason || "No safe buffer remaining before hard expiry");
        return `
          <div class="row-card" style="flex-direction:column;align-items:stretch;">
            <div class="card-top" style="margin-bottom:4px;">
              <div>
                <a href="/batches/${item.listing_id}" data-route-link class="batch-title-link" style="font-size:0.94rem;">#PR-${String(item.listing_id).padStart(3, "0")} · ${escapeHtml(item.food_name)}</a>
                <div class="muted">${escapeHtml(item.canteen_name)} · Missed by ${escapeHtml(item.missed_claim.agency_name)}</div>
              </div>
              <span class="status-badge ${item.can_relist ? "emerald" : "crimson"} tabular-nums">${item.remaining_buffer_minutes}m buffer</span>
            </div>
            <div class="muted tabular-nums">Window ended: ${fmtDate(item.pickup_deadline)} · Hard expiry: ${fmtDate(item.expires_at)} · Relisted ${item.relist_count}/${data.max_relist_count}</div>
            <div class="card-actions">
              <input type="text" id="recReason-${item.listing_id}" value="${escapeHtml(defaultReason)}" style="flex:1;min-width:200px;" />
              ${item.can_relist ? `<button type="button" class="btn emerald btn-sm" onclick="recoverBatch(${item.listing_id}, 'relist')">Relist OPEN</button>` : ""}
              <button type="button" class="btn danger btn-sm" onclick="recoverBatch(${item.listing_id}, 'expire')">Mark EXPIRED</button>
            </div>
          </div>
        `;
      }).join("") : emptyState("No pending missed pickups", "Claims past pickup_window_end without handover appear here.");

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
          <div class="badge-row" style="margin-top:0;margin-bottom:4px;">
            <span class="mono-id muted">#EV-${String(ev.id).padStart(3, "0")}</span>
            <span class="badge neutral">${escapeHtml(humanize(ev.type))}</span>
            <span class="transition-pill">${escapeHtml(transition)}</span>
            ${ev.is_sample ? `<span class="badge sample-tag">Sample / Mock Data</span>` : ""}
          </div>
          <div>
            ${ev.listing_id != null
              ? `<a href="/batches/${ev.listing_id}" data-route-link class="batch-title-link" style="font-size:0.92rem;">#PR-${String(ev.listing_id).padStart(3, "0")} · ${escapeHtml(ev.food_name || listingLabel(ev.listing_id))}</a>`
              : `<strong>Account Governance Event</strong>`}
          </div>
          <div class="muted">By <strong>${escapeHtml(ev.actor_name || "System")}</strong>${ev.actor_role ? ` (${escapeHtml(humanize(ev.actor_role))})` : ""}${ev.reason ? ` · ${escapeHtml(ev.reason)}` : ""}</div>
        </div>
        <div style="text-align:right;">
          <div class="muted tabular-nums">${fmtClockIST(ev.created_at)}</div>
          <span class="hash-chip" title="${escapeHtml(ev.entry_hash || "Legacy pre-chain entry")}">${ev.entry_hash ? `SHA256:${ev.entry_hash.slice(0, 8)}` : "Legacy"}</span>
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
    if (!eventsEl || !currentUser) return;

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
    if (!el || !currentUser) return;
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
            ${r.is_sample ? `<span class="badge sample-tag">Sample / Mock Data</span>` : ""}
            <div class="muted tabular-nums">${escapeHtml(r.donor.label)} &rarr; ${escapeHtml(r.receiver.label)} · ${escapeHtml(r.batch.quantity)} · Collected ${fmtDate(r.handover.collected_at || r.generated_at)}</div>
            <div class="muted">Donor self-checklist: ${r.safety_checklist.checklist_accepted ? "Confirmed (not food-safety certification)" : "No"}</div>
          </div>
          <div class="card-actions">
            <span class="pickup-code">${escapeHtml(r.handover.handover_code)}</span>
            <button type="button" class="btn primary btn-sm" onclick="openReceiptModal(${r.batch.listing_id})">View / Print</button>
            <button type="button" class="btn secondary btn-sm" onclick="downloadReceipt(${r.batch.listing_id}, 'json')">JSON</button>
            <button type="button" class="btn secondary btn-sm" onclick="downloadReceipt(${r.batch.listing_id}, 'text')">TXT</button>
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
      const headers = currentUser ? { "X-User-Id": String(currentUser.id) } : {};
      const res = await fetch(`/api/listings/${listingId}/receipt?format=${encodeURIComponent(format)}`, { headers });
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
        fetch(`/api/listings/${listingId}/receipt?format=text`, {
          headers: currentUser ? { "X-User-Id": String(currentUser.id) } : {},
        }).then((r) => r.text()),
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
      const bundle = await api(`/api/audit/export${qs ? `?${qs}` : ""}`);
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
      const res = await api(`/api/listings/${listingId}/simulate-race`, { method: "POST" });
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

  // ---- Photo Auto-Resize (< 200 KB) & Surplus Composer ------------------
  async function resizeImageUnder200KB(file) {
    const maxBytes = 200 * 1024;
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = objectUrl;
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }

    let width = img.naturalWidth;
    let height = img.naturalHeight;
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
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const q of [0.85, 0.72, 0.6, 0.45, 0.35]) {
        const dataUrl = canvas.toDataURL("image/jpeg", q);
        const approxBytes = Math.ceil((dataUrl.split(",")[1].length * 3) / 4);
        if (approxBytes <= maxBytes) return { dataUrl, approxBytes };
      }
      width = Math.round(width * 0.8);
      height = Math.round(height * 0.8);
    }
    throw new Error("Could not resize photo under 200 KB.");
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
          badgeEl.textContent = l.status === "collected" ? "PICKED_UP" : uw.badgeText;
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

    document.getElementById("postPhotoInput")?.addEventListener("change", async (e) => {
      selectedPhotoDataUrl = null;
      const preview = document.getElementById("postPhotoPreview");
      if (preview) preview.textContent = "";
      const file = e.target.files?.[0];
      if (!file) return;
      if (!["image/jpeg", "image/png"].includes(file.type)) {
        showToast("Only JPEG or PNG photos allowed.", true);
        e.target.value = "";
        return;
      }
      try {
        const { dataUrl, approxBytes } = await resizeImageUnder200KB(file);
        selectedPhotoDataUrl = dataUrl;
        if (preview) preview.textContent = `Prepared photo: ${Math.round(approxBytes / 1024)} KB JPEG`;
      } catch (err) {
        showToast(friendlyError(err), true);
        e.target.value = "";
      }
    });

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
              ...(fd.get("pickup_start") ? { pickup_start: toIsoWithOffset(fd.get("pickup_start")) } : {}),
              ...(fd.get("expires_at") ? { expires_at: toIsoWithOffset(fd.get("expires_at")) } : {}),
              ...(selectedPhotoDataUrl ? { photo: selectedPhotoDataUrl } : {}),
            }),
          });
          e.target.reset();
          selectedPhotoDataUrl = null;
          const preview = document.getElementById("postPhotoPreview");
          if (preview) preview.textContent = "";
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

    // Sticky Simulation Dock Controls
    document.getElementById("simPlus15mBtn")?.addEventListener("click", () => advanceClock({ minutes: 15 }));
    document.getElementById("simPlus1hBtn")?.addEventListener("click", () => advanceClock({ hours: 1 }));
    document.getElementById("simJumpExpiryBtn")?.addEventListener("click", jumpToExpiry);
    document.getElementById("simResetClockBtn")?.addEventListener("click", resetClock);
    document.getElementById("loadDemoScenariosBtn")?.addEventListener("click", loadDemoScenarios);
  }

  // ---- Boot Sequence ----------------------------------------------------
  (async function init() {
    wireEvents();
    if (window.PlateRelayMap) {
      window.PlateRelayMap.init({
        onSelectPin: renderSelectedPinInspector,
        onNavigate: navigateTo,
      });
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
