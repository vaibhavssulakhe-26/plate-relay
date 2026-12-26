let users = [];
let currentUser = null;
let listings = [];
let pendingClaimListingId = null;
let pendingReleaseListingId = null;
let countdownTimer = null;
let selectedPhotoDataUrl = null;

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
    .replace(/&/g, "&")
    .replace(/</g, "<")
    .replace(/>/g, ">")
    .replace(/"/g, """);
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

          ${l.photo_url ? `<img src="${escapeHtml(l.photo_url)}" alt="${escapeHtml(l.food_name)}" style="width:100%;max-height:180px;object-fit:cover;border-radius:8px;margin:8px 0;" />` : ""}

          <div class="meta">
            <span><strong>Quantity:</strong> ${escapeHtml(l.quantity)}</span>
            <span><strong>Category:</strong> ${escapeHtml(l.category || "cooked")}</span>
            <span><strong>Location:</strong> ${escapeHtml(l.location)}</span>
            <span><strong>Allergens:</strong> ${allergens}</span>
            ${l.pickup_start ? `<span><strong>Pickup starts:</strong> ${new Date(l.pickup_start).toLocaleString()}</span>` : ""}
            <span><strong>Deadline:</strong> ${new Date(l.pickup_deadline).toLocaleString()}</span>
            ${l.expires_at ? `<span><strong>Hard expiry:</strong> ${new Date(l.expires_at).toLocaleString()}</span>` : ""}
          </div>

          <div class="countdown ${cd.urgent ? "urgent" : ""}" data-deadline="${escapeHtml(l.pickup_deadline)}">
            ${cd.text}
          </div>

          <div class="card-actions">
            ${isAgency ? `<button class="btn primary" onclick="openClaimModal(${l.id}, this.closest('.card').querySelector('.card-title').textContent)">Claim Food</button>` : ""}
            ${isOwner ? `<button class="btn danger" onclick="cancelListing(${l.id})">Cancel Listing</button>` : ""}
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