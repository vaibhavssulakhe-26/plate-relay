let users = [];
let currentUser = null;
let listings = [];
let pendingClaimListingId = null;
let pendingReleaseListingId = null;
let countdownTimer = null;

const userSelect = document.getElementById("userSelect");
const userBadge = document.getElementById("userBadge");
const listingsGrid = document.getElementById("listingsGrid");
const claimsList = document.getElementById("claimsList");
const eventsList = document.getElementById("eventsList");
const adminUsersList = document.getElementById("adminUsersList");
const toastEl = document.getElementById("toast");
const myListingsList = document.getElementById("myListingsList");
const refreshMyListingsBtn = document.getElementById("refreshMyListingsBtn");
const statsLine = document.getElementById("statsLine");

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

function formatCountdown(deadlineIso) {
  const diff = new Date(deadlineIso).getTime() - Date.now();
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

function updateUserBadge() {
  if (!currentUser) {
    userBadge.textContent = "";
    return;
  }
  const status = currentUser.blocked ? "BLOCKED" : currentUser.approved ? "Approved" : "Pending approval";
  userBadge.textContent = `${currentUser.role} · ${status}`;
  userBadge.className = `badge ${currentUser.blocked ? "blocked" : !currentUser.approved ? "unapproved" : ""}`;
}

async function loadUsers() {
  users = await api("/api/users");
  userSelect.innerHTML = users
    .map((u) => `<option value="${u.id}">#${u.id} ${escapeHtml(u.name)} (${u.role})</option>`)
    .join("");
  if (users.length && !currentUser) {
    // Default to first approved agency if available, else first user
    currentUser = users.find((u) => u.role === "agency" && u.approved) || users[0];
  } else if (currentUser) {
    currentUser = users.find((u) => u.id === currentUser.id) || users[0];
  }
  userSelect.value = String(currentUser.id);
  updateUserBadge();
  renderAdminUsers();
}

async function loadListings() {
  listings = await api("/api/listings");
  renderListings();
}

function renderListings() {
  if (!listings.length) {
    listingsGrid.innerHTML = `<div class="card"><p class="muted">No available surplus listings right now. Switch to a canteen to post one.</p></div>`;
    return;
  }
  listingsGrid.innerHTML = listings
    .map((l) => {
      const cd = formatCountdown(l.pickup_deadline);
      const allergens = l.allergens?.length ? l.allergens.map(escapeHtml).join(", ") : "None listed";
      const isAgency = currentUser?.role === "agency";
      const isOwner = currentUser?.role === "canteen" && currentUser?.id === l.canteen_id;

      return `
        <article class="card">
          <div class="card-top">
            <div>
              <div class="card-title">${escapeHtml(l.food_name)}</div>
              <div class="muted">${escapeHtml(l.canteen_name)}</div>
            </div>
            <span class="badge ${l.diet === "veg" ? "veg" : "non-veg"}">${escapeHtml(l.diet)}</span>
          </div>

          <div class="meta">
            <span><strong>Quantity:</strong> ${escapeHtml(l.quantity)}</span>
            <span><strong>Location:</strong> ${escapeHtml(l.location)}</span>
            <span><strong>Allergens:</strong> ${allergens}</span>
            <span><strong>Deadline:</strong> ${new Date(l.pickup_deadline).toLocaleString()}</span>
          </div>

          <div class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(l.pickup_deadline)}">
            ${cd.text}
          </div>

          <div class="card-actions">
         ${isAgency ? `<button class="btn primary" onclick="openClaimModal(${l.id}, this.closest('.card').querySelector('.card-title').textContent)">Claim Food</button>` : ""}            ${isOwner ? `<button class="btn danger" onclick="cancelListing(${l.id})">Cancel Listing</button>` : ""}
          </div>
        </article>
      `;
    })
    .join("");
}

function startCountdownTick() {
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    document.querySelectorAll(".countdown[data-deadline]").forEach((el) => {
      const cd = formatCountdown(el.dataset.deadline);
      el.textContent = cd.text;
      el.classList.toggle("urgent", cd.urgent);
    });
  }, 1000);
}

// Claim modal
window.openClaimModal = (id, name) => {
  pendingClaimListingId = id;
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
    const res = await api(`/api/listings/${pendingClaimListingId}/claim`, { method: "POST" });
    document.getElementById("claimModal").classList.add("hidden");
    showToast(`Claimed! Pickup code: ${res.pickup_code}`);
    await loadListings();
    await loadHistory();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.cancelListing = async (id) => {
  try {
    await api(`/api/listings/${id}/cancel`, { method: "POST" });
    showToast("Listing cancelled.");
    await loadListings();
    await loadHistory();
  } catch (err) {
    showToast(err.message, true);
  }
};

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
      }),
    });
    e.target.reset();
    updatePublishState();
    showToast("Listing published!");
    await loadListings();
    await loadHistory();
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
                  ${c.status === "active" && isAgency ? `<button class="btn secondary" onclick="openReleaseModal(${c.listing_id})">Release</button>` : ""}
                  ${c.status === "active" && isCanteen ? `
                    <button class="btn primary" onclick="confirmPickup(${c.listing_id})">Confirm Pickup</button>
                    <button class="btn danger" onclick="markMissed(${c.listing_id})">Mark Missed</button>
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
            <div class="muted">Actor #${ev.actor_id ?? "system"} · ${new Date(ev.created_at).toLocaleString()}</div>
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
    await loadListings();
    await loadHistory();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.markMissed = async (listingId) => {
  if (!confirm("Mark this pickup as missed? The listing will reopen (or expire if past deadline) and this agency cannot reclaim it.")) return;
  try {
    const res = await api(`/api/listings/${listingId}/missed`, { method: "POST" });
    showToast(`Marked missed. Listing is now: ${res.status}`);
    await loadListings();
    await loadHistory();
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
    await loadListings();
    await loadHistory();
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
          ${!u.blocked ? `<button class="btn danger" onclick="blockUser(${u.id})">Block</button>` : ""}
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

function renderMyListings(rows) {
  if (!rows.length) {
    myListingsList.innerHTML = `<div class="card"><p class="muted">Nothing here yet.</p></div>`;
    return;
  }
  const agency = currentUser && currentUser.role === "agency";
  myListingsList.innerHTML = rows.map((row) => {
    if (agency) {
      return `<div class="row-card">
        <div>
          <strong>Claim #${row.claim_id} · ${escapeHtml(row.food_name)}</strong>
          <div class="muted">${escapeHtml(row.canteen_name)} · listing ${escapeHtml(row.status)} · claim ${escapeHtml(row.claim_status)}</div>
        </div>
        <div class="card-actions">
          ${row.pickup_code && row.claim_status === "active" ? `<span class="pickup-code">${escapeHtml(row.pickup_code)}</span>` : ""}
        </div>
      </div>`;
    }
    const allergens = row.allergens && row.allergens.length ? escapeHtml(row.allergens.join(", ")) : "none";
    return `<div class="row-card">
      <div>
        <strong>${escapeHtml(row.food_name)}</strong>
        <div class="muted">${escapeHtml(row.canteen_name)} · ${escapeHtml(row.quantity)} · ${escapeHtml(row.diet)} · allergens: ${allergens}</div>
        <div class="muted">${escapeHtml(row.location)} · deadline ${new Date(row.pickup_deadline).toLocaleString()}</div>
      </div>
      <div class="card-actions">
        <span class="badge">${escapeHtml(row.status)}</span>
        ${row.checklist_accepted ? `<span class="badge">Safety checklist accepted</span>` : `<span class="badge unapproved">Safety checklist not accepted</span>`}
        ${row.claimed_by_name ? `<span class="badge">Claimed by ${escapeHtml(row.claimed_by_name)}</span>` : ""}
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

// Tabs & Events
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "historyTab") loadHistory();
    if (btn.dataset.tab === "myListingsTab") loadMyListings();
  });
});

userSelect.addEventListener("change", async () => {
  currentUser = users.find((u) => String(u.id) === userSelect.value);
  updateUserBadge();
  await loadListings();
  await loadHistory();
});

document.getElementById("refreshBtn").onclick = () => { loadListings(); loadStats(); };
document.getElementById("refreshHistoryBtn").onclick = loadHistory;
document.getElementById("refreshAdminBtn").onclick = loadUsers;
if (refreshMyListingsBtn) refreshMyListingsBtn.onclick = loadMyListings;

(async function init() {
  await loadUsers();
  await loadListings();
  await loadStats();
  await loadMyListings();
  startCountdownTick();
})();