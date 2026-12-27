# PlateRelay Test Report

**Report date:** 2026-12-27  
**Repository state inspected:** Branch `main`, commit `c161880` (`Use Stitch 3D Scroll Journey design for intro page`), clean working tree prior to creating this report.  
**Scope:** Full read-only code inspection and all checks executable with the tools installed in this environment. No application source code, UI, backend, database, configuration, or git branch was modified.

---

## 1. Environment & Execution Constraints

| Component | Status in This Environment | Impact on Testing |
| --- | --- | --- |
| Python 3.13 (`python.exe`) | Installed | Used for AST/syntax checks, `zones.py` unit check, static HTML/JS inspection, and in-memory `sqlite3` schema/trigger tests. |
| `sqlite3` (stdlib) | Installed | Used to test `schema.sql` tables, `CHECK` constraints, partial unique index, and append-only triggers directly. |
| `Flask` (`3.1.3` in `requirements.txt`) | **Not installed** | Could not import `app.py`, `clock.py`, `db.py`, `audit.py`, `rules.py`, `recovery.py`, or `seed.py`, nor run a Flask server or test client. |
| `pytest` (`9.2.0` in `requirements.txt`) | **Not installed** | Could not execute any of the 129 existing pytest test functions. |
| `gunicorn` (`27.0.1` in `requirements.txt`) | **Not installed** | Could not test production WSGI startup. |
| `node` / `npm` / `.venv` / headless browser | **Not installed** | Could not run JavaScript syntax checks, DOM runtime tests, or WebGL/Three.js rendering checks. |

**Important honesty note:** No HTTP endpoint, end-to-end workflow, or browser/WebGL interaction was executed at runtime in this session. Every test case that requires Flask, `pytest`, Node.js, or a browser is explicitly marked **Untested** or **Partially Tested** below. Only checks that were actually executed and verified are marked **Pass**.

---

## 2. Summary of Findings

### 2.1 Actually Executed Checks

| Check Category | Checks Executed | Passed | Failed / Defect Found | Notes |
| --- | --- | --- | --- | --- |
| Python syntax (`ast.parse`) | 25 Python files (9 app + 16 test files) | 25 | 0 | No `SyntaxError` in any Python module or test file. |
| SQLite schema & triggers (`schema.sql` in-memory) | 9 constraint/trigger assertions | 9 | 0 | All 8 tables, 2 triggers, 3 indexes, `CHECK` constraints, and `idx_one_active_claim` behaved as specified. |
| `zones.py` direct import check | 1 module check | 1 | 0 | 3 regions, 9 mock zones, `region_of()` and all `DEMO_USER_ZONES` mappings valid. |
| Static HTML / JS / asset inspection | 6 checks (`home.html`, `dashboard.html`, `app.js`, `placeholder.html`, asset refs) | 4 | 2 observations | `home.html` has 2 missing DOM IDs (`mobile-drawer`, `mobile-menu-btn`) referenced by unused JS, and 2 static JS files (`home.js`, `scene.js`) are unreferenced. |

### 2.2 Feature Verification Coverage Matrix

| Feature Area | Coverage Status | What Was Verified | What Remains Untested |
| --- | --- | --- | --- |
| Homepage (`/`, Stitch 3D Scroll Journey) | **Partially Tested** | Static markup markers, external URLs, missing DOM IDs, lack of API/notice wiring | Live Flask rendering, Three.js WebGL scene, scroll transitions, sliders/ledger/terminal UX, mobile responsiveness |
| Navigation & placeholder pages | **Partially Tested** | Route definitions in `app.py`, `href` targets in HTML, `placeholder.html` stylesheet link | HTTP responses for `/`, `/app`, `/how-it-works`, `/impact`, `/about`, `/get-started`, tab keyboard accessibility |
| Authentication & role switching | **Untested (Demo-only design)** | Code audit confirmed `X-User-Id` header switching only; no passwords/sessions/tokens | Runtime `401`/`403` enforcement tests |
| Surplus listing creation & validation | **Partially Tested** | `schema.sql` constraints, `app.py` validation logic, `dashboard.html` form fields & checklist markup | `POST /api/listings` runtime tests, photo upload magic-byte & 200 KB/300 KB cap enforcement, canvas resizing in browser |
| Public listing feed & zone filtering | **Partially Tested** | `zones.py` unit check, `app.py` query inspection | `GET /api/listings`, `?zone=&scope=local|region`, `GET /api/listings/<id>/photo` runtime tests |
| Claiming, atomic locking & race simulation | **Partially Tested** | `idx_one_active_claim` uniqueness enforced in SQLite; code audit of `execute_atomic_claim` and `simulate-race` | Concurrent HTTP/thread claim races, `expected_version` stale-lock `409`, ranked alternatives response |
| Collection / handover workflow | **Untested** | Code audit of `/pickup`, `/missed`, `/release`, `/cancel` | Runtime 4-digit code check, `pickup_start` gate, re-check of claiming agency verification, `prompt()`/`confirm()` UX |
| Missed-pickup & no-show recovery | **Untested** | Code audit of `recovery.py` and `/api/recovery`, `/recover` | Runtime 15-minute buffer rule, `MAX_RELIST_COUNT = 3`, blocking reclaiming by no-show agency |
| Expiry & safe-window enforcement | **Untested** | Code audit of `rules.py`, `before_request`, `/flag-unsafe`, `/api/enforcement` | Runtime auto-expiry scan, urgency thresholds (`30m`/`15m`/`240m`), unsafe-flagging transitions |
| Dashboard UI (`/app`) | **Partially Tested** | All 91 `document.getElementById()` calls in `app.js` match IDs in `dashboard.html`; expected API markers present | Browser rendering, event handlers, countdown tick, role switching, print/export downloads, error handling |
| Verification profiles & admin approvals | **Untested** | Code audit of `/api/profile`, `/api/admin/profiles*`, `/api/users/<id>/approve|block|unblock` | Runtime review cycle, approval reset on profile edit, privacy non-leak checks |
| Demand requests | **Partially Tested** | `demand_requests` `quantity > 0` `CHECK` constraint verified in SQLite | `POST /api/demand`, `close`, `GET /api/demand`, expiry hiding |
| Simulation clock & demo presets | **Partially Tested** | `sim_clock` singleton `CHECK (id = 1)` constraint verified in SQLite | `/api/clock/*` endpoints, `/api/demo/scenarios`, `clear_all` admin guard, shared clock propagation |
| Append-only audit trail & handover receipts | **Partially Tested** | `trg_events_no_update` and `trg_events_no_delete` verified in SQLite (including `is_sample = 1` delete exemption) | SHA-256 hash chain verification, tampering detection, JSON/TXT receipt formatting & export |
| Safety notices & non-certification badges | **Partially Tested** | Presence of notice in `dashboard.html`, absence in `home.html`; code audit of `safety_badge`/`safety_reasons` | `/api/notice`, `/api/safety-checklist`, dynamic badge recomputation on profile edit |
| Legacy database migrations | **Untested** | Code audit of `ALTER TABLE` and backfill logic in `db.py` | Migration tests against pre-existing legacy SQLite files |
| Existing pytest suite (129 tests / 16 files) | **Untested** | AST-parsed with 0 syntax errors | Full `pytest` execution (blocked by missing `pytest` and `flask`) |

---

## 3. Implemented Architecture Overview

- **Backend:** Flask (`app.py`, 50 routes across HTML pages and `/api/*`), plain `sqlite3` (`db.py`, `schema.sql`), domain modules (`clock.py`, `rules.py`, `audit.py`, `recovery.py`, `zones.py`, `seed.py`).
- **Database (`schema.sql`):** 8 tables (`users`, `listings`, `claims`, `events`, `profiles`, `listing_photos`, `sim_clock`, `demand_requests`), 2 triggers (`trg_events_no_update`, `trg_events_no_delete`), 3 explicit indexes (`idx_listings_status_deadline`, `idx_one_active_claim`, `idx_demand_open`). Note: `db.init_db()` also creates an `AFTER INSERT` trigger `listings_default_zone`.
- **Frontend:**
  - `/` serves `static/home.html` (Stitch "PlateRelay 3D Scroll Journey" self-contained HTML/CSS/Three.js ES module).
  - `/app` serves `static/dashboard.html` with `static/styles.css` and `static/app.js` (no build step).
  - `/how-it-works`, `/impact`, `/about`, `/get-started` render `templates/placeholder.html` (uses `static/home.css`).
  - `static/home.js` and `static/scene.js` exist in the repository (from commit `de842d2`) but are currently unreferenced by any HTML page.
- **Seeded demo data (`seed.py` & `zones.py`):**
  - Demo users (not real organizations): `Admin` (admin, id 1), `Central Canteen` (canteen, approved, zone `market-road`), `North Hostel Canteen` (canteen, approved, zone `hostel-block`), `Unapproved Canteen` (canteen, not approved, zone `south-gate`), `Helping Hands NGO` (agency, approved, zone `admin-block`), `City Food Bank` (agency, approved, zone `north-gate`).
  - Approved demo users receive fake verified profiles with `DEMO-FSSAI-*` / `DEMO-NGO-*` registration numbers; `Unapproved Canteen` starts with no profile.
  - Default sample listings (`is_sample = 1`, seeded when `PLATERELAY_SAMPLES=1` and `listings` is empty): `Vegetable biryani`, `Chicken curry and rice`, `Peanut chikki trays`.
  - Mock zones: 3 mock regions (`north`, `central`, `south`) with 9 mock localities. No GPS or maps are used.

---

## 4. Detailed Test Cases

Status values used strictly:
- **Pass** — Executed directly in this session and matched expected result.
- **Fail** — Executed directly in this session and revealed a defect.
- **Partially Tested** — Static/schema check executed and passed, but runtime/browser execution was blocked by missing dependencies.
- **Untested** — Not executed (requires `flask`, `pytest`, `node`, or a browser).

### 4.1 Code Integrity & Schema (Executed)

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-SYS-01 | Python syntax across codebase | Run `ast.parse()` on all 9 root `*.py` files and all 16 `tests/*.py` files. | Zero `SyntaxError` exceptions across all 25 files. | Parsed 25/25 Python files cleanly with zero errors. | **Pass** |
| TC-DB-01 | Schema initialization | Load `schema.sql` into an in-memory SQLite DB with `PRAGMA foreign_keys = ON`. | All 8 tables, 2 triggers, and 3 explicit indexes are created. | Created tables `claims`, `demand_requests`, `events`, `listing_photos`, `listings`, `profiles`, `sim_clock`, `users`; triggers `trg_events_no_delete`, `trg_events_no_update`; indexes `idx_demand_open`, `idx_listings_status_deadline`, `idx_one_active_claim`. | **Pass** |
| TC-DB-02 | `users.role` constraint | Attempt to insert a user with `role='invalid'`. | SQLite raises `IntegrityError`. | Rejected with `sqlite3.IntegrityError`. | **Pass** |
| TC-DB-03 | Single active claim constraint | Insert a `'claimed'` listing and two `'active'` claims for it; then insert a `'cancelled'` claim. | Second `'active'` claim raises `IntegrityError`; `'cancelled'` claim succeeds. | Second `'active'` claim blocked by `idx_one_active_claim`; `'cancelled'` claim inserted successfully. | **Pass** |
| TC-DB-04 | Append-only event UPDATE block | Insert an event row for a non-sample listing (`is_sample=0`), then execute `UPDATE events SET detail='tampered'`. | Trigger `trg_events_no_update` aborts with error. | Blocked with `Audit log is append-only: updates are prohibited`. | **Pass** |
| TC-DB-05 | Append-only event DELETE block (real listing) | Attempt `DELETE FROM events` for an event referencing a listing with `is_sample=0`. | Trigger `trg_events_no_delete` aborts with error. | Blocked with `Audit log is append-only: deletions are prohibited`. | **Pass** |
| TC-DB-06 | Event DELETE exemption (sample listing) | Insert a listing with `is_sample=1` and an event referencing it, then delete that event. | Trigger allows deletion so demo preset resets can clear sample data. | Deletion succeeded without error. | **Pass** |
| TC-DB-07 | `sim_clock` singleton constraint | Insert row with `id=1`, then attempt row with `id=2`. | Second insert raises `IntegrityError`. | Rejected with `sqlite3.IntegrityError`. | **Pass** |
| TC-DB-08 | `demand_requests` quantity check | Attempt to insert a demand request with `quantity=0`. | SQLite raises `IntegrityError`. | Rejected with `sqlite3.IntegrityError`. | **Pass** |
| TC-DB-09 | `listing_photos` MIME check | Attempt to insert a photo row with `mime='image/gif'`. | SQLite raises `IntegrityError`. | Rejected with `sqlite3.IntegrityError`. | **Pass** |
| TC-ZONE-01 | `zones.py` region/zone mapping | Import `zones` directly and verify `REGIONS`, `ZONE_REGION`, `region_of()`, `DEFAULT_ZONE`, and all `DEMO_USER_ZONES`. | 3 regions, 9 zones, valid mappings, `None` for unknown zone. | All assertions passed (`market-road` → `central`, `hostel-block` → `north`, `south-gate` → `south`, `nonexistent` → `None`). | **Pass** |

### 4.2 Homepage (`/`) — Stitch 3D Scroll Journey

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-HOME-01 | Homepage route & static markers | Inspect `app.py` `GET /` and verify `static/home.html` contains expected Stitch markers and excludes dashboard headings. | `GET /` returns `static/home.html` with 5 chapters and `/app` links; no dashboard headings (`My Listings`, `Available Surplus Food`, `Post Surplus`). | Static file assertions passed (`Plate Relay`, `Surplus Food`, `Nourishment`, `Living Portion Tag`, `Live Relay Stream`, `Notes from the kitchen`, `Now it's your turn.`, `/app`, `/static/favicon.svg`); Flask HTTP response not executed. | **Partially Tested** |
| TC-HOME-02 | Dead DOM references in `home.html` | Scan `static/home.html` for all `getElementById(...)` calls and compare against `id="..."` attributes. | Every queried element ID exists in `home.html`. | **Defect found:** `mobile-drawer` and `mobile-menu-btn` are referenced by JS in `home.html` but do not exist in the HTML DOM (guarded with `if` checks, so no crash, but dead code). | **Fail** |
| TC-HOME-03 | Unused static homepage assets | Check whether `styles.css`, `app.js`, `home.css`, `home.js`, `scene.js`, and `favicon.svg` are referenced by any HTML/template. | All served assets either used or intentionally retained. | `static/home.js` and `static/scene.js` are unreferenced by any HTML page or template (`home.css` is still used by `templates/placeholder.html`). | **Fail** |
| TC-HOME-04 | 3D WebGL scene rendering & scroll journey | Open `/` in a browser with internet access, scroll through Chapters 0–4, move pointer over hill and twilight pond. | Three.js `0.170.0` loads from jsDelivr, hills/buildings/pond/ripples/desk animate smoothly along camera spline. | Not executed (no Node/browser/Flask runtime available). Also note external CDN dependency lacks SRI `integrity` attributes. | **Untested** |
| TC-HOME-05 | Chapter 2 sliders & meal chips | Drag `Portions Ready` (15–250) and `Safe Freshness Window` (1–6h), toggle `Hot Cooked` / `Bakery & Dry` / `Packaged Veg`. | UI readouts and Chapter 5 summary update reactively. | Code inspection shows DOM-only state (`plateState`); no backend API call. Runtime not executed. | **Untested** |
| TC-HOME-06 | Chapter 4 Kitchen Ledger | Click `Edit Note`, edit text, click `+ Wedding Preset` / `+ Office Preset`. | Text becomes editable / switches to preset text client-side. | Code inspection shows DOM-only mutation; not persisted to backend. Runtime not executed. | **Untested** |
| TC-HOME-07 | Chapter 5 Dispatch Terminal | Select a care-home option, click `Broadcast Surplus Relay`, then click `Open Live Dashboard →`. | Displays confirmation text client-side; dashboard link navigates to `/app`. | **Inspection note:** Button only updates `#dispatch-status` in DOM — does **not** create a listing/claim/dispatch in Flask/SQLite. Hardcoded recipient names are not in `seed.py`. Runtime not executed. | **Untested** |
| TC-HOME-08 | Food-safety disclaimer on `/` | Check `static/home.html` for `"does not certify food safety"`. | Public homepage clearly states PlateRelay does not certify food safety (consistent with `/api/notice` and `/app`). | **Defect found:** Phrase is absent from `static/home.html` (present in `static/dashboard.html`). | **Fail** |

### 4.3 Navigation & Placeholder Pages

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-NAV-01 | Homepage → Dashboard navigation | Click `Open App` in topbar or `Open Live Dashboard →` in Chapter 5 on `/`. | Browser navigates to `/app` and renders `static/dashboard.html`. | `href="/app"` verified present in `static/home.html` (2 links) and route `@app.get("/app")` exists in `app.py`; HTTP navigation not executed. | **Partially Tested** |
| TC-NAV-02 | Dashboard → Homepage navigation | Click `PlateRelay` brand logo in `/app` topbar. | Browser navigates back to `/`. | `href="/"` verified present in `static/dashboard.html`; HTTP navigation not executed. | **Partially Tested** |
| TC-NAV-03 | Placeholder routes | Request `GET /how-it-works`, `/impact`, `/about`, `/get-started`. | HTTP 200 rendering `templates/placeholder.html` labelled "Page in progress", styled with `/static/home.css`. | Routes and template inspected (`placeholder.html` references `/static/home.css` and links to `/` and `/app`); HTTP requests not executed. Note: `static/home.html` has no links to these 4 routes. | **Untested** |
| TC-NAV-04 | Role-based tab visibility on `/app` | Switch demo user across `canteen`, `agency`, and `admin` roles; observe tab bar. | `Post Surplus` shown only for `canteen`; `Admin Panel` only for `admin`; `Profile` only for `canteen`/`agency`; hidden active tab falls back to `Live Listings`. | Code inspected (`applyRoleTabVisibility()` in `app.js`). Note: `No-Show Recovery` tab remains visible to agencies despite `GET /api/recovery` returning `403` (renders empty-state message). Runtime not executed. | **Untested** |

### 4.4 Authentication & Role Switching

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-AUTH-01 | Real user authentication (login/password/session) | Search codebase for login, password hashing, session cookies, JWT, or CSRF protection. | If implemented, authenticate users securely and protect endpoints. | **Not implemented.** PlateRelay uses demo-only `X-User-Id` header switching (`app.py:current_user()`). Explicitly documented as non-real authentication in `README.md` and `docs/API.md`. | **Untested (Not Implemented)** |
| TC-AUTH-02 | Missing / invalid / unknown `X-User-Id` | Call any protected endpoint (e.g., `POST /api/listings`, `GET /api/my/listings`) without header, with `"abc"`, or with `9999`. | HTTP `401` JSON error (`Missing X-User-Id header` / `must be an integer` / `Unknown user`). | Logic inspected in `app.py`; HTTP execution blocked. | **Untested** |
| TC-AUTH-03 | Blocked user rejection | Admin blocks a user (`POST /api/users/<id>/block`), then call protected endpoint with that user's `X-User-Id`. | HTTP `403` (`User is blocked`). | Logic inspected in `app.py`; HTTP execution blocked. | **Untested** |
| TC-AUTH-04 | Unauthenticated clock & demo mutations | Call `POST /api/clock/advance`, `/clock/set`, `/clock/jump-to-expiry`, `/clock/reset`, or `POST /api/demo/scenarios` (with `clear_all: false`) without `X-User-Id`. | Should either be restricted or clearly labelled demo-only. | **Audit finding:** None of these routes call `current_user()`. Only `clear_all: true` on `/api/demo/scenarios` requires an admin `X-User-Id`. Runtime not executed. | **Untested** |

### 4.5 Surplus Food Listing & Photo Upload

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-LST-01 | Create listing (valid canteen + checklist) | As approved canteen (`X-User-Id: 2`), `POST /api/listings` with valid fields, future `pickup_deadline`, offset timestamps, and `checklist_accepted: true`. | HTTP `201`, UTC-normalized timestamps, `status: "available"`, `lock_version: 1`, `listing_created` audit event recorded. | Code audited in `app.py`; HTTP execution blocked. | **Untested** |
| TC-LST-02 | Safety checklist enforcement | Submit `POST /api/listings` with missing or `false` `checklist_accepted`, or leave a checkbox unticked in `#postForm`. | API returns `400` (`fields.checklist_accepted`); UI keeps `Publish Listing` button disabled. | Backend and frontend (`updatePublishState()`) audited; runtime not executed. | **Untested** |
| TC-LST-03 | Non-canteen / unapproved canteen rejection | Submit `POST /api/listings` as agency, admin, or unapproved canteen (id `4`). | HTTP `403`. | Code audited; runtime not executed. | **Untested** |
| TC-LST-04 | Time-window validation | Test `pickup_deadline <= prepared_at`, past deadline, `pickup_start >= pickup_deadline`, `expires_at < pickup_deadline`, and naive timestamps (no UTC offset). | HTTP `400` with `fields` detailing each invalid time field. | Code audited in `app.py`; runtime not executed. | **Untested** |
| TC-LST-05 | Photo upload & size caps | Upload valid JPEG/PNG ≤ 200 KB; test mismatched magic bytes, invalid base64, GIF, > 200 KB image, and > 300 KB body; fetch `GET /api/listings/<id>/photo`. | Valid photo stored and served with `X-Content-Type-Options: nosniff`; bad photos return `400`; > 300 KB returns `413`; missing photo returns `404`. | `parse_photo()`, `MAX_CONTENT_LENGTH`, and `listing_photos` `CHECK` constraint audited (`CHECK` verified in SQLite via `TC-DB-09`); HTTP upload/serving not executed. | **Untested** |
| TC-LST-06 | Listing zone selection in UI vs API | Compare `POST /api/listings` schema (`zone` optional) with `#postForm` in `static/dashboard.html`. | Canteen should be able to pick a zone if overriding default zone. | **UI gap found:** `#postForm` has no `zone` input; UI-created listings always default to the canteen's assigned `user["zone"]`. | **Partially Tested** |
| TC-LST-07 | Single-listing GET endpoint | Attempt `GET /api/listings/1`. | Either return listing JSON or `404` if not exposed. | Confirmed in route scan: no `GET /api/listings/<id>` route exists (only `/photo` and `/receipt`). | **Partially Tested** |

### 4.6 Public Feed, Zone Filtering & Claim Locking

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-FEED-01 | Feed ordering & visibility | `GET /api/listings` with mixed statuses, expired listings, flagged-unsafe listings, and blocked canteen. | Only `available`, unflagged listings from unblocked canteens returned, earliest `pickup_deadline` first. | Query audited in `app.py`; HTTP execution blocked. | **Untested** |
| TC-FEED-02 | Zone filtering (`local` vs `region`) | Call `GET /api/listings?zone=market-road&scope=local`, `scope=region`, unknown zone, or `scope` without `zone`. | `local` returns only that zone; `region` returns same region with same zone first; invalid params return `400`. | `zone_filter()` audited; `zones.py` validated (`TC-ZONE-01`); HTTP execution blocked. | **Untested** |
| TC-CLM-01 | Verified agency claim with checklist | As verified, unblocked agency, `POST /api/listings/<id>/claim` with `checklist_accepted: true`. | HTTP `201`, 4-digit `pickup_code`, `checklist_accepted_at` written atomically with claim row, `lock_version` incremented. | Code audited in `execute_atomic_claim()`; HTTP execution blocked. | **Untested** |
| TC-CLM-02 | Claim checklist & eligibility gates | Attempt claim without `checklist_accepted: true`, as unverified/pending/rejected/blocked agency, or as canteen/admin. | Missing checklist returns `400`; ineligible/wrong role returns `403`. | Code audited; runtime not executed. | **Untested** |
| TC-CLM-03 | Atomic locking & conflict recovery | Send two concurrent claims or a claim with stale `expected_version`. | Exactly one wins (`201`); loser receives `409` with `conflict` (no `pickup_code`), ranked `alternatives`, and `claim_conflict` audit log entry. | Partial unique index verified in SQLite (`TC-DB-03`); concurrent HTTP/thread behavior untested. | **Untested** |
| TC-CLM-04 | Simulate 2-agency race | Call `POST /api/listings/<id>/simulate-race` on an available listing with ≥ 2 eligible verified agencies. | Returns `200` with `winner` (`201`), `loser` (`409` + `alternatives`), `audit_logged: true`, never exposing `pickup_code`. | Thread-barrier implementation audited in `app.py`; runtime not executed. | **Untested** |

### 4.7 Collection / Handover Workflow & Recovery

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-COL-01 | Confirm pickup with 4-digit code | As owning canteen, `POST /api/listings/<id>/pickup` with correct `{"code": "..."}` once `now >= pickup_start`. | HTTP `200`, `status: "collected"`, claim marked `collected`, `collected` audit event logged. | Code audited (uses `hmac.compare_digest`); HTTP execution blocked. | **Untested** |
| TC-COL-02 | Pickup error & gate cases | Test wrong code (`403`), non-4-digit code (`400`), non-owner (`403`), before `pickup_start` (`409`), unverified/blocked claiming agency (`409`), flagged-unsafe listing (`409`). | All rejected with documented status codes; listing stays `claimed`. | Code audited; runtime not executed. | **Untested** |
| TC-COL-03 | Mark missed pickup | As owning canteen, `POST /api/listings/<id>/missed` before and after `pickup_deadline` (and before `pickup_start`). | Before `pickup_start`: `409`. Before deadline: reopens as `available` and increments `relist_count`. Past deadline: `expired` (`pending_recovery` if `expires_at > now`, else `expired_final`). Agency barred from reclaiming. | Code audited; runtime not executed. | **Untested** |
| TC-COL-04 | Release claim & cancel listing | Agency calls `POST /api/listings/<id>/release` with `reason`; canteen calls `POST /api/listings/<id>/cancel` on unclaimed listing. | Release reopens listing (agency not barred); cancel sets `cancelled` (`409` if claimed). | Code audited; runtime not executed. | **Untested** |
| TC-REC-01 | No-show recovery (`relist` / `expire`) | Call `GET /api/recovery` as canteen/admin (and agency); call `POST /api/listings/<id>/recover` with `action: "relist"` (with ≥15m and <15m buffer, and at `relist_count=3`) and `action: "expire"`. | Agency gets `403`. Relist succeeds only with ≥15m buffer and `relist_count < 3`; `expire` finalizes as `expired_final`; audit events logged. | `recovery.py` audited; runtime not executed. | **Untested** |

### 4.8 Expiry, Safe-Window Enforcement & Safety Controls

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-ENF-01 | Auto-expiry before API reads | Advance simulated clock past `pickup_deadline` or `expires_at`, then call `GET /api/listings` or `GET /api/stats`. | `before_request` invokes `rules.expire_listings()`; active claims marked `missed`; listing status becomes `expired`. | Hook audited in `app.py` and `rules.py`; runtime not executed. | **Untested** |
| TC-ENF-02 | Urgency thresholds & cooked caution | Inspect `window_fields()` outputs at >30m, ≤30m, ≤15m, upcoming, and cooked batch ≥4h held. | Computes `normal`, `warning`, `critical`, `upcoming`, `expired`, and advisory `window_caution` at ≥240 min. | Constants and math audited in `rules.py`; runtime not executed. | **Untested** |
| TC-ENF-03 | Flag unsafe / spoiled batch | Call `POST /api/listings/<id>/flag-unsafe` with required `reason` on `available`/`claimed`/`expired` vs `collected`/`cancelled`. | Allowed states transition to `cancelled`, `flagged_unsafe: true`, cancel active claims, append `REMOVED` audit event; `collected`/`cancelled` return `409`. | Code audited; runtime not executed. | **Untested** |
| TC-SAF-01 | Safety badge & non-certification notice | Call `GET /api/notice`, `GET /api/safety-checklist`, and check `safety_badge`/`safety_reasons` across verified/pending/rejected/missing profiles and flagged listings. | Badge is `"not_verified"` when any caution reason exists, else `null` (never `"safe"`); notice explicitly disclaims food-safety certification. | Code audited; runtime not executed. | **Untested** |

### 4.9 Dashboard UI (`/app`), Profiles, Admin & Demands

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-UI-01 | Dashboard markup & DOM ID integrity | Parse all `getElementById("...")` calls in `static/app.js` and match against `id="..."` attributes in `static/dashboard.html`; verify all API path markers. | Zero missing DOM IDs; all expected tab/modal markers and API path strings exist. | 91/91 `getElementById()` references matched IDs in `dashboard.html`; all 18 dashboard markers and 15 `app.js` API markers present. | **Pass** |
| TC-UI-02 | Dashboard interactive flows | Exercise tab switching, Post Surplus form, Claim modal, Conflict modal, Release modal, Flag Unsafe modal, Receipt modal, Print/Export buttons, and 1s countdown tick in a browser. | Modals open/close cleanly, toast errors display friendly text, exports download JSON/TXT, countdown ticks against `window.PlateRelayClock`. | Not executed (no Flask/browser). Static code review noted minor issues listed in Section 7 (`openReceiptModal` missing `r.ok` check on text fetch; `prompt()`/`confirm()` dialogs; `pickup_code` visibility difference between `My Listings` and `History`). | **Untested** |
| TC-PROF-01 | Profile submit/review cycle | `PUT /api/profile` (new, changed, unchanged), `GET /api/admin/profiles`, `/verify`, `/reject` (requires `reason`). | Changed details reset `status='pending'` and `approved=0`; unchanged preserves status; registration details never leak in listings/history/audit/receipts. | Code audited; runtime not executed. | **Untested** |
| TC-ADM-01 | Admin approve/block/unblock | Call `/api/users/<id>/approve`, `/block`, `/unblock` as admin and non-admin; test admin self-block. | Non-admin returns `403`; admin self-block returns `403`; valid actions update user and append audit event. | Code audited; runtime not executed. | **Untested** |
| TC-DEM-01 | Demand requests lifecycle | As approved agency, `POST /api/demand`, `GET /api/demand` (with zone filters), `POST /api/demand/<id>/close`. | Positive integer quantity enforced; expired demands hidden; only owning agency can close; no auto-matching. | `quantity > 0` `CHECK` constraint verified in SQLite (`TC-DB-08`); HTTP tests not executed. | **Untested** |

### 4.10 Simulation Clock, Demo Scenarios, Audit Trail & Receipts

| ID | Feature | Testing Steps | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- |
| TC-CLK-01 | Clock simulation endpoints | Call `GET /api/clock`, `POST /advance`, `/set`, `/jump-to-expiry`, `/reset`. | Shared SQLite `sim_clock` switches between live and simulated UTC; advance/set/jump triggers expiry; invalid inputs return `400`; no active listings returns `409`. | Singleton `CHECK (id = 1)` verified in SQLite (`TC-DB-07`); HTTP tests not executed. | **Untested** |
| TC-DEMO-01 | Synthetic demo presets | Call `GET /api/demo/scenarios`, `POST /api/demo/scenarios` for each preset (`all`, `active_surplus`, `competing_claims`, `missed_pickup`, `expired_batch`) and `clear_all: true`. | Tags all seeded records `[SAMPLE]` with `is_sample: true`, preserves non-sample rows unless `clear_all: true` (admin only). | `seed.py` audited; HTTP tests not executed. | **Untested** |
| TC-AUD-01 | Audit query, integrity & export | Call `GET /api/audit` (with `listing_id`, `type`, `status` filters), `GET /api/audit/integrity`, and `GET /api/audit/export?download=1`. | Role-scoped events returned with monotonic `seq`, SHA-256 chain hashes, `integrity_ok: true`, and `Content-Disposition` attachment header when `download=1`. | DB triggers verified (`TC-DB-04/05/06`); hash chain & HTTP tests not executed. | **Untested** |
| TC-RCPT-01 | Handover receipts (JSON & text) | Call `GET /api/receipts` and `GET /api/listings/<id>/receipt` (`?format=json|text&download=1`). | Accessible only to owning canteen, collecting agency, or admin (`403` otherwise; `409` if not collected); includes `non_certification_notice`. | Code audited in `audit.py`; note receipt includes `handover_code` for admin/canteen once collected. HTTP tests not executed. | **Untested** |

---

## 5. Existing Automated Test Suite Inventory (Not Executed)

The repository contains **16 pytest files** with **129 test functions**. All 16 files parsed with zero syntax errors, but **none could be executed** because `pytest` and `flask` are not installed in this environment.

| Test File | Test Functions | Primary Scope | Session Status |
| --- | ---: | --- | --- |
| `tests/test_api.py` | 8 | Health, index, seeded users, listing creation/validation, role checks, ordering, expiry hiding | Untested |
| `tests/test_audit_and_receipt.py` | 7 | Audit transitions, append-only DB/API enforcement, filtering/scoping, receipts, export, migration | Untested |
| `tests/test_claim_hardening.py` | 8 | Race eligibility rules, atomic `checklist_accepted_at` write, rejected checklist leaves no row | Untested |
| `tests/test_claim_locking.py` | 4 | Optimistic `lock_version`, conflict payload & ranked alternatives, race endpoint, migration | Untested |
| `tests/test_claim_rules.py` | 9 | Claim checklist gate, verified/unblocked agency checks, pickup re-verification | Untested |
| `tests/test_clock_and_demo.py` | 10 | Live/simulated clock, validation, jump-to-expiry, demo presets, end-to-end demo flow | Untested |
| `tests/test_enforcement.py` | 5 | Auto-lock at `expires_at`, urgency/caution, `flag-unsafe`, legacy migration | Untested |
| `tests/test_extras.py` | 11 | `/api/my/listings`, checklist storage, notice, sample seeding, admin self-block, `/api/stats` | Untested |
| `tests/test_flow.py` | 12 | Full claim/pickup/missed/release/cancel/expiry/admin/history flows, concurrent claim race | Untested |
| `tests/test_migration.py` | 1 | Legacy DB `checklist_accepted` migration and samples | Untested |
| `tests/test_profiles.py` | 7 | Demo profiles, submit/review cycle, edit resets approval, non-leakage | Untested |
| `tests/test_recovery.py` | 5 | Overdue detection, buffer gate, max relist count, permissions, migration | Untested |
| `tests/test_safety.py` | 11 | Safety badge computation, profile edit flip, blocked canteen hiding, never claims "safe" | Untested |
| `tests/test_static.py` | 5 | `/`, `/app`, placeholder pages, static asset serving, `/api/safety-checklist` | Untested |
| `tests/test_window.py` | 12 | Pickup window defaults/UTC/validation, photo roundtrip/limits, legacy migration | Untested |
| `tests/test_zones_demand.py` | 14 | Mock zones, filters, demand CRUD/validation/permissions/expiry, `clear_all` admin guard | Untested |
| **Total** | **129** | | **0 executed / 129 untested** |

*(Note: Running `tests/test_static.py` requires Flask/pytest; the equivalent static assertions were reproduced directly in Python and recorded in `TC-HOME-01` and `TC-UI-01`.)*

---

## 6. Known Issues, Defects & Limitations

### Security & Authentication
1. **No real authentication (`app.py:current_user`).** Identity is read solely from the client-supplied `X-User-Id` header with no passwords, sessions, tokens, or CSRF protection. Any client can act as `Admin` (id `1`). Suitable for local demo only.
2. **Unauthenticated clock & demo-preset endpoints (`app.py`).** `POST /api/clock/advance`, `/api/clock/set`, `/api/clock/jump-to-expiry`, `/api/clock/reset`, and `POST /api/demo/scenarios` (when `clear_all` is `false`) do not require `X-User-Id`. Any caller can alter the shared simulated clock and replace `is_sample = 1` records.
3. **Simulation controls exposed to all roles in UI (`static/dashboard.html`).** The Demo controls bar (`+15m`, `+1h`, `Jump to Expiry`, `Reset Clock`, `Load Demo Scenarios`) is visible regardless of selected demo user.
4. **No Subresource Integrity (SRI) on external CDN script (`static/home.html`).** Three.js `0.170.0` is loaded from `cdn.jsdelivr.net` without an `integrity` attribute (the previous homepage in commit `de842d2` pinned `0.188.0` with SRI hashes).
5. **Public `GET /api/users` and `GET /api/listings/<id>/photo`.** Intentionally unauthenticated for demo role switching and `<img>` tags, but would require access control in production.

### Data Honesty & Mock/Static Content
6. **Hardcoded fictional recipient/donor text on `/` (`static/home.html`).** The Stitch 3D Scroll Journey page displays static names, counts, distances, and a ledger note (e.g., `"Grand Meridian"`, `"TechPark Cafe"`, `"Daily Loaf Bakery"`, `"Asha Kiran Orphanage (48 children · 2.1 km)"`, `"Shanti Niketan Old Age Home (36 elders · 1.6 km)"`, `"Ankur Night Shelter & NGO (75 residents · 3.0 km)"`, `"Wedding Hall · 120 Plates"`, `"Corporate Cafeteria · 50 Plates"`). None of these exist in SQLite or backend APIs; they are unlabelled illustrative copy.
7. **Simulated homepage interactions do not connect to backend (`static/home.html`).** The Chapter 2 sliders/chips, Chapter 4 editable ledger, and Chapter 5 `Broadcast Surplus Relay` button only modify client-side DOM text and display a simulated confirmation message; nothing is persisted or dispatched to Flask/SQLite.
8. **Missing food-safety disclaimer on `/` (`static/home.html`).** Unlike `/app` and `templates/placeholder.html`, the current homepage does not display the `"does not certify food safety"` notice or link live counts from `/api/users` and `/api/stats`.
9. **Mock geography (`zones.py`).** All regions and localities are hardcoded mock labels with no real geography, maps, or GPS.
10. **Manual verification profiles (`app.py`, `seed.py`).** Profile verification is manual admin review of typed text only — not a government/FSSAI/NGO registry check.

### Functional & UI Gaps
11. **No `zone` selector in Post Surplus form (`static/dashboard.html`, `static/app.js`).** Although `POST /api/listings` supports an optional `zone` field, canteens using the UI always inherit their default `user["zone"]`.
12. **No single-listing `GET /api/listings/<id>` endpoint (`app.py`).** Clients must query `GET /api/listings` or `/api/my/listings` to fetch listing details.
13. **`No-Show Recovery` tab visible to agencies (`static/app.js`).** `applyRoleTabVisibility()` hides `postTab`, `adminTab`, and `profileTab` by role, but leaves `recoveryTab` visible to agencies even though `GET /api/recovery` returns `403`.
14. **Inconsistent `pickup_code` display in agency UI (`static/app.js`).** `My Listings` shows `pickup_code` only while `claim_status === "active"`, whereas `History & Claims` displays `pickup_code` on any claim row returned with a code (including `collected`, `missed`, or `cancelled`).
15. **Handover receipt exposes `handover_code` to canteen/admin after collection (`audit.py`).** `GET /api/my/listings` and `GET /api/history` withhold `pickup_code` from canteens and admins, whereas once collected, `build_receipt()` includes `handover_code` for admin, owning canteen, and collecting agency.
16. **Minor frontend error/UX rough edges (`static/app.js`):**
    - `openReceiptModal()` fetches `?format=text` without checking `response.ok` before rendering into `#receiptTextPreview`.
    - `confirmPickup()`, `markMissed()`, and `rejectProfile()` rely on native browser `prompt()`/`confirm()` dialogs.
    - `demandForm` calls `new Date(...).toISOString()` without checking for an invalid date first.
    - Clicking the `Demands` tab does not trigger a fresh `loadDemands()` call (relies on init, user switch, or zone filter changes).
    - `refreshAllViews()` does not call `loadUsers()` or `loadAdminProfiles()` (only `loadUsers()` / `loadAdminProfiles()` handlers update those sections).
17. **Upcoming listings appear in `GET /api/listings` as claimable.** Listings with `pickup_start > now` are returned with `claiming_locked: false`, allowing claims before the pickup window opens (pickup confirmation correctly returns `409` until `pickup_start`).
18. **`demand_created` / `demand_closed` missing from `audit.DEFAULT_EVENT_META` (`audit.py`).** Demand events are logged with `previous_status=None` and `new_status=None`, so they appear without transition labels in the audit trail.
19. **`POST /api/users/<id>/approve` bypasses profile verification.** Unlike `claim_listing` (which requires `approved=1` AND `profiles.status='verified'`), `create_listing` checks only `approved=1` and otherwise attaches `safety_badge: "not_verified"`.
20. **Sample event deletion allowed by trigger (`schema.sql`).** `trg_events_no_delete` permits deleting events for listings with `is_sample = 1` so demo preset reloads work cleanly; real listing events (`is_sample = 0`) and account/demand events (`listing_id IS NULL`) remain protected.

### Accessibility, Offline & Maintainability
21. **Accessibility gaps on `/` (`static/home.html`).** No skip-to-content link, no `prefers-reduced-motion` check, no `aria-label` or fallback text on `<canvas id="stage">`, and no `role="status"` / `aria-live="polite"` on `#dispatch-status`.
22. **External font & Three.js CDN dependency (`static/home.html`).** Offline or firewalled environments cannot load Google Fonts or Three.js from `cdn.jsdelivr.net`, leaving an empty 3D canvas.
23. **Dead DOM/CSS code in `static/home.html`.** `.nav-pill-bar`, `.nav-link`, `.mobile-menu-btn`, `.mobile-drawer`, `toggleMobileMenu()`, and `getElementById('mobile-drawer')` / `getElementById('mobile-menu-btn')` have no matching DOM elements.
24. **Orphaned static files from commit `de842d2`.** `static/home.js` and `static/scene.js` are no longer referenced by any page or template.
25. **No links from `/` to placeholder routes.** `/how-it-works`, `/impact`, `/about`, and `/get-started` are still served by Flask using `templates/placeholder.html` ("Page in progress") but are not linked from `static/home.html`.
26. **SQL inline interpolation in `zone_filter()` (`app.py`).** `ORDER BY` uses `f"({column} = '{zone}') DESC, "` — safe today because `zone` is strictly validated against `zones.ZONE_REGION`, but parameterized ordering would be cleaner.

---

## 7. Recommended Next Steps (Not Executed)

1. Install project dependencies in a virtual environment (`pip install -r requirements.txt`) and run `python -m pytest` to execute all 129 existing automated tests.
2. Perform a manual browser test pass on `/` and `/app` (including WebGL rendering, offline/CDN failure fallback, mobile viewport, role switching, photo upload/resizing, race simulation, recovery flow, print/export receipts, and keyboard accessibility).
3. Decide whether to label or replace the hardcoded fictional names/figures in `static/home.html`, add the food-safety non-certification notice to `/`, and add SRI hashes to the Three.js import.
4. Decide whether to remove or archive the unreferenced `static/home.js` and `static/scene.js` files and dead nav CSS/JS inside `static/home.html`.
5. Before any non-demo deployment, replace `X-User-Id` role switching with real authentication and protect clock/demo endpoints.
