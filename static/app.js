"use strict";

const state = {
  users: [],
  currentId: 2,
  currentRole: null,
  checklist: [],
  checklistReady: false,
  notice: "",
  submitting: false,
};

const $ = (sel) => document.querySelector(sel);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "value") node.value = value;
    else if (key === "checked") node.checked = Boolean(value);
    else node.setAttribute(key, String(value));
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined));
  return node;
}

function showStatus(node, message, kind = "info") {
  if (!node) return;
  node.textContent = message;
  node.className = `status ${kind}`;
  node.hidden = !message;
}

function clear(node) {
  if (node) node.replaceChildren();
}

function currentUser() {
  return state.users.find((u) => u.id === state.currentId) || null;
}

function formatWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function countdown(iso) {
  const ms = new Date(iso) - new Date();
  if (Number.isNaN(ms)) return "";
  if (ms <= 0) return "deadline passed";
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `in ${days}d ${hours % 24}h`;
  if (hours > 0) return `in ${hours}h ${minutes % 60}m`;
  return `in ${minutes}m`;
}

function statusClass(status) {
  return /^[a-z-]+$/.test(String(status || "")) ? String(status) : "unknown";
}

function badge(text, kind) {
  return el("span", { class: `badge ${statusClass(kind)}`, text });
}

function safetyBadge(listing) {
  return listing.checklist_accepted
    ? badge("Safety checklist accepted", "ok")
    : badge("Safety checklist not accepted", "warn");
}

function detailsFor(row) {
  const entries = [
    ["Quantity", row.quantity],
    ["Diet", row.diet],
    ["Allergens", row.allergens && row.allergens.length ? row.allergens.join(", ") : "none"],
    ["Prepared", formatWhen(row.prepared_at)],
    ["Pickup deadline", formatWhen(row.pickup_deadline)],
    ["Location", row.location],
  ];
  const wrap = el("dl", { class: "details" });
  for (const [label, value] of entries) {
    wrap.append(
      el("div", { class: "detail" },
        el("dt", { text: label }),
        el("dd", { text: value === null || value === undefined ? "" : String(value) })
      )
    );
  }
  return wrap;
}

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.currentId != null) headers["X-User-Id"] = String(state.currentId);
  const res = await fetch(path, { ...options, headers });
  let data = null;
  try {
    data = await res.json();
  } catch (_err) {
    data = null;
  }
  if (!res.ok) {
    const error = new Error((data && data.error) || `Request failed (${res.status})`);
    error.status = res.status;
    error.fields = data && data.fields;
    throw error;
  }
  return data;
}

async function loadUsers() {
  const users = await api("/api/users");
  state.users = users;
  const select = $("#user-select");
  select.replaceChildren(...users.map((user) => {
    const flags = [];
    if (!user.approved) flags.push("unapproved");
    if (user.blocked) flags.push("blocked");
    const label = `${user.name} — ${user.role}${flags.length ? ` (${flags.join(", ")})` : ""}`;
    return el("option", { value: String(user.id), text: label });
  }));
  const preferred = users.find((u) => u.id === state.currentId && u.role === "canteen" && u.approved && !u.blocked)
    || users.find((u) => u.role === "canteen" && u.approved && !u.blocked)
    || users[0];
  state.currentId = preferred ? preferred.id : 2;
  state.currentRole = preferred ? preferred.role : null;
  select.value = String(state.currentId);
}

async function loadNotice() {
  try {
    const data = await api("/api/notice");
    state.notice = data.notice || "";
    const box = $("#notice");
    box.textContent = state.notice;
    box.hidden = !state.notice;
  } catch (_err) {
    /* the notice is non-critical */
  }
}

function renderChecklistReference() {
  const box = $("#checklist-list");
  clear(box);
  if (!state.checklist.length) {
    showStatus($("#checklist-status"), "The safety checklist could not be loaded.", "error");
    return;
  }
  showStatus($("#checklist-status"),
    `${state.checklist.length} items. Every item must be ticked before a canteen can post a listing.`, "ok");
  for (const item of state.checklist) {
    box.append(el("div", { class: "checklist-item" },
      el("span", { class: "check-box", "aria-hidden": "true", text: "✓" }),
      el("span", {},
        el("strong", { text: item.label }),
        el("p", { text: item.detail })
      )
    ));
  }
  const notice = $("#checklist-notice");
  notice.textContent = state.notice;
  notice.hidden = !state.notice;
}

function renderFormChecklist() {
  const box = $("#checklist-items");
  clear(box);
  if (!state.checklist.length) {
    box.append(el("p", { class: "hint", text: "The checklist could not be loaded." }));
    return;
  }
  for (const item of state.checklist) {
    box.append(el("label", { class: "checklist-item" },
      el("input", { type: "checkbox", name: `check_${item.id}`, value: item.id }),
      el("span", {},
        el("strong", { text: item.label }),
        el("span", { class: "muted", text: item.detail })
      )
    ));
  }
  updateSubmitState();
}

async function loadChecklist() {
  try {
    const data = await api("/api/safety-checklist");
    state.checklist = data.items || [];
    state.checklistReady = state.checklist.length > 0;
    renderChecklistReference();
    renderFormChecklist();
    if (!state.checklistReady) {
      showStatus($("#checklist-status"), "The safety checklist is empty.", "error");
    }
  } catch (err) {
    state.checklist = [];
    state.checklistReady = false;
    renderChecklistReference();
    renderFormChecklist();
    showStatus($("#checklist-status"), `Could not load the safety checklist: ${err.message}`, "error");
  }
}

function formIsComplete() {
  const form = $("#post-form");
  if (!form || form.hidden) return false;
  const boxes = Array.from(form.querySelectorAll('input[type="checkbox"]'));
  const allChecked = boxes.length > 0 && boxes.every((box) => box.checked);
  const fieldsOk = ["food_name", "quantity", "diet", "prepared_at", "pickup_deadline", "location"]
    .every((name) => {
      const field = form.elements[name];
      return field && String(field.value || "").trim() !== "";
    });
  return allChecked && fieldsOk;
}

function updateSubmitState() {
  const form = $("#post-form");
  const button = $("#submit-listing");
  const hint = $("#checklist-hint");
  if (!form || !button) return;
  const boxes = Array.from(form.querySelectorAll('input[type="checkbox"]'));
  const ready = !form.hidden && !state.submitting && formIsComplete();
  button.disabled = !ready;
  if (hint) {
    if (boxes.length === 0) hint.textContent = "Loading checklist…";
    else {
      const checked = boxes.filter((box) => box.checked).length;
      hint.textContent = `${checked}/${boxes.length} checked — all items are required.`;
    }
  }
}

function localToIso(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function collectListing() {
  const form = $("#post-form");
  const data = Object.fromEntries(new FormData(form).entries());
  const prepared = localToIso(data.prepared_at);
  const deadline = localToIso(data.pickup_deadline);
  const payload = {
    food_name: String(data.food_name || "").trim(),
    quantity: String(data.quantity || "").trim(),
    diet: data.diet,
    allergens: String(data.allergens || "").split(",").map((s) => s.trim()).filter(Boolean),
    prepared_at: prepared,
    pickup_deadline: deadline,
    location: String(data.location || "").trim(),
  };
  const errors = {};
  if (!payload.food_name) errors.food_name = "required";
  if (!payload.quantity) errors.quantity = "required";
  if (!payload.location) errors.location = "required";
  if (!payload.prepared_at) errors.prepared_at = "required";
  if (!payload.pickup_deadline) errors.pickup_deadline = "required";
  if (payload.prepared_at && payload.pickup_deadline) {
    if (new Date(payload.pickup_deadline) <= new Date(payload.prepared_at)) {
      errors.pickup_deadline = "must be after prepared_at";
    } else if (new Date(payload.pickup_deadline) <= new Date()) {
      errors.pickup_deadline = "must be in the future";
    }
  }
  return { payload, errors };
}

async function onSubmit(event) {
  event.preventDefault();
  const errorBox = $("#post-error");
  errorBox.textContent = "";
  const { payload, errors } = collectListing();
  if (Object.keys(errors).length) {
    errorBox.textContent = Object.entries(errors).map(([field, reason]) => `${field}: ${reason}`).join("; ");
    return;
  }
  const boxes = Array.from($("#post-form").querySelectorAll('input[type="checkbox"]'));
  if (!boxes.length || !boxes.every((box) => box.checked)) {
    errorBox.textContent = "Tick every safety checklist item before posting.";
    return;
  }
  payload.checklist_accepted = true;
  state.submitting = true;
  updateSubmitState();
  try {
    await api("/api/listings", { method: "POST", body: JSON.stringify(payload) });
    $("#post-form").reset();
    for (const box of $("#post-form").querySelectorAll('input[type="checkbox"]')) box.checked = false;
    showStatus($("#post-status"), "Listing posted. It is now available to agencies.", "ok");
    await switchView("mine", {
      flash: { text: "Listing posted. It is now available to agencies.", kind: "ok" },
    });
  } catch (err) {
    let message = err.message;
    if (err.fields) {
      message += " — " + Object.entries(err.fields).map(([field, reason]) => `${field}: ${reason}`).join("; ");
    }
    showStatus($("#post-status"), message, "error");
  } finally {
    state.submitting = false;
    updateSubmitState();
  }
}

function emptyState(title, text) {
  return el("div", { class: "empty" },
    el("strong", { text: title }),
    el("p", { text })
  );
}

function mineCard(row) {
  const agency = state.currentRole === "agency";
  const headline = agency ? row.claim_status : row.status;
  const meta = agency
    ? `Claim #${row.claim_id} · listing ${row.status} · ${row.canteen_name}`
    : `Canteen: ${row.canteen_name}${row.claimed_by_name ? ` · claimed by ${row.claimed_by_name}` : ""}`;
  const card = el("article", { class: "card" },
    el("div", { class: "card-head" },
      el("h2", { text: row.food_name }),
      badge(headline || "unknown", headline || "unknown")
    ),
    el("p", { class: "meta", text: meta }),
    detailsFor(row),
    el("div", { class: "card-foot" },
      safetyBadge(row),
      row.pickup_code && row.claim_status === "active"
        ? el("div", { class: "pickup-code" },
            el("span", { text: "Your pickup code" }),
            el("strong", { text: row.pickup_code }),
            el("span", { text: "give this to the canteen when you collect" })
          )
        : row.claim_status === "collected"
          ? badge("Pickup completed", "collected")
          : null
    )
  );
  return card;
}

function renderMine(rows) {
  const box = $("#mine-list");
  clear(box);
  if (!rows.length) {
    const text = state.currentRole === "agency"
      ? "You have no claims. Claim available food to see it here with your pickup code."
      : "You have no listings. Post a listing as an approved canteen to share surplus food.";
    box.append(emptyState("Nothing here yet", text));
    return;
  }
  for (const row of rows) box.append(mineCard(row));
}

async function loadMine(flash = null) {
  const statusBox = $("#mine-status");
  try {
    const rows = await api("/api/my/listings");
    renderMine(rows);
    const role = state.currentRole || "unknown";
    const roleText = role === "agency" ? "your claims" : role === "canteen" ? "your listings" : "all listings";
    $("#mine-sub").textContent = `${rows.length} item${rows.length === 1 ? "" : "s"} · ${roleText}`;
    if (flash) showStatus(statusBox, flash.text, flash.kind || "ok");
    else showStatus(statusBox, "", "info");
  } catch (err) {
    clear($("#mine-list"));
    $("#mine-sub").textContent = "";
    showStatus(statusBox, err.message, "error");
  }
}

function foodCard(row) {
  const canClaim = state.currentRole === "agency" && row.status === "available";
  const yours = state.currentRole === "canteen" && row.canteen_id === state.currentId;
  const meta = `${row.canteen_name} · ${row.location}${yours ? " · your listing" : ""}`;
  const card = el("article", { class: "card" },
    el("div", { class: "card-head" },
      el("h2", { text: row.food_name }),
      badge("Available", "available")
    ),
    el("p", { class: "meta", text: meta }),
    detailsFor(row),
    el("div", { class: "card-foot" },
      safetyBadge(row),
      el("span", { class: "muted", text: countdown(row.pickup_deadline) })
    )
  );
  if (canClaim) {
    const button = el("button", { class: "primary", type: "button", text: "Claim" });
    button.addEventListener("click", () => claimListing(row.id, button));
    card.append(el("div", { class: "card-actions" }, button));
  }
  return card;
}

async function claimListing(id, button) {
  button.disabled = true;
  button.textContent = "Claiming…";
  try {
    const data = await api(`/api/listings/${id}/claim`, { method: "POST" });
    await switchView("mine", {
      flash: {
        text: `Claimed listing ${id}. Pickup code: ${data.pickup_code} — give it to the canteen when you collect.`,
        kind: "ok",
      },
    });
  } catch (err) {
    showStatus($("#food-status"), err.message, "error");
    button.disabled = false;
    button.textContent = "Claim";
  }
}

async function loadFood() {
  const statusBox = $("#food-status");
  try {
    const rows = await api("/api/listings");
    const box = $("#food-list");
    clear(box);
    if (!rows.length) {
      box.append(emptyState("Nothing available right now", "New listings appear here as canteens post them."));
      showStatus(statusBox, "", "info");
      return;
    }
    for (const row of rows) box.append(foodCard(row));
    showStatus(statusBox, "", "info");
  } catch (err) {
    clear($("#food-list"));
    showStatus(statusBox, err.message, "error");
  }
}

function refreshPostAvailability() {
  const form = $("#post-form");
  const statusBox = $("#post-status");
  const user = currentUser();
  if (!user) {
    form.hidden = true;
    showStatus(statusBox, "Loading your account…", "warn");
    return;
  }
  if (user.role !== "canteen") {
    form.hidden = true;
    showStatus(statusBox, "Only canteens can post listings.", "warn");
    return;
  }
  if (!user.approved) {
    form.hidden = true;
    showStatus(statusBox, "This canteen account is not approved yet.", "warn");
    return;
  }
  if (user.blocked) {
    form.hidden = true;
    showStatus(statusBox, "This canteen account is blocked.", "warn");
    return;
  }
  if (!state.checklistReady) {
    form.hidden = true;
    showStatus(statusBox, "The safety checklist could not be loaded, so posting is disabled.", "error");
    return;
  }
  form.hidden = false;
  showStatus(statusBox, "", "info");
  updateSubmitState();
}

async function switchView(view, options = {}) {
  state.view = view;
  for (const tab of document.querySelectorAll(".tab")) {
    const active = tab.dataset.view === view;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const section of document.querySelectorAll(".view")) {
    section.classList.toggle("active", section.id === `view-${view}`);
  }
  if (view === "mine") await loadMine(options.flash || null);
  else if (view === "food") await loadFood();
  else if (view === "post") refreshPostAvailability();
  else if (view === "checklist") await loadChecklist();
}

async function refreshCurrent() {
  if (state.view === "mine") await loadMine();
  else if (state.view === "food") await loadFood();
  else if (state.view === "post") refreshPostAvailability();
  else if (state.view === "checklist") await loadChecklist();
}

async function init() {
  $("#refresh").addEventListener("click", refreshCurrent);
  $("#user-select").addEventListener("change", (event) => {
    state.currentId = Number(event.target.value);
    state.currentRole = (currentUser() || {}).role || null;
    refreshPostAvailability();
    switchView(state.view);
  });
  $("#post-form").addEventListener("submit", onSubmit);
  $("#post-form").addEventListener("input", updateSubmitState);
  $("#checklist-items").addEventListener("change", updateSubmitState);
  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
  }
  try {
    await loadUsers();
    await loadNotice();
    await loadChecklist();
    refreshPostAvailability();
    await switchView("mine");
  } catch (err) {
    showStatus($("#mine-status"), `Could not load the app: ${err.message}`, "error");
  }
}

init();