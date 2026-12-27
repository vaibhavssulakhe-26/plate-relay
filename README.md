# PlateRelay

**Problem ID:** HLT-WM-06

**Title:** Canteen surplus rescue before closing

## Description
Canteens often have cooked surplus food that goes to waste. Canteens need to
list it with a pickup deadline, one verified agency should claim it, missed
pickups should reopen the listing, and expired food should be removed.

## Solution
PlateRelay is a Flask + SQLite (plain `sqlite3`, no ORM) service. Canteens post
listings (food, quantity, veg/non-veg, allergens, prepared time, pickup
deadline, location). Listings past their deadline are marked `expired` before
any read, so only live food is shown, earliest deadline first. Times are
accepted as ISO 8601 with offset and stored in UTC. Tables for claims, events,
and users (roles, approval, blocking) are in place for the claim/reopen flow.

One approved agency claims a listing (a single conditional UPDATE plus a
partial unique index guarantee only one wins) and receives a 4-digit pickup
code. The owning canteen confirms collection with that code. A missed pickup
reopens the listing (or expires it if past the deadline) and that agency cannot
reclaim it. Agencies can release a claim with a reason; canteens can cancel
unclaimed listings. Claimed listings past their deadline become expired and the
claim missed. Admins approve, block and unblock users (not themselves);
`/api/history` and `/api/my/listings` are scoped per role. Posting a listing
requires `checklist_accepted: true` (safe storage confirmed, allergens listed),
and `/api/notice` states that the app does not certify food safety.

Authentication is server-side and role-based. Canteen/NGO self-registration starts pending; an admin approves accounts and verifies agency profiles before protected claims. Passwords are Werkzeug-hashed; sessions are opaque server-side tokens in HttpOnly/Secure/SameSite=Lax cookies with CSRF tokens and login rate limiting. Admin accounts are provisioned only by `flask --app app create-admin`. The legacy `X-User-Id` switcher works only in explicit demo mode (`PLATERELAY_DEMO_AUTH=1`), never in production.

## Project Screenshots

The following screenshots are from the Plate Relay application.

### Plate Relay homepage
![Plate Relay homepage](screenshots/home.png)

The animated introduction homepage for Plate Relay, presenting the surplus-food redistribution mission and the **Open App** entry point into the Map Hub dashboard.

### Our Team / About
![Our Team / About page](screenshots/about.png)

The About/Our Team page introducing the project team and the purpose of Plate Relay.

### Map Hub dashboard
![Map Hub dashboard](screenshots/map.png)

The Map Hub's interactive map view, with the relay/dispatch controls used to browse and coordinate surplus-food listings.

### How It Works
![How It Works page](screenshots/howitworks.png)

The How It Works page explaining Plate Relay's redistribution flow and how users take part.

## Frontend (Multi-Page Architecture)

Served directly from the Flask app (`static/index.html`, `static/styles.css`, `static/map.js`, `static/app.js`) with synchronized client state and HTML5 History routing across all views (plus `/app` compatibility alias):

- **`/` (and `/story`) — Animated Introduction Homepage**: Interactive architectural 3D scroll-story introduction (`static/home.html`) with live stats and an **Open App** (`/app`) launch button into the logistics dashboard.
- **`/app` — Dashboard Map Hub**: Powered by **MapLibre GL JS v5** (open-source WebGL 3D Globe projection) and **OpenFreeMap / OpenStreetMap Positron** tiles (zero API keys required, with Canvas 2D offline fallback). Includes a **Home** button back to `/`, a skippable globe-to-street dive (`Skip Intro` / `Replay Intro`), `Globe | Map | 3D` view switcher, Donor/Receiver beacons (`Donors | Receivers | Both`), curved relay arcs, and floating frosted HUD cards.
- **`/batches` — Surplus Rescue Board**: Multi-facet filterable board (cooked/uncooked category, veg/non-veg diet, locality zone + wider region toggle, open receiver demand tag matching, status, `"Safety not verified"` badges, claim conflict modals with alternatives).
- **`/batches/<id>` — Batch Inspector**: Deep-link batch inspection, atomic lock version (`lock_version`) & concurrent race simulator, inline pre-pickup acceptance checklist, donor handover/flag-unsafe controls, missed-pickup recovery buffer checks, and per-batch audit timeline.
- **`/donor` — Donor Portal**: Persistent donor verification profile (no per-listing document re-upload), time-windowed surplus composer with `< 200 KB` optional image compression and required 5-item checklist, donor handovers, no-show recovery queue, and admin governance queue.
- **`/receiver` — Receiver Portal**: Persistent NGO verification profile, receiver demand tag broadcaster, active claims with private 4-digit handover codes, claim release controls, and receipt links.
- **`/audit` — Audit Trail & Handover Receipts**: Filterable append-only state transition timeline with SHA-256 chain integrity verification and printable/JSON/TXT handover receipt exports.
- **Sticky Simulation Mode Dock**: Shared IST (`Asia/Kolkata`, `tabular-nums`) clock readout synchronized across all routes (`+15m`, `+1h`, `Jump to Expiry`, `Reset Clock`, and `[SAMPLE]` demo scenario loader).

Sample data: a fresh DB gets 3 listings across the two approved canteens (set `PLATERELAY_SAMPLES=0` to skip). See [docs/SAFETY_CHECKLIST.md](docs/SAFETY_CHECKLIST.md).

## Run
```
# Older databases are migrated in place on start (no need to delete platerelay.db).
# A fresh DB gets demo users and 3 sample listings (set PLATERELAY_SAMPLES=0 to skip).
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python seed.py                 # optional; the app also seeds an empty DB
.venv/bin/gunicorn "app:create_app()"    # http://127.0.0.1:8000
# or: .venv/bin/python app.py            # dev server on :5000
.venv/bin/python -m pytest               # tests
```

Provision the first admin (never via public registration):
```
.venv/bin/flask --app app create-admin --email admin@example.com --name "Site Admin"
```

Open `http://127.0.0.1:8000/` (gunicorn) or `http://127.0.0.1:5000/` (dev server) for the
animated introduction homepage (`/`), click **Open App** for `/app` (the Map Hub), or jump directly to `/batches`, `/donor`, `/receiver`, and `/audit`.
Set `PLATERELAY_DB` to change the SQLite file (default `platerelay.db`).
API reference: [docs/API.md](docs/API.md). The frontend lives in `static/`.

## Database

PlateRelay uses one SQLite file (standard library `sqlite3`, no ORM, no database
server). The schema is [`schema.sql`](schema.sql); connection handling and
additive migrations live in [`db.py`](db.py), and the audit-log logic in
[`audit.py`](audit.py).

### Tables and relationships

| Table | Purpose / key relationships |
|---|---|
| `users` | Actors. `id` PK; `role` in (`canteen`,`agency`,`admin`); `approved`, `blocked`, `zone`. |
| `listings` | Surplus batches. `id` PK; `canteen_id` FK → `users.id`; status, pickup window (`pickup_start`/`pickup_deadline`), hard expiry (`expires_at`), `lock_version`, safety/flag columns, `relist_count`, `recovery_status`. One listing has 0–1 photos and many claims/events. |
| `claims` | Agency claims. `id` PK; `listing_id` FK → `listings.id`; `agency_id` FK → `users.id`; status, `pickup_code`, `checklist_accepted_at`, `reason`. A partial unique index (`idx_one_active_claim`) allows at most one `active` claim per listing. |
| `events` | The append-only audit log. `id` PK; `actor_id` FK → `users.id`; `listing_id` intentionally has **no** FK so sample-data resets can delete listings without breaking history; stores `seq`, `prev_hash`, `entry_hash` for the SHA-256 chain. Protected by `BEFORE UPDATE`/`BEFORE DELETE` triggers. **This is the audit table — there is no separate `audit_events` table**; the module is `audit.py`. |
| `profiles` | One verification profile per canteen/agency: `user_id` PK FK → `users.id`, org/registration details, `status`, `rejection_reason`. |
| `listing_photos` | Optional photo bytes: `listing_id` PK FK → `listings.id`, `mime` (JPEG/PNG), `data` BLOB (max 200 KB). |
| `sim_clock` | Singleton simulated clock (`id` PK CHECK `id = 1`, `enabled`, `sim_time`, `updated_at`). |
| `demand_requests` | NGO demand tags: `id` PK; `agency_id` FK → `users.id`; quantity/unit/diet/zone/`needed_by`/status. |

Indexes: `idx_listings_status_deadline`, the partial `idx_one_active_claim`,
`idx_demand_open`, and the hot-path indexes `idx_claims_agency_status`,
`idx_events_listing`, and `idx_listings_canteen_status`.

### Connection and transactions

- `db.connect()` opens each connection with `row_factory = sqlite3.Row`,
  `PRAGMA foreign_keys = ON` (foreign keys are per-connection in SQLite, so this
  is set on every connection, including the short-lived ones the race simulator
  opens), `PRAGMA busy_timeout = 10000` (wait for a competing writer instead of
  failing immediately), and `PRAGMA synchronous = NORMAL` when the database is
  in WAL mode.
- The app keeps one connection per request in Flask's `g` and closes it in a
  `teardown_appcontext` hook (`app.py`), so connections are not shared across
  requests or threads.
- Write paths use explicit transactions: they commit on success and roll back on
  conflicts (for example, a claim that loses the atomic lock). `rules.expire_listings`
  runs before API reads and commits only when it actually expired something, so a
  healthy read path does not take a write lock.
- SQLite has a single writer. WAL lets readers continue during a write; for the
  single SQLite file, keep writer/worker count modest (one writer is the safe
  default) and back up with the app stopped or via SQLite's backup API.

### Initialization and migrations

On startup, `create_app()` calls `db.init_db(path)`, which:

1. enables WAL (persisted in the database file; falls back gracefully if the
   filesystem does not support it);
2. executes `schema.sql` with `IF NOT EXISTS`, creating missing tables, indexes
   and the append-only triggers;
3. additively adds columns that older databases lack (`ALTER TABLE ... ADD COLUMN`
   for listings/events/claims/users), then backfills `pickup_start`,
   `expires_at` and `zone`;
4. ensures the `sim_clock` row exists.

Migrations are additive and preserve existing rows: verified against a legacy
database, the row counts for `users`, `listings`, `claims` and `events` are
unchanged while the new columns/indexes appear and `PRAGMA integrity_check` and
`PRAGMA foreign_key_check` stay clean. Fresh installs get the full schema plus
demo users (and sample listings unless `PLATERELAY_SAMPLES=0`).

Do **not** delete `platerelay.db` to "fix the schema" — start the app and it
migrates in place. If you want a truly fresh start, move the old file aside as a
backup first. The database file is gitignored (`*.db`); Render builds a fresh
instance unless you attach a persistent disk.

### PLATERELAY_DB

- `PLATERELAY_DB` sets the SQLite file path; the default is `./platerelay.db`
  (relative to the working directory). `create_app()` reads it when no explicit
  path argument is passed.
- Example with a Render persistent disk:
  `PLATERELAY_DB=/data/platerelay.db gunicorn "app:create_app()"`
- Keep the file on local disk. WAL creates `-wal`/`-shm` sidecar files and is
  not supported on all network filesystems; if WAL cannot be enabled, the app
  continues in the journal mode SQLite reports.
- Back up before deploys (copy with the app stopped, or use the SQLite backup
  API), and keep the `backup/` directory out of version control if it contains
  database copies.

## Pickup windows and photos
Listings have a `category` (`cooked` or `uncooked`), a pickup window
(`pickup_start` to `pickup_deadline`) and a hard `expires_at` (never before the
window end). Pickup cannot be confirmed before the window opens, and listings
expire at `pickup_deadline`. An optional photo (JPEG or PNG data URL, at most
200 KB, signature checked) is stored in SQLite and served at
`GET /api/listings/<id>/photo`. Older databases are migrated in place on start.

## Safety badge
Every listing carries `safety_badge` (`"not_verified"` or `null`),
`safety_reasons` and `donor_details_reviewed`, computed at read time. A listing
is `not_verified` when its canteen has no profile, the profile is not verified,
or the listing has no accepted checklist. PlateRelay does not certify food
safety: reviewing donor details is not a food inspection, and the API never
labels food "safe". Listings from blocked canteens are hidden and cannot be claimed.

## Verification profiles
Canteens and agencies keep a profile (organisation name, FSSAI or NGO
registration number, contact person, address). Verification is a **manual admin
review of typed details, not a government check**: no uploads, no phone numbers,
and nothing is looked up against any official register. Changing details resets
the profile to pending and removes approval until an admin verifies it again.
Demo users get fake `DEMO-` profiles; see [docs/API.md](docs/API.md).

## Simulation mode & synthetic demo presets
The top **Simulation Mode** control bar (`+15m`, `+1h`, `Jump to Expiry`, `Reset Clock`)
and **Load Demo Scenarios** preset loader drive a single shared simulated clock stored in
SQLite (`clock.py` / `db.utcnow()` and `window.PlateRelayClock` on the frontend). When
Simulation Mode is off, the app defaults to live current time. Demo scenarios load clearly
tagged `[SAMPLE]` synthetic/mock records (active surplus, competing agencies claim lock,
missed pickup past `pickup_window_end`, and an expired batch) for demonstration only.

## Append-only audit trail & handover receipts
Every listing/claim state transition (`OPEN`, `CLAIMED`, `PICKED_UP`, `RELISTED`, `EXPIRED`,
`REMOVED`) is recorded in an append-only SQLite log (`audit.py`) protected by SQLite
`BEFORE UPDATE` / `BEFORE DELETE` triggers and SHA-256 hash chaining. Completed pickups
generate a printable/exportable **Handover Receipt** (JSON and plain-text) containing batch
details, donor/receiver labels, donor self-checklist confirmation status, handover code,
timestamps, and an explicit non-certification notice (not a food-safety certificate). The
**Audit Trail & Receipts** tab provides batch/event filtering and one-click evidence export.

## Missed-pickup & no-show recovery
Claims past `pickup_deadline` (`pickup_window_end`) without pickup confirmation are detected
automatically via the active/simulated clock (`rules.py` and `recovery.py`) and surfaced in
the **No-Show Recovery** tab. Donors or admins can **Relist as OPEN** (up to 3 times, keeping
the no-show agency blocked) when at least 15 minutes remain before `expires_at`, or **Mark
EXPIRED** when no safe window buffer remains; all recovery decisions append to the audit log.

## Expiry & safe-window enforcement
Claiming is automatically locked and batches are marked `expired` whenever the active or
simulated clock reaches `pickup_deadline` or `expires_at`. Listing cards compute live
remaining window urgency (`<= 30m` warning, `<= 15m` critical, `upcoming`, `holding_age_minutes`,
and advisory holding-time caution for cooked batches >= 4h since preparation). Donors or
admins can **Flag Unsafe / Spoiled** batches (`POST /api/listings/<id>/flag-unsafe`) to
immediately remove compromised listings, cancel active claims, and append `REMOVED`
transitions to the audit trail without making food-safety certification claims.

## Atomic claim locking for competing rescues
Every listing tracks an optimistic `lock_version` incremented on every state transition and
enforced alongside SQLite's conditional `UPDATE` + partial unique active-claim index.
Concurrent or stale claims allow only one winner; losing agencies receive `409` with
structured `conflict` state and nearest-zone `alternatives`, and both `claimed` and
`claim_conflict` transitions are appended to the audit trail. Judges can also trigger a
live concurrent race via `POST /api/listings/<id>/simulate-race` (**Simulate 2-Agency Race**).

## Authentication

Real authentication is the default; demo role switching is opt-in and disabled by default.

- **Registration**: `POST /api/register` accepts `name`, `email`, `password` and `role` (`canteen` or `agency` only; `admin` is rejected). Email must be unique (case-insensitive). New accounts start `approved=false` and need admin approval; agency/NGO accounts also need a verified profile before claiming.
- **Login/logout**: `POST /api/login` verifies the Werkzeug password hash, rotates the session token, sets an `HttpOnly`/`Secure`/`SameSite=Lax` cookie, and returns a CSRF token. `POST /api/logout` revokes the server-side session. `GET /api/me` returns the current user, profile and CSRF token.
- **Sessions**: opaque tokens are stored hashed in the `sessions` table; logout, blocking, expiry and password changes revoke them. `X-User-Id` is ignored in production.
- **CSRF/rate limiting**: state-changing requests require `X-CSRF-Token`; failed logins throttle per email/IP with temporary lockout (`429` plus `retry_after`).
- **Admin provisioning**: only `flask --app app create-admin` (or a trusted admin) creates/rotates admins. Public self-registration as `admin` returns `400`.
- **Authorization**: canteens manage their own listings/pickups; agencies claim eligible listings and manage their own claims/pickups; admins approve/reject NGOs, verify profiles, manage accounts/permissions and read audit data. All checks are server-side.
- **Demo mode**: `PLATERELAY_DEMO_AUTH=1` restores the legacy `X-User-Id` switcher for walkthroughs. `PLATERELAY_ENV=production` forces real auth off demo mode even if the flag is set. Default: off.

Environment variables: `PLATERELAY_DEMO_AUTH` (default `0`), `PLATERELAY_ENV` (`production` forces real auth), `PLATERELAY_COOKIE_SECURE` (default on in production), `PLATERELAY_ADMIN_EMAIL` / `PLATERELAY_ADMIN_PASSWORD` (for `create-admin`), `PLATERELAY_DB` (SQLite path).

## Deployment (Render)

- Start command: `gunicorn "app:create_app()" --workers 2 --threads 4 --timeout 60` (see the included `Procfile`). Production debug is disabled; `PLATERELAY_DEBUG` is only for local development.
- Set `PLATERELAY_ENV=production`. `PLATERELAY_COOKIE_SECURE` defaults to on in production. Admin accounts are created with `flask --app app create-admin --email ...` (or a trusted admin), never public self-registration.
- Set `PLATERELAY_DB` to a path on a persistent disk (for example `/data/platerelay.db`). Render's default filesystem is ephemeral: without an attached disk the SQLite file is lost on redeploy/restart. This repository does not configure a persistent disk — attach one (or use a managed database) before go-live. Do not assume persistent storage exists.
- Required/optional variables: `PLATERELAY_DB` (SQLite path), `PLATERELAY_ENV` (`production` forces real auth), optional `PLATERELAY_DEMO_AUTH` (leave unset/0 in production; production forces real auth even if set), optional `PLATERELAY_COOKIE_SECURE`, and admin credentials for `create-admin`.

## Known Limitations
- **Demo Identity Switching (Opt-In Only)**: `PLATERELAY_DEMO_AUTH=1` restores the legacy `X-User-Id` switcher for walkthroughs; production ignores it (and `PLATERELAY_ENV=production` forces real auth even if set). Real server-side auth is the default.
- **Synthetic Localities & Map Pins**: Map tiles render OpenFreeMap/CARTO OpenStreetMap geography (`MapLibre GL JS v5`) without API keys, while campus zones (`North`, `Central`, `South`) and donor/receiver coordinates remain synthetic demonstration data (`zones.py` / `static/map.js`), with no live GPS tracking.
- **Manual Partner Verification**: Organization profiles (`FSSAI` / `NGO registration`) are manually reviewed by a demo admin and are not validated against external government registries.
- **No Food-Safety Certification**: Checklists and window warnings record self-reported donor/receiver attestations and operational deadlines only; PlateRelay does not inspect or certify food quality.
- **Local Single-File SQLite Concurrency**: Designed for hackathon evaluation and moderate single-host traffic using SQLite transactions (`lock_version` + partial unique index), not geo-distributed multi-node queues.

## AI Tools & External Resources Disclosure

The following AI tools were used during the development of Plate Relay:

| AI Tool | Purpose |
|---|---|
| ChatGPT (OpenAI) | Brainstorming, technical guidance, debugging assistance and documentation support. |
| Google Stitch | UI design exploration and interface design inspiration. |
| Google Antigravity | AI-assisted development, code assistance and project workflow support. |
| Hermes | AI-assisted development and technical troubleshooting, where used. |

**Transparency:** AI tools were used to assist development and documentation (including backend modules `clock.py`, `audit.py`, `recovery.py`, `rules.py`, API tests, documentation, and frontend UI work). The project team is responsible for reviewing, understanding, testing and validating the final implementation.

### AI Tools & Development Assistance

Development assistance came from the tools in the table above: ChatGPT for planning, technical guidance and documentation; Google Stitch for UI/UX exploration and design generation where its output remains in the project; Google Antigravity for AI-assisted coding and development; and Hermes for AI-assisted coding and technical troubleshooting, where used. No other AI tool is claimed as used.

All AI-assisted code must be reviewed, understood and tested by the project team before it is considered validated. The team remains responsible for correctness, security and functionality.

### External Libraries, Frameworks & Assets
- **Python packages (`requirements.txt`):** Flask (`3.1.3`), Gunicorn (`27.0.1`), pytest (`9.2.0`), and Python standard library `sqlite3`.
- **Mapping & tiles:** **MapLibre GL JS v5** (`BSD-3-Clause`, zero API key) with **OpenFreeMap / OpenStreetMap / CARTO** Positron map tiles (and a Canvas 2D offline fallback).
- **Fonts:** Google Fonts (`Plus Jakarta Sans` & `JetBrains Mono`, with system fallbacks).

The team understands the submitted code and takes responsibility for its functionality and correctness.
