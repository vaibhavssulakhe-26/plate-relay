# Plate Relay — Live Demonstration Script

**Problem ID:** HLT-WM-06 — *Canteen surplus rescue before closing*  
**Target Duration:** 6 minutes (flexible 5–7 minutes)  
**Audience:** Evaluators, faculty, judges, or peers  
**Based on:** Current repository state (`main` / commit `b038f69`, multi-page `ui1` frontend + Flask/SQLite backend)

---

## Pre-Demo Checklist (Do This 2 Minutes Before Presenting)

1. Start the app locally in a virtual environment with dependencies from `requirements.txt` installed:
   ```bash
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   .venv/bin/python app.py
   ```
   *(Or use `.venv/bin/gunicorn "app:create_app()"` on port `8000`.)*
2. Open `http://127.0.0.1:5000/` in a desktop browser (recommended width ≥ 1180 px so both side HUD columns frame the map cleanly).
3. Keep the top **Demo user** dropdown visible and the bottom **Simulation Mode Dock** closed to distraction — click **Reset Clock** if Simulation Mode was left on from a prior run.
4. *(Optional)* If you want clean synthetic data ready for the live workflow, select **`[SAMPLE] All Scenarios`** in the bottom dock and click **Load Demo Scenarios** right before you start (or do it live during Section 7).
5. **Ground-rule reminder for presenters:**
   - All demo users (`Central Canteen`, `North Hostel Canteen`, `Unapproved Canteen`, `Helping Hands NGO`, `City Food Bank`, `Admin`) are **fake seeded demo accounts**, not real partnerships.
   - All campus localities (`North`, `Central`, `South`) and map pins are **synthetic mock data** with no live GPS tracking.
   - Never say Plate Relay "guarantees" or "certifies" food safety. Always emphasize that it **coordinates pickup windows and handovers only**.

---

## Timing Overview

| Segment | Time | Page / Focus |
| --- | --- | --- |
| 1. Introduction | 0:00 – 0:30 | `/` (`Map Hub`) |
| 2. Problem Statement | 0:30 – 1:00 | Verbal (with `/` open) |
| 3. Proposed Solution | 1:00 – 1:30 | Verbal (point at compliance strip) |
| 4. Homepage Walkthrough | 1:30 – 2:15 | `/` (`Map Hub` globe, HUD cards, pins) |
| 5. Navigation Walkthrough | 2:15 – 2:45 | Top pill bar + Simulation Mode Dock |
| 6. Implemented Features Overview | 2:45 – 3:15 | `/batches` & role portals |
| 7. Main User Workflow Demo | 3:15 – 5:15 | `/donor` → `/batches` → `/receiver` → `/batches/<id>` → `/audit` |
| 8. Technical Implementation | 5:15 – 5:50 | Verbal summary |
| 9. Testing & Limitations | 5:50 – 6:25 | Honest scope & `docs/TEST_REPORT.md` |
| 10. Conclusion & Future Work | 6:25 – 6:50 | Wrap-up + Q&A |

---

## 1. Introduction to Plate Relay *(0:00 – 0:30)*

- **Screen:** `/` (**Map Hub**), right after the page opens.
- **What to say:**
  > "Hello everyone. Today we are presenting **Plate Relay** — our solution for problem statement **HLT-WM-06: Canteen surplus rescue before closing**.
  > Plate Relay is a web platform built with Flask, SQLite, and a multi-page frontend that helps canteens list surplus food with strict pickup deadlines, lets a single verified agency claim each batch safely, tracks handovers with a 4-digit code, and records every state change in an append-only audit log."

---

## 2. Problem Statement *(0:30 – 1:00)*

- **Screen:** Stay on `/`.
- **What to say:**
  > "Campus and institutional canteens often finish service with edible surplus food that has a very short pickup window before closing. Coordinating redistribution informally creates four concrete problems:
  > 1. **Double-claiming:** Two receivers try to pick up the same batch at the same time.
  > 2. **Missed pickups:** If an agency doesn't show up, food sits locked until it spoils.
  > 3. **Expired food staying visible:** Outdated listings waste everyone's time and create risk.
  > 4. **Lack of accountability:** There is no clear record of who posted the batch, whether a checklist was confirmed, or who collected it."

---

## 3. Proposed Solution *(1:00 – 1:30)*

- **Action:** Point to the top **Non-Certification Notice** banner on the page.
- **What to say:**
  > "Plate Relay solves these coordination problems without overclaiming what software can do. Notice the banner right at the top: **Plate Relay coordinates pickup windows and handovers only — it never certifies food safety.**
  > Instead, it enforces clear rules at the database and API level: mandatory self-checklists for donors and receivers, automatic expiry before every API read, atomic claim locking so only one agency wins each batch, missed-pickup recovery with a 15-minute minimum buffer, and a tamper-evident audit trail with printable handover receipts."

---

## 4. Homepage Walkthrough — Map Hub *(1:30 – 2:15)*

- **Action 1:** Let the opening globe-to-street dive play, or click **Skip Intro** if you want to move faster. You can click **Replay Intro** in the bottom-center pill to show it again.
- **Action 2:** Click through **`Globe`**, **`Map`**, and **`3D`** in the bottom-center floating control pill.
- **Action 3:** Click **`Donors`**, **`Receivers`**, and **`Both`** to filter map pins.
- **Action 4:** Click one of the Donor or Receiver pins on the map so the **Selected Partner Pin** card updates on the right.
- **What to say:**
  > "Our homepage `/` is the **Map Hub**, rendered with **MapLibre GL JS v5** and open-source **OpenFreeMap / OpenStreetMap** tiles — no paid API keys required, and a Canvas 2D fallback exists if WebGL or tiles aren't available.
  > We can switch between **Globe**, **Map**, and **3D** views, and filter pins by **Donors**, **Receivers**, or **Both**. These pins represent synthetic mock campus localities (`North`, `Central`, and `South`) — there is no live GPS tracking.
  > On the left, **Active Priority Dispatch** and **Live Urgency Summary** show live counts directly from the database: open batches, batches closing within 30 minutes, claimed batches, and expired or recovery items. On the right, **Peak Zone Requests** summarizes open demand tags, and clicking any pin loads its details in **Selected Partner Pin**."

---

## 5. Navigation Walkthrough *(2:15 – 2:45)*

- **Action 1:** Hover/point across the 5 navigation pills in the top header:
  - **Map Hub** (`/`)
  - **Batches** (`/batches` — point out the live open-count pill badge)
  - **Donor** (`/donor`)
  - **Receiver** (`/receiver`)
  - **Audit** (`/audit`)
- **Action 2:** Open the **Demo user** dropdown in the top-right corner to show the seeded roles (`Admin`, `Central Canteen`, `North Hostel Canteen`, `Unapproved Canteen`, `Helping Hands NGO`, `City Food Bank`), then close it without changing yet.
- **Action 3:** Point to the sticky **Simulation Mode Dock** at the bottom of the screen.
- **What to say:**
  > "All five main views share the same floating header, client state, and HTML5 History routing, plus `/app` works as a compatibility alias.
  > In the top right is our **Demo user** switcher — it sets the `X-User-Id` header so we can demonstrate every role cleanly during this walkthrough. We'll be upfront: this is **demo role switching, not real authentication**.
  > At the bottom is the **Simulation Mode Dock**, connected to a shared IST clock stored in SQLite. It lets us step time forward by **+15m**, **+1h**, or **Jump to Expiry**, **Reset Clock**, and load clearly labelled **`[SAMPLE]`** demo scenarios."

---

## 6. Actual Implemented Features *(2:45 – 3:15)*

- **Action:** Click **Batches** (`/batches`) in the top pill bar.
- **What to explain:**
  > "Quickly highlighting what is actually implemented in this codebase:
  > - **Surplus Rescue Board (`/batches`):** Filter by search, category (`Cooked`/`Uncooked`), diet (`Veg`/`Non-veg`), status, mock locality zone with a **Show wider region** toggle, and open receiver demand tags.
  > - **Batch Inspector (`/batches/<id>`):** Shows `lock_version`, urgency/holding-age metrics, recovery buffer eligibility, a **Simulate 2-Agency Race** tool, and per-batch audit events.
  > - **Time-windowed listings & photos:** `pickup_start`, `pickup_deadline`, hard `expires_at`, optional JPEG/PNG photo auto-resized under 200 KB and signature-checked server-side.
  > - **Verification profiles:** Manual admin review of typed `FSSAI` / `NGO registration` details — editing details automatically resets status to `pending` and clears approval.
  > - **Expiry & unsafe-batch flagging:** Auto-expiry on every API read, warning at ≤ 30 min, critical at ≤ 15 min, advisory caution for cooked food held ≥ 4 hours, and **Flag Unsafe / Spoiled** removal.
  > - **Append-only audit trail & receipts (`/audit`):** Protected by SQLite triggers and SHA-256 hash chaining, with JSON and printable plain-text handover receipts."

---

## 7. Demonstration of the Main User Workflow *(3:15 – 5:15)*

> **Tip:** Follow these exact clicks in order. The entire end-to-end rescue lifecycle takes ~2 minutes.

### Step A — Load Synthetic Demo Scenarios *(15 sec)*
- **Action:** In the bottom **Simulation Mode Dock**, keep **`[SAMPLE] All Scenarios`** selected and click **Load Demo Scenarios**.
- **What to say:**
  > "We'll load our clearly labelled `[SAMPLE]` demo presets so we have an active batch, a competing-claims lock example, a missed pickup, and an expired batch — all generated relative to the current clock."

### Step B — Donor Posts a Listing with Safety Checklist *(25 sec)*
- **Action 1:** Switch **Demo user** (top right) to **`Central Canteen`**.
- **Action 2:** Click **Donor** (`/donor`).
- **Action 3:** Point briefly at **Persistent Donor Verification** (submitted once, no per-listing document upload).
- **Action 4:** In **Time-Windowed Surplus Composer**, click **Prefill +2h Window**, type a sample item (e.g., `Dal Tadka and Rice`, quantity `15 plates`, location `Central Canteen, Gate 2`).
- **Action 5:** Point out that **Publish Time-Windowed Listing** stays **disabled** until all 5 checkboxes under **Donor Self-Checklist** are ticked. Tick all 5 boxes and click **Publish Time-Windowed Listing**.
- **What to say:**
  > "As an approved canteen, our profile is already stored persistently. Notice the backend and UI both refuse to publish until every item in the 5-point self-checklist is confirmed — and the checklist explicitly notes it is not a food-safety certificate."

### Step C — Receiver Posts a Demand Tag & Claims a Batch *(30 sec)*
- **Action 1:** Switch **Demo user** to **`Helping Hands NGO`**.
- **Action 2:** Click **Receiver** (`/receiver`), glance at **Receiver Verification Profile** and **Broadcast Receiver Demand Tag** (mention there is **no auto-matching** — canteens read open demand tags manually).
- **Action 3:** Click **Batches** (`/batches`), find the newly published `Dal Tadka and Rice` (or an open `[SAMPLE]` batch), and click it to open **Batch Inspector** (`/batches/<id>`).
- **Action 4:** Click to claim it, tick all 3 boxes in the **Pre-Pickup Acceptance Checklist** modal, and click **Confirm Atomic Claim**.
- **What to say:**
  > "Only verified, unblocked agencies can claim. When we confirm the claim, the backend atomically checks `status='available'`, `lock_version`, expiry, and `checklist_accepted: true` in one SQLite transaction, writes `checklist_accepted_at`, and issues a **private 4-digit handover code** visible only to the claiming agency."
- **Action 5:** Copy or remember the **4-digit handover code** shown to `Helping Hands NGO`.

### Step D — Show Atomic Claim Lock & Race Simulation *(20 sec)*
- **Action:** Go back to **Batches** (`/batches`), open another **Open (Claimable)** batch in `/batches/<id>`, and click **Simulate 2-Agency Race** (if available on that batch).
- **What to say:**
  > "Here we trigger two real concurrent agency claim threads synchronized with a thread barrier. Thanks to our conditional `UPDATE`, optimistic `lock_version`, and SQLite partial unique active-claim index, **only one agency wins**. The losing agency gets HTTP `409` with a **Claim Conflict — Batch Locked** modal showing nearby alternative open batches — and no pickup code is ever leaked."

### Step E — Donor Confirms Handover Using the 4-Digit Code *(15 sec)*
- **Action 1:** Switch **Demo user** back to **`Central Canteen`**.
- **Action 2:** Go to **Donor** (`/donor`) → **Donor Surpluses & Handovers** (or open `/batches/<id>` for the claimed batch).
- **Action 3:** Click **Confirm Pickup**, enter the 4-digit handover code from Step C in the modal, and click **Confirm Pickup**.
- **What to say:**
  > "The owning canteen enters the agency's 4-digit code. The backend compares it with `hmac.compare_digest`, verifies the pickup window is open and the claiming agency is still verified, marks the batch `collected`, and generates a handover receipt."

### Step F — Simulation Clock, Auto-Expiry & No-Show Recovery *(15 sec)*
- **Action 1:** In the bottom dock, click **Jump to Expiry** (or **+1h**), and point at the **IST Clock** readout turning active.
- **Action 2:** On **Donor** (`/donor`), scroll to **Missed-Pickup & No-Show Recovery** to show the `[SAMPLE]` missed-pickup batch with its remaining-buffer indicator (**Relist** when ≥ 15 min remain before hard expiry, max 3 relists; **Mark Expired** otherwise).
- **Action 3:** Click **Reset Clock** when done.

### Step G — Audit Trail & Handover Receipt *(15 sec)*
- **Action 1:** Click **Audit** (`/audit`).
- **Action 2:** Point to the **Append-only log** integrity banner (SHA-256 hash chain status).
- **Action 3:** Open a **Completed Handover Receipt**, toggle **Text View**, and point out **Print**, **Export JSON**, **Export TXT**, and **Export Demo Evidence (JSON)**.
- **What to say:**
  > "Every action — listing, claim, conflict, recovery, unsafe removal, and pickup — is recorded in an append-only log guarded by SQLite `BEFORE UPDATE` and `BEFORE DELETE` triggers and SHA-256 hash chaining. Each completed pickup produces a handover receipt stating transfer details and explicitly repeating that it is **not a food-safety certificate**."

---

## 8. Technical Implementation Overview *(5:15 – 5:50)*

- **What to say:**
  > "Under the hood, Plate Relay is intentionally simple and self-contained:
  > - **Backend:** Python **Flask 3.1.3** (`app.py`, 57 routes including page routes and REST `/api/*` endpoints) using plain **`sqlite3`** with no ORM (`schema.sql`, `db.py`).
  > - **Domain modules:** `clock.py` (shared simulated IST/UTC clock), `rules.py` (auto-expiry & urgency thresholds), `recovery.py` (missed-pickup buffer & relist limits), `audit.py` (SHA-256 hash chain & receipt builder), `zones.py` (mock regions/localities), and `seed.py` (demo users & `[SAMPLE]` presets).
  > - **Database:** 8 SQLite tables (`users`, `listings`, `claims`, `events`, `profiles`, `listing_photos`, `sim_clock`, `demand_requests`), partial unique index `idx_one_active_claim`, and append-only triggers `trg_events_no_update` / `trg_events_no_delete`.
  > - **Frontend:** Vanilla HTML/CSS/JS multi-page shell (`static/index.html`, `static/styles.css`, `static/map.js`, `static/app.js`) with **MapLibre GL JS v5** and **OpenFreeMap / CARTO** Positron tiles (zero API key, Canvas 2D offline fallback).
  > - **Privacy & safety defaults:** Registration numbers never leak outside profile/admin routes; `pickup_code` stays private to the claiming agency before handover; and the app never returns a `'safe'` or `'safety verified'` food label."

---

## 9. Testing & Known Limitations *(5:50 – 6:25)*

- **What to say:**
  > "For testing, the repository includes **16 pytest test files with 129 test functions** covering API validation, claim locking and concurrent race hardening, clock simulation, expiry enforcement, missed-pickup recovery, profiles, zones/demands, migrations, audit integrity, receipts, and multi-page static routes. *(We also checked static syntax, SQLite constraints, and triggers directly — documented honestly in `docs/TEST_REPORT.md`.)*
  >
  > To be transparent about current limitations:
  > 1. **Demo identity switching, not real auth:** Uses the `X-User-Id` header instead of passwords, sessions, or OAuth/JWT. Clock and demo-preset endpoints (except `clear_all: true`) are intentionally open for walkthroughs.
  > 2. **Mock localities & pins:** Real OpenStreetMap tiles are used, but the campus zones and donor/receiver pin coordinates are synthetic demonstration data with no live GPS.
  > 3. **Manual partner verification:** Profiles (`FSSAI` / `NGO registration`) are manually reviewed by the demo admin — not checked against any government registry.
  > 4. **No food-safety certification:** Checklists and holding-time cautions are self-reported attestations and time thresholds only.
  > 5. **Single-file SQLite:** Suitable for local demos and moderate single-host traffic, not distributed multi-node scale.
  > 6. **Placeholder public routes:** `/how-it-works`, `/impact`, `/about`, and `/get-started` are still labelled `'Page in progress'`."

*(Presenter note: if asked about `docs/TEST_REPORT.md`, clarify that it was generated against commit `c161880` prior to the latest `ui1` multi-page redesign and MapLibre integration in commit `cd8e89b`.)*

---

## 10. Conclusion & Future Improvements *(6:25 – 6:50)*

- **What to say:**
  > "To wrap up: Plate Relay turns a messy, time-critical canteen surplus handover into a transparent, auditable workflow — from donor checklist and atomic claiming to 4-digit handover confirmation, no-show recovery, and tamper-evident receipts.
  >
  > **Next steps for production:**
  > - Replace `X-User-Id` demo switching with real authentication, RBAC sessions, and CSRF protection, and lock down clock/demo endpoints.
  > - Move from single-file SQLite to PostgreSQL for multi-node concurrency.
  > - Connect real, verified partner coordinates and official registry checks where permitted.
  > - Add real-time notifications (push/SMS/email) for expiring windows and claim updates.
  > - Complete the secondary informational routes (`/how-it-works`, `/impact`, `/about`, `/get-started`) and expand automated end-to-end browser tests.
  >
  > Thank you! We're happy to take questions."

---

## Quick Q&A Cheat Sheet (For Student Presenters)

- **"Does Plate Relay guarantee the food is safe to eat?"**  
  No. It coordinates pickup windows and handovers only and explicitly records self-reported donor/receiver checklists.
- **"What stops two agencies from claiming the same food?"**  
  Three layers working together: a conditional `UPDATE` checking `status = 'available'` and `lock_version`, a SQLite partial unique index (`idx_one_active_claim`), and transaction rollback with a `409` conflict response.
- **"Are the map pins and NGOs real?"**  
  The map tiles are real open-source OpenStreetMap/OpenFreeMap tiles, while the users, registration numbers (`DEMO-*`), campus zones, and coordinates are synthetic demonstration data.
- **"What happens if a donor discovers food spoiled after posting?"**  
  The owning canteen or admin clicks **Flag Unsafe / Spoiled** (with a required reason). It immediately removes the listing (`cancelled`), cancels any active claim, and appends a `REMOVED` entry to the audit log.
- **"Can someone edit or delete old audit log entries?"**  
  SQLite triggers block `UPDATE` on all rows and block `DELETE` on non-sample rows. Each entry is also chained with SHA-256 hashes, and `/api/audit/integrity` flags any break or tampering.
