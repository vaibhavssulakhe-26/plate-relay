const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Display format for every date in the UI, e.g. "27 Dec, 2:28 PM" (viewer's local time).
function fmtDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const h = d.getHours();
  const mins = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}, ${h % 12 || 12}:${mins} ${h < 12 ? "AM" : "PM"}`;
}

let users = [];
let currentUser = null;
let listings = [];
let pendingClaimListingId = null;
let pendingReleaseListingId = null;
let countdownTimer = null;
let selectedPhotoDataUrl = null;

// Shared simulated clock state (reads real time when simulationMode is false)
const simClock = {
  simulationMode: false,
  serverTimeMs: Date.now(),
  fetchedAtRealMs: Date.now(),
  offsetSeconds: 0,
  simulatedTimeIso: null,
};

function getAppNowMs() {
  if (simClock.simulationMode) {
    return simClock.serverTimeMs;
  }
  return simClock.serverTimeMs + (Date.now() - simClock.fetchedAtRealMs);
}

function getAppNowDate() {
  return new Date(getAppNowMs());
}

function getAppNowIso() {
  return getAppNowDate().toISOString();
}

window.PlateRelayClock = {
  isSimulationMode: () => simClock.simulationMode,
  nowMs: getAppNowMs,
  nowDate: getAppNowDate,
  nowIso: getAppNowIso,
  getState: () => ({ ...simClock }),
};

const userSelect = document.getElementById("userSelect");
const userBadge = document.getElementById("userBadge");
const listingsGrid = document.getElementById("listingsGrid");
const claimsList = document.getElementById("claimsList");
const eventsList = document.getElementById("eventsList");
const adminUsersList = document.getElementById("adminUsersList");
const adminProfilesList = document.getElementById("adminProfilesList");
const profileForm = document.getElementById("profileForm");
const profileStatusBadge = document.getElementById("profileStatusBadge");
const profileRejectionNote = document.getElementById("profileRejectionNote");
const profileError = document.getElementById("profileError");
const regNumLabel = document.getElementById("regNumLabel");
const postPhotoInput = document.getElementById("postPhotoInput");
const postPhotoPreview = document.getElementById("postPhotoPreview");
const toastEl = document.getElementById("toast");
const myListingsList = document.getElementById("myListingsList");
const refreshMyListingsBtn = document.getElementById("refreshMyListingsBtn");
const refreshProfilesBtn = document.getElementById("refreshProfilesBtn");
const statsLine = document.getElementById("statsLine");

const simBar = document.getElementById("simBar");
const simModeBadge = document.getElementById("simModeBadge");
const simClockReadout = document.getElementById("simClockReadout");
const simOffsetReadout = document.getElementById("simOffsetReadout");
const simPlus15mBtn = document.getElementById("simPlus15mBtn");
const simPlus1hBtn = document.getElementById("simPlus1hBtn");
const simJumpExpiryBtn = document.getElementById("simJumpExpiryBtn");
const simResetClockBtn = document.getElementById("simResetClockBtn");
const demoPresetSelect = document.getElementById("demoPresetSelect");
const loadDemoScenariosBtn = document.getElementById("loadDemoScenariosBtn");

const auditIntegrityBanner = document.getElementById("auditIntegrityBanner");
const auditIntegrityText = document.getElementById("auditIntegrityText");
const auditBatchFilter = document.getElementById("auditBatchFilter");
const auditTypeFilter = document.getElementById("auditTypeFilter");
const auditStatusFilter = document.getElementById("auditStatusFilter");
const clearAuditFiltersBtn = document.getElementById("clearAuditFiltersBtn");
const exportEvidenceBtn = document.getElementById("exportEvidenceBtn");
const refreshAuditBtn = document.getElementById("refreshAuditBtn");
const receiptsList = document.getElementById("receiptsList");
const auditEventsList = document.getElementById("auditEventsList");
const receiptModal = document.getElementById("receiptModal");
const receiptModalMeta = document.getElementById("receiptModalMeta");
const receiptModalBadges = document.getElementById("receiptModalBadges");
const receiptNonCertNotice = document.getElementById("receiptNonCertNotice");
const receiptModalBody = document.getElementById("receiptModalBody");
const receiptTextPreview = document.getElementById("receiptTextPreview");
const toggleReceiptTextBtn = document.getElementById("toggleReceiptTextBtn");
const printReceiptBtn = document.getElementById("printReceiptBtn");
const downloadReceiptJsonBtn = document.getElementById("downloadReceiptJsonBtn");
const downloadReceiptTextBtn = document.getElementById("downloadReceiptTextBtn");
const closeReceiptModal = document.getElementById("closeReceiptModal");
const recoveryTabBtn = document.getElementById("recoveryTabBtn");
const refreshRecoveryBtn = document.getElementById("refreshRecoveryBtn");
const recoveryPendingList = document.getElementById("recoveryPendingList");
const recoveryResolvedList = document.getElementById("recoveryResolvedList");
const enforcementLine = document.getElementById("enforcementLine");

let activeReceiptListingId = null;
let activeReceiptData = null;
let pendingFlagUnsafeListingId = null;
let pendingClaimExpectedVersion = null;

function showToast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.className = `toast ${isError ? "error" : ""}`;
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => toastEl.classList.add("hidden"), 4000);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (currentUser) headers["X-User-Id"] = String(currentUser.id);
  if (options.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(path, { ...options, headers });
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

function formatOffsetLabel(offsetSeconds) {
  if (!offsetSeconds) return "";
  const sign = offsetSeconds >= 0 ? "+" : "-";
  const abs = Math.abs(offsetSeconds);
  const hrs = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  const parts = [];
  if (hrs) parts.push(`${hrs}h`);
  if (mins) parts.push(`${mins}m`);
  if (!hrs && !mins) parts.push(`${secs}s`);
  return `(${sign}${parts.join(" ")} vs real time)`;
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

function renderSimClockReadout() {
  if (!simClockReadout) return;
  const d = getAppNowDate();
  simClockReadout.textContent = fmtDate(d);
}

function renderSimClockBar() {
  if (!simBar) return;
  simBar.classList.toggle("active", simClock.simulationMode);
  if (simModeBadge) {
    simModeBadge.textContent = simClock.simulationMode
      ? "Simulation Mode: ON"
      : "Simulation Mode: OFF (Live)";
    simModeBadge.className = `badge ${simClock.simulationMode ? "sim-on" : "sim-off"}`;
  }
  renderSimClockReadout();
  if (simOffsetReadout) {
    simOffsetReadout.textContent = simClock.simulationMode
      ? formatOffsetLabel(simClock.offsetSeconds)
      : "";
  }
  if (simResetClockBtn) {
    simResetClockBtn.disabled = !simClock.simulationMode;
  }
}

function formatCountdown(deadlineIso) {
  const diff = new Date(deadlineIso).getTime() - getAppNowMs();
  if (diff <= 0) return { text: "EXPIRED", urgent: true };
  const mins = Math.floor(diff / 60000);
  const secs = Math.floor((diff % 60000) / 1000);
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  const text = hrs > 0 ? `${hrs}h ${remMins}m left` : `${remMins}m ${secs}s left`;
  return { text, urgent: mins < 20 };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderListingBadges(l) {
  const badges = [];
  if (l.is_sample) {
    badges.push(`<span class="badge sample-tag">SAMPLE / MOCK DATA</span>`);
  }
  if (l.flagged_unsafe) {
    badges.push(`<span class="badge unsafe-flagged" title="${escapeHtml(l.unsafe_reason || "")}">Removed: Unsafe / Spoiled</span>`);
  }
  if (l.relist_count > 0) {
    badges.push(`<span class="badge" title="${escapeHtml(l.last_recovery_reason || "")}">Relisted (${l.relist_count}x)</span>`);
  }
  if (l.safety_badge === "not_verified") {
    const detail = (l.safety_reasons || []).join(", ");
    badges.push(
      `<span class="badge unapproved" title="${escapeHtml(detail)}">Safety not verified</span>`
    );
  }
  return badges.join(" ");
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
  const remMins = Math.ceil(remWindowSec / 60);

  let level = "normal";
  let badgeText = "Window Open";
  let badgeClass = "";
  if (l.flagged_unsafe) {
    level = "removed";
    badgeText = "Flagged Unsafe / Removed";
    badgeClass = "unsafe-flagged";
  } else if (expired) {
    level = "expired";
    badgeText = "Expired — Claim Locked";
    badgeClass = "blocked";
  } else if (upcoming) {
    const minsToOpen = Math.max(1, Math.ceil((startMs - nowMs) / 60000));
    level = "upcoming";
    badgeText = `Opens in ${minsToOpen}m`;
    badgeClass = "urgency-upcoming";
  } else if (remWindowSec <= 15 * 60) {
    level = "critical";
    badgeText = `CRITICAL: ${remMins}m left`;
    badgeClass = "urgency-critical";
  } else if (remWindowSec <= 30 * 60) {
    level = "warning";
    badgeText = `URGENT: ${remMins}m left`;
    badgeClass = "urgency-warning";
  } else {
    const hrs = Math.floor(remMins / 60);
    const mins = remMins % 60;
    badgeText = hrs > 0 ? `Window Open (${hrs}h ${mins}m left)` : `Window Open (${remMins}m left)`;
  }

  return { level, badgeText, badgeClass, expired, upcoming, holdingMins };
}


function renderSafetyBadge(item) {
  if (item.safety_badge === "not_verified") {
    const reasons = (item.safety_reasons || []).join(", ").replace(/_/g, " ");
    return `<span class="badge unapproved" title="${escapeHtml(reasons)}">Not verified${reasons ? `: ${escapeHtml(reasons)}` : ""}</span>`;
  }
  if (item.donor_details_reviewed) {
    return `<span class="badge" title="Admin reviewed typed registration details (not a food inspection)">Donor details reviewed</span>`;
  }
  return "";
}

function updateUserBadge() {
  if (!currentUser) {
    userBadge.textContent = "";
    return;
  }
  const status = currentUser.blocked ? "BLOCKED" : currentUser.approved ? "Approved" : "Pending approval";
  userBadge.textContent = `${currentUser.role} · ${status}`;
  userBadge.className = `badge ${currentUser.blocked ? "blocked" : !currentUser.approved ? "unapproved" : ""}`;
}

async function loadClock() {
  try {
    const state = await api("/api/clock");
    applyClockState(state);
  } catch (_err) {
    renderSimClockBar();
  }
}

async function refreshAllViews() {
await Promise.all([loadZones(), loadListings(), loadStats(), loadEnforcementSummary(), loadMyListings(), loadHistory(), loadAuditAndReceipts(), loadRecovery(), loadDemands()]);
}
async function advanceClock(delta) {
  try {
    const res = await api("/api/clock/advance", {
      method: "POST",
      body: JSON.stringify(delta),
    });
    applyClockState(res);
    const label = delta.hours ? `+${delta.hours}h` : `+${delta.minutes}m`;
    const extra = res.expired_count ? ` (${res.expired_count} expired)` : "";
    showToast(`Simulation clock ${label}${extra}`);
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function jumpToExpiry() {
  try {
    const res = await api("/api/clock/jump-to-expiry", { method: "POST" });
    applyClockState(res);
    showToast(
      `Jumped to expiry of ${res.jumped_to_food_name || "next batch"} (${res.expired_count} expired)`
    );
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function resetClock() {
  try {
    const res = await api("/api/clock/reset", { method: "POST" });
    applyClockState(res);
    showToast("Simulation clock reset to live time.");
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadDemoScenarios() {
  const preset = demoPresetSelect ? demoPresetSelect.value : "all";
  try {
    const res = await api("/api/demo/scenarios", {
      method: "POST",
      body: JSON.stringify({ preset }),
    });
    if (res.clock) applyClockState(res.clock);
    const n = res.summary?.listings_created ?? res.created_listings?.length ?? 0;
    showToast(`Loaded ${n} synthetic sample/mock scenario listing(s) (${preset}).`);
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadUsers() {
  users = await api("/api/users");
  userSelect.innerHTML = users
    .map((u) => `<option value="${u.id}">#${u.id} ${escapeHtml(u.name)} (${u.role})</option>`)
    .join("");
  if (users.length && !currentUser) {
    currentUser = users.find((u) => u.role === "agency" && u.approved) || users[0];
  } else if (currentUser) {
    currentUser = users.find((u) => u.id === currentUser.id) || users[0];
  }
  userSelect.value = String(currentUser.id);
  updateUserBadge();
  applyRoleTabVisibility();
  renderAdminUsers();
}

async function loadListings() {
  const q = typeof getZoneQueryParams === "function" ? getZoneQueryParams() : "";
  listings = await api(`/api/listings${q}`);
  renderListings();
}

function renderListings() {
  if (!listings.length) {
    listingsGrid.innerHTML = `<div class="card"><p class="muted">No available surplus listings right now. Switch to a canteen to post one or click Load Demo Scenarios.</p></div>`;
    return;
  }
  listingsGrid.innerHTML = listings
    .map((l) => {
      const cd = formatCountdown(l.pickup_deadline);
      const uw = getWindowUrgencyInfo(l);
      const allergens = l.allergens?.length ? l.allergens.map(escapeHtml).join(", ") : "None listed";
      const isAgency = currentUser?.role === "agency";
      const isOwner = currentUser?.role === "canteen" && currentUser?.id === l.canteen_id;
      const canFlag = isOwner || currentUser?.role === "admin";
      const extraBadges = renderListingBadges(l);
      const heldHrs = Math.floor(uw.holdingMins / 60);
      const heldRem = uw.holdingMins % 60;
      const heldText = heldHrs > 0 ? `${heldHrs}h ${heldRem}m` : `${uw.holdingMins}m`;
      const cardUrgencyClass = uw.level === "critical" ? "urgency-critical" : uw.level === "warning" ? "urgency-warning" : "";
      const claimLocked = Boolean(l.claiming_locked || uw.expired);

      return `
        <article class="card ${cardUrgencyClass}">
          <div class="card-top">
            <div>
              <div class="card-title">${escapeHtml(l.food_name)}</div>
              <div class="muted">${escapeHtml(l.canteen_name)}</div>
            </div>
            <span class="badge ${l.diet === "veg" ? "veg" : "non-veg"}">${escapeHtml(l.diet)}</span>
          </div>

          <div class="card-actions">
            <span class="badge ${uw.badgeClass}" data-urgency-listing="${l.id}">${escapeHtml(uw.badgeText)}</span>
            ${extraBadges}
          </div>

          ${l.window_caution ? `<div class="window-caution-box">${escapeHtml(l.window_caution)}</div>` : ""}

          ${l.photo_url ? `<img src="${escapeHtml(l.photo_url)}" alt="${escapeHtml(l.food_name)}" style="width:100%;max-height:180px;object-fit:cover;border-radius:8px;margin:8px 0;" />` : ""}

          <div class="meta">
            <span><strong>Quantity:</strong> ${escapeHtml(l.quantity)}</span>
            <span><strong>Category:</strong> ${escapeHtml(l.category || "cooked")} · <strong>Held since prep:</strong> ${heldText}</span>
            <span><strong>Location:</strong> ${escapeHtml(l.location)}</span>
            <span><strong>Allergens:</strong> ${allergens}</span>
            ${l.pickup_start ? `<span><strong>Pickup starts:</strong> ${fmtDate(l.pickup_start)}</span>` : ""}
            <span><strong>Deadline:</strong> ${fmtDate(l.pickup_deadline)}</span>
            ${l.expires_at && new Date(l.expires_at).getTime() !== new Date(l.pickup_deadline).getTime() ? `<span><strong>Hard expiry:</strong> ${fmtDate(l.expires_at)}</span>` : ""}
          </div>

          <div class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(l.pickup_deadline)}">
            ${cd.text}
          </div>

          <div class="card-actions">
            ${isAgency ? `<button class="btn primary" data-claim-btn="${l.id}" ${claimLocked ? "disabled" : ""} onclick="openClaimModal(${l.id}, this.closest('.card').querySelector('.card-title').textContent, ${l.lock_version || 1})">${claimLocked ? "Claim Locked (Expired)" : "Claim Food"}</button>` : ""}
            ${(!claimLocked && (simClock.simulationMode || currentUser?.role === "admin")) ? `<button class="btn secondary btn-sm" onclick="simulateCompetingRace(${l.id})">Simulate 2-Agency Race</button>` : ""}
            ${isOwner ? `<button class="btn secondary" onclick="cancelListing(${l.id})">Cancel Listing</button>` : ""}
            ${canFlag ? `<button class="btn danger" onclick="openFlagUnsafeModal(${l.id}, this.closest('.card').querySelector('.card-title').textContent)">Flag Unsafe / Spoiled</button>` : ""}
          </div>
        </article>
      `;
    })
    .join("");
}

function startCountdownTick() {
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    renderSimClockReadout();
    document.querySelectorAll(".countdown[data-deadline]").forEach((el) => {
      const cd = formatCountdown(el.dataset.deadline);
      el.textContent = cd.text;
      el.classList.toggle("urgent", cd.urgent);
    });
    listings.forEach((l) => {
      const uw = getWindowUrgencyInfo(l);
      const badgeEl = document.querySelector(`[data-urgency-listing="${l.id}"]`);
      if (badgeEl) {
        badgeEl.textContent = uw.badgeText;
        badgeEl.className = `badge ${uw.badgeClass}`;
      }
      const btnEl = document.querySelector(`[data-claim-btn="${l.id}"]`);
      if (btnEl && uw.expired) {
        btnEl.disabled = true;
        btnEl.textContent = "Claim Locked (Expired)";
      }
    });
  }, 1000);
}

// Claim modal + conflict recovery modal
function showClaimConflictModal(message, conflict, alternatives) {
  const modal = document.getElementById("claimConflictModal");
  const badgeEl = document.getElementById("claimConflictReasonBadge");
  const summaryEl = document.getElementById("claimConflictSummary");
  const altsEl = document.getElementById("claimConflictAlternatives");
  if (!modal || !summaryEl || !altsEl) return;

  if (badgeEl) {
    badgeEl.textContent = conflict?.reason ? conflict.reason.replace(/_/g, " ") : "409 Conflict";
  }
  const claimedByText = conflict?.claimed_by_agency
    ? ` · Active holder: <strong>${escapeHtml(conflict.claimed_by_agency)}</strong>`
    : "";
  const versionText = conflict?.lock_version != null
    ? ` · Lock version: v${escapeHtml(conflict.lock_version)}`
    : "";
  summaryEl.innerHTML = `
    <div><strong>${escapeHtml(message)}</strong></div>
    <div class="muted" style="margin-top:4px;color:#7f1d1d;">
      Batch #${escapeHtml(conflict?.listing_id ?? "")} · Current status: ${escapeHtml(conflict?.audit_status || conflict?.current_status || "unknown")}${versionText}${claimedByText}
    </div>
  `;

  const alts = Array.isArray(alternatives) ? alternatives : [];
  const isAgency = currentUser?.role === "agency";
  altsEl.innerHTML = alts.length
    ? alts
        .map((alt) => `
          <div class="alternative-card">
            <div>
              <strong>#${alt.id} ${escapeHtml(alt.food_name)}</strong>
              ${alt.same_zone ? `<span class="badge">Same Zone</span>` : alt.same_region ? `<span class="badge">Same Region</span>` : ""}
              <div class="muted">${escapeHtml(alt.canteen_name)} · ${escapeHtml(alt.quantity)} · ${escapeHtml(alt.location)} · deadline ${fmtDate(alt.pickup_deadline)}</div>
            </div>
            <div class="card-actions">
              ${isAgency ? `<button type="button" class="btn primary btn-sm" onclick="claimAlternativeFromConflict(${alt.id}, this.closest('.alternative-card').querySelector('strong').textContent, ${alt.lock_version || 1})">Claim Alternative</button>` : ""}
            </div>
          </div>
        `)
        .join("")
    : `<p class="muted">No alternative surplus batches are currently available.</p>`;

  modal.classList.remove("hidden");
}

const closeConflictBtn = document.getElementById("closeClaimConflictModal");
if (closeConflictBtn) {
  closeConflictBtn.onclick = () => {
    document.getElementById("claimConflictModal").classList.add("hidden");
  };
}

window.claimAlternativeFromConflict = (id, label, lockVersion) => {
  const modal = document.getElementById("claimConflictModal");
  if (modal) modal.classList.add("hidden");
  window.openClaimModal(id, label, lockVersion);
};

window.simulateCompetingRace = async (listingId) => {
  try {
    const res = await api(`/api/listings/${listingId}/simulate-race`, { method: "POST" });
    showToast(
      `Atomic Race: ${res.winner.agency_name} WON (v${res.winner.lock_version}); ${res.loser.agency_name} blocked (409).`
    );
    showClaimConflictModal(
      `${res.loser.agency_name} lost concurrent race to ${res.winner.agency_name}: ${res.loser.error}`,
      res.loser.conflict,
      res.loser.alternatives
    );
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.openClaimModal = (id, name, lockVersion = null) => {
  pendingClaimListingId = id;
  pendingClaimExpectedVersion = lockVersion;
  document.getElementById("claimModalTitle").textContent = `Claiming: ${name}`;
  document.querySelectorAll(".claim-check").forEach((cb) => (cb.checked = false));
  document.getElementById("confirmClaimBtn").disabled = true;
  document.getElementById("claimModal").classList.remove("hidden");
};

document.querySelectorAll(".claim-check").forEach((cb) => {
  cb.addEventListener("change", () => {
    const allChecked = [...document.querySelectorAll(".claim-check")].every((c) => c.checked);
    document.getElementById("confirmClaimBtn").disabled = !allChecked;
  });
});

document.getElementById("cancelClaimModal").onclick = () => {
  document.getElementById("claimModal").classList.add("hidden");
};

document.getElementById("confirmClaimBtn").onclick = async () => {
  try {
    const payload = {
      checklist_accepted: true,
      ...(pendingClaimExpectedVersion != null ? { expected_version: pendingClaimExpectedVersion } : {}),
    };
    const res = await api(`/api/listings/${pendingClaimListingId}/claim`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    document.getElementById("claimModal").classList.add("hidden");
    showToast(`Claimed! Pickup code: ${res.pickup_code}`);
    await refreshAllViews();
  } catch (err) {
    document.getElementById("claimModal").classList.add("hidden");
    if (err.status === 409 && err.data?.conflict) {
      showClaimConflictModal(err.message, err.data.conflict, err.data.alternatives);
      await refreshAllViews();
    } else {
      showToast(err.message, true);
    }
  }
};

window.cancelListing = async (id) => {
  try {
    await api(`/api/listings/${id}/cancel`, { method: "POST" });
    showToast("Listing cancelled.");
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
};

// Photo resizing (< 200 KB)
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
  const maxDim = 1024;
  if (width > maxDim || height > maxDim) {
    const scale = maxDim / Math.max(width, height);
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
  throw new Error("Could not resize photo below 200 KB. Try a smaller image.");
}

if (postPhotoInput) {
  postPhotoInput.addEventListener("change", async (e) => {
    selectedPhotoDataUrl = null;
    postPhotoPreview.textContent = "";
    const file = e.target.files?.[0];
    if (!file) return;
    if (!["image/jpeg", "image/png"].includes(file.type)) {
      showToast("Only JPEG or PNG photos are allowed.", true);
      e.target.value = "";
      return;
    }
    try {
      const { dataUrl, approxBytes } = await resizeImageUnder200KB(file);
      selectedPhotoDataUrl = dataUrl;
      postPhotoPreview.textContent = `Ready to upload: ${Math.round(approxBytes / 1024)} KB (JPEG)`;
    } catch (err) {
      showToast(err.message, true);
      e.target.value = "";
    }
  });
}

// Post listing
function safetyBoxes() {
  return Array.from(document.querySelectorAll('input[name="safety_check"]'));
}

function updatePublishState() {
  const form = document.getElementById("postForm");
  if (!form) return;
  const required = ["food_name", "quantity", "prepared_at", "pickup_deadline", "location"];
  const fieldsOk = required.every((name) => {
    const field = form.elements[name];
    return field && String(field.value || "").trim() !== "";
  });
  const boxes = safetyBoxes();
  const allChecked = boxes.length > 0 && boxes.every((box) => box.checked);
  const button = document.getElementById("publishListingBtn");
  if (button) button.disabled = !(fieldsOk && allChecked);
}

document.getElementById("postForm").addEventListener("input", updatePublishState);
document.getElementById("postForm").addEventListener("change", updatePublishState);
document.getElementById("postForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errBox = document.getElementById("postError");
  errBox.classList.add("hidden");
  const boxes = safetyBoxes();
  if (!boxes.length || !boxes.every((box) => box.checked)) {
    errBox.textContent = "Tick every safety checklist item before publishing.";
    errBox.classList.remove("hidden");
    return;
  }
  const fd = new FormData(e.target);
  const allergens = String(fd.get("allergens") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  try {
    await api("/api/listings", {
      method: "POST",
      body: JSON.stringify({
        food_name: fd.get("food_name"),
        quantity: fd.get("quantity"),
        diet: fd.get("diet"),
        allergens,
        prepared_at: toIsoWithOffset(fd.get("prepared_at")),
        pickup_deadline: toIsoWithOffset(fd.get("pickup_deadline")),
        location: fd.get("location"),
        checklist_accepted: true,
        category: fd.get("category") || "cooked",
        ...(fd.get("pickup_start") ? { pickup_start: toIsoWithOffset(fd.get("pickup_start")) } : {}),
        ...(fd.get("expires_at") ? { expires_at: toIsoWithOffset(fd.get("expires_at")) } : {}),
        ...(selectedPhotoDataUrl ? { photo: selectedPhotoDataUrl } : {}),
      }),
    });
    e.target.reset();
    selectedPhotoDataUrl = null;
    if (postPhotoPreview) postPhotoPreview.textContent = "";
    updatePublishState();
    showToast("Listing published!");
    await refreshAllViews();
    document.querySelector('[data-tab="listingsTab"]').click();
  } catch (err) {
    const fieldMsg = err.fields
      ? " " + Object.entries(err.fields).map(([k, v]) => `${k}: ${v}`).join("; ")
      : "";
    errBox.textContent = err.message + fieldMsg;
    errBox.classList.remove("hidden");
  }
});

// History & Claims
async function loadHistory() {
  if (!currentUser) return;
  try {
    const data = await api("/api/history");
    const claims = data.claims || [];
    const events = data.events || [];

    claimsList.innerHTML = claims.length
      ? claims
          .map((c) => {
            const isCanteen = currentUser.role === "canteen";
            const isAgency = currentUser.role === "agency";
            return `
              <div class="row-card">
                <div>
                  <strong>Claim #${c.id} · Listing #${c.listing_id}</strong>
                  <div class="muted">Status: <strong>${escapeHtml(c.status)}</strong> · Agency #${c.agency_id}${c.reason ? ` · Reason: ${escapeHtml(c.reason)}` : ""}</div>
                </div>
                <div class="card-actions">
                  ${c.pickup_code ? `<span class="pickup-code" title="4-digit pickup code">${escapeHtml(c.pickup_code)}</span>` : ""}
                  ${c.status === "collected" ? `<button class="btn secondary btn-sm" onclick="openReceiptModal(${c.listing_id})">View Receipt</button>` : ""}
                  ${c.status === "active" && isAgency ? `<button class="btn secondary" onclick="openReleaseModal(${c.listing_id})">Release</button>` : ""}
                  ${c.status === "active" && isCanteen ? `
                    <button class="btn primary" onclick="confirmPickup(${c.listing_id})">Confirm Pickup</button>
                    <button class="btn danger" onclick="markMissed(${c.listing_id})">Mark Missed</button>
                    <button class="btn danger" onclick="openFlagUnsafeModal(${c.listing_id}, 'Listing #' + ${c.listing_id})">Flag Unsafe</button>
                  ` : ""}
                </div>
              </div>
            `;
          })
          .join("")
      : `<p class="muted">No claims found for this role.</p>`;

    eventsList.innerHTML = events.length
      ? events
          .map(
            (ev) => `
          <div class="row-card">
            <div>
              <span class="badge">${escapeHtml(ev.type)}</span>
              <strong>Listing #${ev.listing_id ?? "—"}</strong>
              ${ev.detail ? `<span class="muted">· ${escapeHtml(ev.detail)}</span>` : ""}
            </div>
            <div class="muted">Actor #${ev.actor_id ?? "system"} · ${fmtDate(ev.created_at)}</div>
          </div>`
          )
          .join("")
      : `<p class="muted">No events recorded yet.</p>`;
  } catch (err) {
    claimsList.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
    eventsList.innerHTML = "";
  }
}

window.confirmPickup = async (listingId) => {
  const code = prompt("Enter the 4-digit pickup code from the agency:");
  if (!code) return;
  try {
    await api(`/api/listings/${listingId}/pickup`, {
      method: "POST",
      body: JSON.stringify({ code: code.trim() }),
    });
    showToast("Pickup confirmed!");
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.markMissed = async (listingId) => {
  if (!confirm("Mark this pickup as missed? The listing will reopen (or expire if past deadline) and this agency cannot reclaim it.")) return;
  try {
    const res = await api(`/api/listings/${listingId}/missed`, { method: "POST" });
    showToast(`Marked missed. Listing is now: ${res.status}`);
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.openReleaseModal = (listingId) => {
  pendingReleaseListingId = listingId;
  document.getElementById("releaseReasonInput").value = "";
  document.getElementById("releaseModal").classList.remove("hidden");
};
document.getElementById("cancelReleaseModal").onclick = () => {
  document.getElementById("releaseModal").classList.add("hidden");
};
document.getElementById("confirmReleaseBtn").onclick = async () => {
  const reason = document.getElementById("releaseReasonInput").value.trim();
  if (!reason) return showToast("Please provide a reason.", true);
  try {
    const res = await api(`/api/listings/${pendingReleaseListingId}/release`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
    document.getElementById("releaseModal").classList.add("hidden");
    showToast(`Claim released. Listing is now: ${res.status}`);
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
};

// Admin panel
function renderAdminUsers() {
  adminUsersList.innerHTML = users
    .map(
      (u) => `
      <div class="row-card">
        <div>
          <strong>#${u.id} ${escapeHtml(u.name)}</strong>
          <span class="badge">${escapeHtml(u.role)}</span>
          ${u.approved ? `<span class="badge">approved</span>` : `<span class="badge unapproved">pending</span>`}
          ${u.blocked ? `<span class="badge blocked">blocked</span>` : ""}
        </div>
        <div class="card-actions">
          ${!u.approved ? `<button class="btn primary" onclick="approveUser(${u.id})">Approve</button>` : ""}
          ${!u.blocked ? `<button class="btn danger" onclick="blockUser(${u.id})">Block</button>` : `<button class="btn secondary" onclick="unblockUser(${u.id})">Unblock</button>`}
        </div>
      </div>`
    )
    .join("");
}

window.approveUser = async (id) => {
  try {
    await api(`/api/users/${id}/approve`, { method: "POST" });
    showToast(`User #${id} approved.`);
    await loadUsers();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.blockUser = async (id) => {
  try {
    await api(`/api/users/${id}/block`, { method: "POST" });
    showToast(`User #${id} blocked.`);
    await loadUsers();
    await loadListings();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.unblockUser = async (id) => {
  try {
    await api(`/api/users/${id}/unblock`, { method: "POST" });
    showToast(`User #${id} unblocked.`);
    await loadUsers();
    await loadListings();
  } catch (err) {
    showToast(err.message, true);
  }
};

async function loadStats() {
  try {
    const data = await api("/api/stats");
    const counts = data.listings || {};
    statsLine.textContent = `Available ${counts.available || 0} · Claimed ${counts.claimed || 0} · Collected ${counts.collected || 0} · Expired ${counts.expired || 0} · Cancelled ${counts.cancelled || 0} · Missed claims ${data.missed_claims || 0}`;
  } catch (err) {
    statsLine.textContent = "";
  }
}

async function loadEnforcementSummary() {
  if (!enforcementLine || !currentUser) return;
  try {
    const data = await api("/api/enforcement");
    const counts = data.counts || {};
    enforcementLine.textContent = `Window Enforcement (${data.simulation_mode ? "Simulated Clock" : "Live Clock"}): ${counts.urgent || 0} closing within ${data.thresholds?.closing_soon_minutes || 30}m · ${counts.upcoming || 0} upcoming · ${counts.flagged_unsafe || 0} flagged unsafe/removed · ${counts.expired || 0} expired`;
    enforcementLine.classList.remove("hidden");
  } catch (_err) {
    enforcementLine.classList.add("hidden");
  }
}

window.openFlagUnsafeModal = (listingId, name) => {
  pendingFlagUnsafeListingId = listingId;
  const titleEl = document.getElementById("flagUnsafeModalTitle");
  const inputEl = document.getElementById("flagUnsafeReasonInput");
  if (titleEl) titleEl.textContent = `Flagging & removing: ${name}`;
  if (inputEl) inputEl.value = "";
  const modal = document.getElementById("flagUnsafeModal");
  if (modal) modal.classList.remove("hidden");
};

document.querySelectorAll(".flag-preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const inputEl = document.getElementById("flagUnsafeReasonInput");
    if (inputEl) inputEl.value = btn.dataset.reason || "";
  });
});

const cancelFlagUnsafeBtn = document.getElementById("cancelFlagUnsafeModal");
if (cancelFlagUnsafeBtn) {
  cancelFlagUnsafeBtn.onclick = () => {
    document.getElementById("flagUnsafeModal").classList.add("hidden");
  };
}

const confirmFlagUnsafeBtn = document.getElementById("confirmFlagUnsafeBtn");
if (confirmFlagUnsafeBtn) {
  confirmFlagUnsafeBtn.onclick = async () => {
    const reason = (document.getElementById("flagUnsafeReasonInput")?.value || "").trim();
    if (!reason) return showToast("Please provide a reason before flagging.", true);
    try {
      await api(`/api/listings/${pendingFlagUnsafeListingId}/flag-unsafe`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      document.getElementById("flagUnsafeModal").classList.add("hidden");
      showToast(`Batch #${pendingFlagUnsafeListingId} flagged unsafe and removed.`);
      await refreshAllViews();
    } catch (err) {
      showToast(err.message, true);
    }
  };
}

function renderMyListings(rows) {
  if (!rows.length) {
    myListingsList.innerHTML = `<div class="card"><p class="muted">Nothing here yet.</p></div>`;
    return;
  }
  const agency = currentUser && currentUser.role === "agency";
  myListingsList.innerHTML = rows.map((row) => {
    const extraBadges = renderListingBadges(row);
    if (agency) {
      return `<div class="row-card">
        <div>
          <strong>Claim #${row.claim_id} · ${escapeHtml(row.food_name)}</strong>
          <div class="muted">${escapeHtml(row.canteen_name)} · listing ${escapeHtml(row.status)} · claim ${escapeHtml(row.claim_status)}</div>
        </div>
        <div class="card-actions">
          ${extraBadges}
          ${row.claim_status === "collected" ? `<button class="btn secondary btn-sm" onclick="openReceiptModal(${row.id})">View Receipt</button>` : ""}
          ${row.pickup_code && row.claim_status === "active" ? `<span class="pickup-code">${escapeHtml(row.pickup_code)}</span>` : ""}
        </div>
      </div>`;
    }
    const allergens = row.allergens && row.allergens.length ? escapeHtml(row.allergens.join(", ")) : "none";
    return `<div class="row-card">
      <div>
        <strong>${escapeHtml(row.food_name)}</strong>
        <div class="muted">${escapeHtml(row.canteen_name)} · ${escapeHtml(row.quantity)} · ${escapeHtml(row.diet)} · allergens: ${allergens}</div>
        <div class="muted">${escapeHtml(row.location)} · deadline ${fmtDate(row.pickup_deadline)}</div>
      </div>
      <div class="card-actions">
        ${extraBadges}
        <span class="badge">${escapeHtml(row.status)}</span>
        ${row.checklist_accepted ? `<span class="badge">Safety checklist accepted</span>` : `<span class="badge unapproved">Safety checklist not accepted</span>`}
        ${renderSafetyBadge(row)}
        ${row.claimed_by_name ? `<span class="badge">Claimed by ${escapeHtml(row.claimed_by_name)}</span>` : ""}
        ${row.unsafe_reason ? `<span class="muted">Flagged reason: ${escapeHtml(row.unsafe_reason)}</span>` : ""}
        ${(currentUser && (currentUser.role === "admin" || currentUser.id === row.canteen_id) && ["available", "claimed"].includes(row.status) && !row.flagged_unsafe) ? `<button type="button" class="btn danger btn-sm" onclick="openFlagUnsafeModal(${row.id}, this.closest('.row-card').querySelector('strong').textContent)">Flag Unsafe</button>` : ""}
        ${row.status === "collected" ? `<button class="btn secondary btn-sm" onclick="openReceiptModal(${row.id})">View Receipt</button>` : ""}
      </div>
    </div>`;
  }).join("");
}

async function loadMyListings() {
  try {
    const rows = await api("/api/my/listings");
    renderMyListings(rows);
  } catch (err) {
    myListingsList.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

// Profile tab (canteen & agency)
async function loadProfile() {
  if (!currentUser || !profileForm) return;
  profileError.classList.add("hidden");
  profileRejectionNote.classList.add("hidden");

  if (currentUser.role === "admin") {
    profileStatusBadge.textContent = "Admin (no profile)";
    profileStatusBadge.className = "badge";
    profileForm.querySelectorAll("input, button").forEach((el) => (el.disabled = true));
    return;
  }

  profileForm.querySelectorAll("input, button").forEach((el) => (el.disabled = false));
  const regType = currentUser.role === "canteen" ? "FSSAI" : "NGO registration";
  if (regNumLabel) {
    const input = regNumLabel.querySelector("input");
    regNumLabel.childNodes[0].nodeValue = `${regType} number * `;
    if (input) input.placeholder = currentUser.role === "canteen" ? "e.g. FSSAI-123" : "e.g. NGO-123";
  }

  try {
    const p = await api("/api/profile");
    profileForm.elements.org_name.value = p.org_name || "";
    profileForm.elements.registration_number.value = p.registration_number || "";
    profileForm.elements.contact_person.value = p.contact_person || "";
    profileForm.elements.address.value = p.address || "";
    profileStatusBadge.textContent = p.status;
    profileStatusBadge.className = `badge ${p.status === "verified" ? "" : p.status === "rejected" ? "blocked" : "unapproved"}`;
    if (p.status === "rejected" && p.rejection_reason) {
      profileRejectionNote.textContent = `Rejected: ${p.rejection_reason}`;
      profileRejectionNote.classList.remove("hidden");
    }
  } catch (err) {
    if (err.status === 404) {
      profileForm.reset();
      profileStatusBadge.textContent = "Not submitted";
      profileStatusBadge.className = "badge unapproved";
    } else {
      profileError.textContent = err.message;
      profileError.classList.remove("hidden");
    }
  }
}

if (profileForm) {
  profileForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    profileError.classList.add("hidden");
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
      showToast("Profile saved.");
      await loadUsers();
      await loadProfile();
      await loadListings();
    } catch (err) {
      const fieldMsg = err.fields
        ? " " + Object.entries(err.fields).map(([k, v]) => `${k}: ${v}`).join("; ")
        : "";
      profileError.textContent = err.message + fieldMsg;
      profileError.classList.remove("hidden");
    }
  });
}

// Admin verification queue
async function loadAdminProfiles() {
  if (!adminProfilesList) return;
  if (!currentUser || currentUser.role !== "admin") {
    adminProfilesList.innerHTML = `<p class="muted">Switch to Admin to view the verification queue.</p>`;
    return;
  }
  try {
    const profiles = await api("/api/admin/profiles");
    if (!profiles.length) {
      adminProfilesList.innerHTML = `<p class="muted">No profiles submitted yet.</p>`;
      return;
    }
    adminProfilesList.innerHTML = profiles
      .map(
        (p) => `
        <div class="row-card">
          <div>
            <strong>${escapeHtml(p.org_name)}</strong>
            <span class="badge">${escapeHtml(p.role)}</span>
            <span class="badge ${p.status === "verified" ? "" : p.status === "rejected" ? "blocked" : "unapproved"}">${escapeHtml(p.status)}</span>
            <div class="muted">${escapeHtml(p.registration_type)}: ${escapeHtml(p.registration_number)} · Contact: ${escapeHtml(p.contact_person)}</div>
            <div class="muted">${escapeHtml(p.address)}${p.rejection_reason ? ` · Rejected: ${escapeHtml(p.rejection_reason)}` : ""}</div>
          </div>
          <div class="card-actions">
            ${p.status !== "verified" ? `<button class="btn primary" onclick="verifyProfile(${p.user_id})">Verify</button>` : ""}
            ${p.status !== "rejected" ? `<button class="btn danger" onclick="rejectProfile(${p.user_id})">Reject</button>` : ""}
          </div>
        </div>`
      )
      .join("");
  } catch (err) {
    adminProfilesList.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

window.verifyProfile = async (userId) => {
  try {
    await api(`/api/admin/profiles/${userId}/verify`, { method: "POST" });
    showToast(`Profile for user #${userId} verified.`);
    await loadUsers();
    await loadAdminProfiles();
    await loadListings();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.rejectProfile = async (userId) => {
  const reason = prompt("Reason for rejecting this profile (required):");
  if (!reason || !reason.trim()) return;
  try {
    await api(`/api/admin/profiles/${userId}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason: reason.trim() }),
    });
    showToast(`Profile for user #${userId} rejected.`);
    await loadUsers();
    await loadAdminProfiles();
    await loadListings();
  } catch (err) {
    showToast(err.message, true);
  }
};

// Append-only Audit Trail & Handover Receipts
function buildAuditQueryParams() {
  const params = new URLSearchParams();
  if (auditBatchFilter && auditBatchFilter.value) params.set("listing_id", auditBatchFilter.value);
  if (auditTypeFilter && auditTypeFilter.value) params.set("type", auditTypeFilter.value);
  if (auditStatusFilter && auditStatusFilter.value) params.set("status", auditStatusFilter.value);
  return params;
}

function populateSelectOptions(selectEl, defaultLabel, items, formatLabel) {
  if (!selectEl) return;
  const current = selectEl.value;
  selectEl.innerHTML = [`<option value="">${escapeHtml(defaultLabel)}</option>`]
    .concat(items.map((item) => {
      const val = typeof item === "object" ? String(item.value) : String(item);
      const label = formatLabel ? formatLabel(item) : val;
      return `<option value="${escapeHtml(val)}">${escapeHtml(label)}</option>`;
    }))
    .join("");
  if (current && [...selectEl.options].some((o) => o.value === current)) {
    selectEl.value = current;
  }
}

function renderAuditIntegrity(integrity) {
  if (!auditIntegrityBanner || !auditIntegrityText || !integrity) return;
  const ok = Boolean(integrity.integrity_ok);
  auditIntegrityBanner.classList.toggle("warn", !ok);
  const hashSummary = `${integrity.hashed_events || 0}/${integrity.total_events || 0} hash-chained`;
  auditIntegrityText.textContent = ok
    ? `Integrity Verified (${hashSummary}, monotonic sequence, chain breaks: 0). Entries cannot be edited or deleted.`
    : `Integrity Warning (chain breaks: ${integrity.chain_breaks || 0}, tampered: ${(integrity.tampered_event_ids || []).length}).`;
}

async function loadAuditTrail() {
  if (!currentUser || !auditEventsList) return;
  try {
    const params = buildAuditQueryParams();
    const qs = params.toString();
    const [filtered, unfiltered] = await Promise.all([
      api(`/api/audit${qs ? `?${qs}` : ""}`),
      qs ? api("/api/audit") : Promise.resolve(null),
    ]);
    const metaSource = unfiltered || filtered;
    const batchesMap = new Map();
    (metaSource.events || []).forEach((ev) => {
      if (ev.listing_id != null && !batchesMap.has(ev.listing_id)) {
        batchesMap.set(ev.listing_id, {
          value: ev.listing_id,
          label: ev.food_name ? `#${ev.listing_id} ${ev.food_name}` : `Batch #${ev.listing_id}`,
        });
      }
    });
    populateSelectOptions(
      auditBatchFilter,
      "All Batches",
      Array.from(batchesMap.values()).sort((a, b) => b.value - a.value),
      (x) => x.label
    );
    populateSelectOptions(auditTypeFilter, "All Event Types", metaSource.available_types || []);
    populateSelectOptions(auditStatusFilter, "All Statuses", metaSource.available_statuses || []);
    renderAuditIntegrity(filtered.integrity);

    const events = filtered.events || [];
    auditEventsList.innerHTML = events.length
      ? events
          .map((ev) => {
            const transition = ev.previous_status || ev.new_status
              ? `${ev.previous_status || "NEW"} → ${ev.new_status || "—"}`
              : ev.type;
            const shortHash = ev.entry_hash ? `sha256:${ev.entry_hash.slice(0, 12)}…` : "legacy-unhashed";
            return `
              <div class="row-card audit-row">
                <div>
                  <div class="audit-meta-line">
                    <span class="badge">#${ev.id} (seq ${ev.seq ?? ev.id})</span>
                    <span class="badge">${escapeHtml(ev.type)}</span>
                    <span class="transition-pill">${escapeHtml(transition)}</span>
                    ${ev.is_sample ? `<span class="badge sample-tag">SAMPLE / MOCK DATA</span>` : ""}
                  </div>
                  <div>
                    <strong>${ev.listing_id != null ? `Batch #${ev.listing_id}` : "System / Account"}</strong>
                    ${ev.food_name ? `<span>· ${escapeHtml(ev.food_name)}</span>` : ""}
                  </div>
                  <div class="muted">
                    Actor: <strong>${escapeHtml(ev.actor_name || "System")}</strong> (${escapeHtml(ev.actor_role || "system")})
                    ${ev.reason ? ` · ${escapeHtml(ev.reason)}` : ""}
                  </div>
                </div>
                <div style="text-align: right;">
                  <div class="muted">${fmtDate(ev.created_at)}</div>
                  <span class="hash-chip" title="${escapeHtml(ev.entry_hash || "")}">${escapeHtml(shortHash)}</span>
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="card"><p class="muted">No audit entries match the current filters.</p></div>`;
  } catch (err) {
    if (auditEventsList) auditEventsList.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

async function loadReceipts() {
  if (!currentUser || !receiptsList) return;
  try {
    const receipts = await api("/api/receipts");
    const batchFilterVal = auditBatchFilter && auditBatchFilter.value ? Number(auditBatchFilter.value) : null;
    const filtered = batchFilterVal ? receipts.filter((r) => r.batch.listing_id === batchFilterVal) : receipts;
    if (!filtered.length) {
      receiptsList.innerHTML = `<div class="card"><p class="muted">No completed handover receipts yet. Claim an active batch and confirm pickup with the 4-digit handover code to generate a receipt.</p></div>`;
      return;
    }
    receiptsList.innerHTML = filtered
      .map((r) => `
        <div class="row-card">
          <div>
            <strong>${escapeHtml(r.receipt_id)} · ${escapeHtml(r.batch.food_name)}</strong>
            ${r.is_sample ? `<span class="badge sample-tag">SAMPLE / MOCK DATA</span>` : ""}
            <div class="muted">
              Donor: ${escapeHtml(r.donor.label)} → Receiver: ${escapeHtml(r.receiver.label)} ·
              Quantity: ${escapeHtml(r.batch.quantity)} · Collected: ${fmtDate(r.handover.collected_at || r.generated_at)}
            </div>
            <div class="muted">Checklist confirmed: ${r.safety_checklist.checklist_accepted ? "Yes (donor self-checklist; not food-safety certification)" : "No"}</div>
          </div>
          <div class="card-actions">
            <span class="pickup-code" title="Verified handover code">${escapeHtml(r.handover.handover_code)}</span>
            <button type="button" class="btn primary btn-sm" onclick="openReceiptModal(${r.batch.listing_id})">View / Print Receipt</button>
            <button type="button" class="btn secondary btn-sm" onclick="downloadReceipt(${r.batch.listing_id}, 'json')">JSON</button>
            <button type="button" class="btn secondary btn-sm" onclick="downloadReceipt(${r.batch.listing_id}, 'text')">TXT</button>
          </div>
        </div>
      `)
      .join("");
  } catch (err) {
    receiptsList.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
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
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Failed to export receipt (${res.status})`);
    }
    const text = await res.text();
    const ext = format === "text" ? "txt" : "json";
    const mime = format === "text" ? "text/plain;charset=utf-8" : "application/json";
    triggerFileDownload(`platerelay-receipt-${listingId}.${ext}`, text, mime);
    showToast(`Exported receipt #${listingId} (${ext.toUpperCase()})`);
  } catch (err) {
    showToast(err.message, true);
  }
};

window.openReceiptModal = async (listingId) => {
  if (!receiptModal) return;
  try {
    const [receipt, textRes] = await Promise.all([
      api(`/api/listings/${listingId}/receipt`),
      fetch(`/api/listings/${listingId}/receipt?format=text`, {
        headers: currentUser ? { "X-User-Id": String(currentUser.id) } : {},
      }).then((r) => r.text()),
    ]);
    activeReceiptListingId = listingId;
    activeReceiptData = receipt;

    receiptModalMeta.textContent = `${receipt.receipt_id} · Generated ${fmtDate(receipt.generated_at)}${receipt.simulation_mode ? " (Simulated Clock)" : ""}`;
    receiptModalBadges.innerHTML = [
      `<span class="badge">${escapeHtml(receipt.handover.status)}</span>`,
      receipt.is_sample ? `<span class="badge sample-tag">SAMPLE / MOCK DATA</span>` : "",
    ].join(" ");
    receiptNonCertNotice.textContent = receipt.non_certification_notice;

    const b = receipt.batch;
    const allergens = b.allergens?.length ? b.allergens.map(escapeHtml).join(", ") : "None listed";
    receiptModalBody.innerHTML = `
      <div class="receipt-box">
        <h4>Batch Details (#${b.listing_id})</h4>
        <div><strong>Food:</strong> ${escapeHtml(b.food_name)}</div>
        <div><strong>Category / Diet:</strong> ${escapeHtml(b.category)} · ${escapeHtml(b.diet)}</div>
        <div><strong>Quantity:</strong> ${escapeHtml(b.quantity)}</div>
        <div><strong>Allergens:</strong> ${allergens}</div>
        <div><strong>Location:</strong> ${escapeHtml(b.location)}</div>
      </div>
      <div class="receipt-box">
        <h4>Donor &amp; Receiver</h4>
        <div><strong>Donor:</strong> ${escapeHtml(receipt.donor.label)} (#${receipt.donor.user_id})</div>
        <div><strong>Donor details reviewed:</strong> ${receipt.donor.details_reviewed ? "Yes (admin checked)" : "No"}</div>
        <div><strong>Receiver:</strong> ${escapeHtml(receipt.receiver.label)} (#${receipt.receiver.user_id})</div>
        <div><strong>Receiver approved:</strong> ${receipt.receiver.approved ? "Yes" : "No"}</div>
        <div><strong>Safety checklist:</strong> ${escapeHtml(receipt.safety_checklist.status_label)}</div>
      </div>
      <div class="receipt-box">
        <h4>Handover &amp; Timestamps</h4>
        <div><strong>Handover Code:</strong> <span class="pickup-code">${escapeHtml(receipt.handover.handover_code)}</span></div>
        <div><strong>Claim ID:</strong> #${receipt.handover.claim_id}</div>
        <div><strong>Prepared at:</strong> ${fmtDate(b.prepared_at)}</div>
        <div><strong>Claimed at:</strong> ${fmtDate(receipt.handover.claimed_at)}</div>
        <div><strong>Picked up at:</strong> ${receipt.handover.collected_at ? fmtDate(receipt.handover.collected_at) : "Recorded"}</div>
        <div><strong>Window end / Expiry:</strong> ${fmtDate(b.pickup_deadline)}</div>
      </div>
    `;
    if (receiptTextPreview) {
      receiptTextPreview.textContent = textRes;
      receiptTextPreview.classList.add("hidden");
    }
    if (toggleReceiptTextBtn) toggleReceiptTextBtn.textContent = "Text View";
    receiptModal.classList.remove("hidden");
  } catch (err) {
    showToast(err.message, true);
  }
};

async function exportDemoEvidence() {
  try {
    const params = buildAuditQueryParams();
    const qs = params.toString();
    const bundle = await api(`/api/audit/export${qs ? `?${qs}` : ""}`);
    triggerFileDownload(
      "platerelay-audit-evidence.json",
      JSON.stringify(bundle, null, 2),
      "application/json"
    );
    showToast(`Exported demo evidence (${bundle.events.length} audit events, ${bundle.handover_receipts.length} receipts).`);
  } catch (err) {
    showToast(err.message, true);
  }
}

if (toggleReceiptTextBtn && receiptTextPreview) {
  toggleReceiptTextBtn.onclick = () => {
    const showingText = receiptTextPreview.classList.toggle("hidden");
    toggleReceiptTextBtn.textContent = showingText ? "Text View" : "Hide Text View";
  };
}
if (closeReceiptModal && receiptModal) {
  closeReceiptModal.onclick = () => receiptModal.classList.add("hidden");
}
if (downloadReceiptJsonBtn) {
  downloadReceiptJsonBtn.onclick = () => {
    if (activeReceiptListingId != null) window.downloadReceipt(activeReceiptListingId, "json");
  };
}
if (downloadReceiptTextBtn) {
  downloadReceiptTextBtn.onclick = () => {
    if (activeReceiptListingId != null) window.downloadReceipt(activeReceiptListingId, "text");
  };
}
if (printReceiptBtn) {
  printReceiptBtn.onclick = () => {
    if (!activeReceiptData) return;
    document.body.classList.add("printing-receipt");
    const cleanup = () => document.body.classList.remove("printing-receipt");
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
    setTimeout(cleanup, 1000);
  };
}

// Missed-Pickup & No-Show Recovery Flow
async function loadRecovery() {
  if (!recoveryPendingList || !recoveryResolvedList) return;
  if (!currentUser || !["canteen", "admin"].includes(currentUser.role)) {
    if (recoveryTabBtn) recoveryTabBtn.textContent = "No-Show Recovery";
    recoveryPendingList.innerHTML = `<div class="card"><p class="muted">Switch acting user to a Canteen or Admin to manage no-show recoveries.</p></div>`;
    recoveryResolvedList.innerHTML = "";
    return;
  }
  try {
    const data = await api("/api/recovery");
    const pending = data.pending || [];
    const resolved = data.resolved || [];
    if (recoveryTabBtn) {
      recoveryTabBtn.textContent = pending.length
        ? `No-Show Recovery (${pending.length})`
        : "No-Show Recovery";
    }
    recoveryPendingList.innerHTML = pending.length
      ? pending
          .map((item) => {
            const bufferBadge = item.can_relist
              ? `<span class="badge buffer-ok">${item.remaining_buffer_minutes}m buffer before hard expiry — Eligible to Relist</span>`
              : `<span class="badge buffer-bad">${item.remaining_buffer_minutes}m buffer — No Safe Buffer (Mark EXPIRED)</span>`;
            const defaultReason = item.can_relist
              ? `No-show by ${item.missed_claim.agency_name}; reopening remaining window`
              : item.block_reason || "No remaining window buffer before hard expiry";
            return `
              <article class="card recovery-card">
                <div class="card-top">
                  <div>
                    <div class="card-title">#${item.listing_id} ${escapeHtml(item.food_name)}</div>
                    <div class="muted">${escapeHtml(item.canteen_name)} · ${escapeHtml(item.quantity)} · ${escapeHtml(item.location)}</div>
                  </div>
                  <div class="card-actions">
                    ${item.is_sample ? `<span class="badge sample-tag">SAMPLE / MOCK DATA</span>` : ""}
                    <span class="badge">${escapeHtml(item.status)}</span>
                    <span class="badge">Relists: ${item.relist_count} / ${data.max_relist_count}</span>
                  </div>
                </div>
                <div class="card-actions">${bufferBadge}</div>
                <div class="meta">
                  <span><strong>No-show agency:</strong> ${escapeHtml(item.missed_claim.agency_name)} (${escapeHtml(item.missed_claim.reason || "No-show past pickup_window_end")})</span>
                  <span><strong>Window ended:</strong> ${fmtDate(item.pickup_deadline)} · <strong>Hard expiry:</strong> ${fmtDate(item.expires_at)}</span>
                </div>
                <div class="recovery-actions-row">
                  <input type="text" class="recovery-reason-input" id="recReason-${item.listing_id}" value="${escapeHtml(defaultReason)}" placeholder="Recovery reason / notes" />
                  ${item.can_relist ? `<button type="button" class="btn primary btn-sm" onclick="recoverBatch(${item.listing_id}, 'relist')">Relist as OPEN</button>` : ""}
                  <button type="button" class="btn danger btn-sm" onclick="recoverBatch(${item.listing_id}, 'expire')">Mark EXPIRED</button>
                </div>
              </article>
            `;
          })
          .join("")
      : `<div class="card"><p class="muted">No pending missed-pickup cases right now.</p></div>`;

    recoveryResolvedList.innerHTML = resolved.length
      ? resolved
          .map((item) => `
            <div class="row-card">
              <div>
                <strong>#${item.listing_id} ${escapeHtml(item.food_name)}</strong>
                ${item.is_sample ? `<span class="badge sample-tag">SAMPLE / MOCK DATA</span>` : ""}
                <span class="badge">${escapeHtml(item.recovery_status || item.status)}</span>
                <span class="badge">Relists: ${item.relist_count}</span>
                <div class="muted">No-show: ${escapeHtml(item.missed_claim.agency_name)} · Decision note: ${escapeHtml(item.last_recovery_reason || "—")}</div>
              </div>
              <div class="muted">Status: ${escapeHtml(item.status)}</div>
            </div>
          `)
          .join("")
      : `<p class="muted">No prior recovery actions recorded yet.</p>`;
  } catch (err) {
    recoveryPendingList.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

window.recoverBatch = async (listingId, action) => {
  const input = document.getElementById(`recReason-${listingId}`);
  const reason = input ? input.value.trim() : "";
  try {
    const res = await api(`/api/listings/${listingId}/recover`, {
      method: "POST",
      body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
    });
    showToast(
      action === "relist"
        ? `Batch #${listingId} relisted as OPEN (relist #${res.relist_count}).`
        : `Batch #${listingId} marked EXPIRED.`
    );
    await refreshAllViews();
  } catch (err) {
    showToast(err.message, true);
  }
};

function applyRoleTabVisibility() {
  const role = currentUser?.role;
  const rules = {
    postTab: role === "canteen",
    adminTab: role === "admin",
    profileTab: role === "canteen" || role === "agency",
  };

  document.querySelectorAll(".tab").forEach((btn) => {
    const tab = btn.dataset.tab;
    if (!Object.prototype.hasOwnProperty.call(rules, tab)) return;
    const allowed = rules[tab];
    btn.hidden = !allowed;
    btn.style.display = allowed ? "" : "none";
  });

  const activeTab = document.querySelector(".tab.active");
  if (activeTab && activeTab.hidden) {
    document.querySelector('[data-tab="listingsTab"]')?.click();
  }
}

// Tabs & Events
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "historyTab") loadHistory();
    if (btn.dataset.tab === "myListingsTab") loadMyListings();
    if (btn.dataset.tab === "recoveryTab") loadRecovery();
    if (btn.dataset.tab === "auditTab") loadAuditAndReceipts();
    if (btn.dataset.tab === "profileTab") loadProfile();
    if (btn.dataset.tab === "adminTab") loadAdminProfiles();
  });
});

if (refreshRecoveryBtn) refreshRecoveryBtn.onclick = loadRecovery;

if (auditBatchFilter) auditBatchFilter.addEventListener("change", loadAuditAndReceipts);
if (auditTypeFilter) auditTypeFilter.addEventListener("change", loadAuditTrail);
if (auditStatusFilter) auditStatusFilter.addEventListener("change", loadAuditTrail);
if (clearAuditFiltersBtn) {
  clearAuditFiltersBtn.onclick = () => {
    if (auditBatchFilter) auditBatchFilter.value = "";
    if (auditTypeFilter) auditTypeFilter.value = "";
    if (auditStatusFilter) auditStatusFilter.value = "";
    loadAuditAndReceipts();
  };
}
if (refreshAuditBtn) refreshAuditBtn.onclick = loadAuditAndReceipts;
if (exportEvidenceBtn) exportEvidenceBtn.onclick = exportDemoEvidence;

userSelect.addEventListener("change", async () => {
  currentUser = users.find((u) => String(u.id) === userSelect.value);
  updateUserBadge();
  applyRoleTabVisibility();
  await Promise.all([refreshAllViews(), loadProfile(), loadAdminProfiles()]);
});

document.getElementById("refreshBtn").onclick = () => { loadListings(); loadStats(); };
document.getElementById("refreshHistoryBtn").onclick = loadHistory;
document.getElementById("refreshAdminBtn").onclick = () => { loadUsers(); loadAdminProfiles(); };
if (refreshProfilesBtn) refreshProfilesBtn.onclick = loadAdminProfiles;
if (refreshMyListingsBtn) refreshMyListingsBtn.onclick = loadMyListings;

if (simPlus15mBtn) simPlus15mBtn.onclick = () => advanceClock({ minutes: 15 });
if (simPlus1hBtn) simPlus1hBtn.onclick = () => advanceClock({ hours: 1 });
if (simJumpExpiryBtn) simJumpExpiryBtn.onclick = jumpToExpiry;
if (simResetClockBtn) simResetClockBtn.onclick = resetClock;
if (loadDemoScenariosBtn) loadDemoScenariosBtn.onclick = loadDemoScenarios;

(async function init() {
  await loadClock();
  await loadUsers();
  await Promise.all([refreshAllViews(), loadProfile(), loadAdminProfiles()]);
  startCountdownTick();
})();
// --- Mock Localities & Agency Demands ---
let zonesCache = null;

async function loadZones() {
  if (zonesCache) return zonesCache;
  const data = await api("/api/zones");
  zonesCache = data;

  const noticeEl = document.getElementById("zoneMockNotice");
  if (noticeEl) noticeEl.textContent = data.notice || "Mock localities for demonstration only.";

  const fillSelect = (id, includeAll) => {
    const sel = document.getElementById(id);
    if (!sel) return;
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
  };

  fillSelect("zoneFilter", true);
  fillSelect("demandZone", false);
  return data;
}

function getZoneQueryParams() {
  const zone = document.getElementById("zoneFilter")?.value || "";
  if (!zone) return "";
  const wider = document.getElementById("widerRegionToggle")?.checked;
  return `?zone=${encodeURIComponent(zone)}&scope=${wider ? "region" : "local"}`;
}

async function loadDemands() {
  const listEl = document.getElementById("demandList");
  const formCard = document.getElementById("demandFormCard");
  if (formCard) {
    formCard.hidden = typeof currentUser === "undefined" || currentUser?.role !== "agency";
  }
  if (!listEl) return;

  try {
    const q = getZoneQueryParams();
    const rows = await api(`/api/demand${q}`);
    if (!rows.length) {
      listEl.innerHTML = `<p class="muted">No open demand requests in this view.</p>`;
      return;
    }
    listEl.innerHTML = rows.map(d => `
      <div class="card">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <strong>${escapeHtml(d.agency_name)} — ${d.quantity} ${escapeHtml(d.unit)} (${escapeHtml(d.diet)})</strong>
          <span class="muted">${escapeHtml(d.zone)} · ${escapeHtml(d.region)} (mock)</span>
        </div>
        <div class="muted" style="margin-top:4px;">Needed by: ${fmtDate(d.needed_by)}</div>
        ${typeof currentUser !== "undefined" && currentUser?.role === "agency" && d.agency_id === currentUser.id
          ? `<button class="btn secondary" style="margin-top:8px;" onclick="closeDemand(${d.id})">Close</button>`
          : ""}
      </div>
    `).join("");
  } catch (err) {
    listEl.innerHTML = `<p class="muted">Could not load demands.</p>`;
  }
}

async function closeDemand(id) {
  await api(`/api/demand/${id}/close`, { method: "POST" });
  await loadDemands();
}

document.getElementById("zoneFilter")?.addEventListener("change", () => {
  loadListings();
  loadDemands();
});

document.getElementById("widerRegionToggle")?.addEventListener("change", () => {
  loadListings();
  loadDemands();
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
        needed_by: new Date(document.getElementById("demandNeededBy").value).toISOString(),
      }),
    });
    e.target.reset();
    if (msg) msg.textContent = "Demand posted.";
    await loadDemands();
  } catch (err) {
    if (msg) msg.textContent = err.message || "Could not post demand.";
  }
});