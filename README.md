# Plate Relay

**Surplus food rescued before closing time.**

Plate Relay is a Flask web app for canteen surplus-food redistribution. A canteen lists
cooked food with a pickup window and a hard expiry; an approved NGO or agency claims it,
collects it with a 4-digit handover code, and the handover is recorded in an auditable,
hash-chained trail. Only one active claim is allowed per listing, missed pickups reopen or
expire the listing, and the app never claims to certify food safety.

**Live website:** this repository contains no public deployment URL. Run it locally at
`http://127.0.0.1:8000` (gunicorn) or `http://127.0.0.1:5000` (development server), or
deploy it to Render with the included `Procfile`.

---

## Screenshots

### Homepage — animated introduction

The scroll-driven story page for Plate Relay, ending in the **Open App** entry point into
the Map Hub dashboard.

![Plate Relay homepage](screenshots/home.png)

### About / Our Team

The project's mission and the team behind Plate Relay.

![Plate Relay About and Our Team](screenshots/about.png)

### Map Hub dashboard

The Map Hub: interactive map with donor and receiver markers, priority dispatch, open
demand, and the surplus listings available for rescue.

![Plate Relay Map Hub dashboard](screenshots/map.png)

### How It Works

The How It Works section explaining the listing, claim, pickup, and recovery flow.

![Plate Relay How It Works](screenshots/howitworks.png)

---

## The problem

Canteens cook surplus food that would otherwise be thrown away before closing time. The
food is safe to move, but the practical steps are awkward: someone has to post what is
available and when it must be picked up, an organisation has to claim it before someone
else does, and a missed pickup needs a clear rule for what happens next. Without those
rules, the same batch gets claimed twice, sits past its deadline, or is simply discarded.

## The solution

Plate Relay turns that process into a small, auditable state machine:

- A canteen posts a batch with food, quantity, diet, allergens, preparation time, a pickup
  window, and a hard expiry. Listings that reach their deadline are marked `expired`
  before any read, so only live food is shown, earliest deadline first.
- An approved agency claims a listing with a conditional update and a partial unique index,
  so exactly one agency wins. The winner receives a 4-digit pickup code.
- The canteen confirms collection with that code. A missed pickup reopens the listing (or
  expires it past the deadline), and the agency that no-showed cannot claim it again.
- Agencies may release a claim with a reason; canteens may cancel unclaimed listings.
- Admins approve, block, and unblock users (never themselves) and verify organisation
  profiles before protected actions are allowed.
- Every state transition is appended to a hash-chained audit log, and completed pickups
  produce a printable handover receipt.

The app is deliberately explicit about its limits: it coordinates handovers and records
attestations, it does not inspect, test, or certify food.

---

## Features

### Listings and rescue board

- Listing fields: food/category (cooked or uncooked), quantity, veg/non-veg, allergens,
  preparation time, pickup start/deadline, hard expiry, zone, optional photo.
- Optional photo: JPEG or PNG, data URL, max 200 KB, signature and size checked, stored in
  SQLite and served at `GET /api/listings/<id>/photo`.
- Filterable rescue board by category, diet, zone/region, receiver-demand match, status,
  and safety badge, with claim-conflict modals offering nearby alternatives.
- Per-listing inspector with lock version, concurrency simulation, the pre-pickup acceptance
  checklist, donor handover/unsafe flags, recovery checks, and an audit timeline.

### Claims, codes, and collection

- One active claim per listing, enforced by a partial unique index plus an optimistic
  `lock_version` and a conditional `UPDATE`.
- A 4-digit pickup code issued on claim and confirmed by the canteen at collection.
- Claim release with a reason; canteen cancellation of unclaimed listings.
- `409` conflict responses with structured state and nearest-zone alternatives.
- A live two-agency race simulator (`POST /api/listings/<id>/simulate-race`) to demonstrate
  the atomic lock.

### Expiry, recovery, and safety

- Listings expire at `pickup_deadline` / `expires_at` before reads; claiming is locked after
  the deadline.
- Missed pickups are detected from the active or simulated clock and surfaced in the
  no-show recovery view. Donors or admins can relist as open (up to 3 times, keeping the
  no-show agency blocked) when enough safe window remains, or mark expired.
- Donors/admins can flag a batch unsafe or spoiled, which removes it, cancels active claims,
  and appends `REMOVED` audit transitions.
- Every listing carries a `safety_badge` (`not_verified` or null) and safety reasons computed
  at read time. A listing is unverified when the canteen has no verified profile or the
  listing has no accepted checklist. The app never labels food "safe".

### Accounts and roles

- Roles: `canteen`, `agency`, `admin`, and `individual` (volunteers who offer help).
- Canteen/NGO self-registration starts pending; an admin approves accounts and verifies
  profiles before claims are allowed.
- Passwords are Werkzeug-hashed. Sessions are opaque tokens stored hashed server-side, with
  `HttpOnly`, `Secure`, and `SameSite=Lax` cookies, CSRF tokens, and login rate limiting
  with temporary lockout.
- Admin accounts are created only by `flask --app app create-admin`; public registration
  cannot create an admin.
- Authorization is server-side for every route; `X-User-Id` switching exists only in opt-in
  demo mode (`PLATERELAY_DEMO_AUTH=1`) and is ignored in production.

### Audit trail and handover receipts

- Append-only `events` table protected by `BEFORE UPDATE` / `BEFORE DELETE` triggers, with
  `seq`, `prev_hash`, and `entry_hash` for SHA-256 chain verification.
- Audit filtering, integrity check, and JSON/plain-text/printable export.
- Handover receipts for completed pickups containing batch details, donor/receiver labels,
  checklist confirmation, handover code, timestamps, and an explicit non-certification notice.

### Map Hub and simulation

- MapLibre GL JS v5 with OpenFreeMap/OpenStreetMap Positron tiles (no API key) and a Canvas 2D
  offline fallback; globe, map, and 3D views; donor/receiver beacons; relay arcs; floating
  HUD cards; skip/replay intro.
- Shared simulated clock (`+15m`, `+1h`, jump to expiry, reset) synchronized across routes,
  plus demo scenario presets clearly tagged `[SAMPLE]` synthetic data.

---

## Technology

| Layer | Choice |
|---|---|
| Backend | Python 3.14+, Flask 3.1.3, Gunicorn 27.0.1 |
| Database | SQLite via the standard-library `sqlite3` module (no ORM, no database server) |
| Frontend | Vanilla HTML, CSS, and JavaScript; server-rendered shells plus JSON API |
| Mapping | MapLibre GL JS v5 (BSD-3-Clause) with OpenFreeMap/OSM tiles and Canvas 2D fallback |
| Fonts | Google Fonts (Plus Jakarta Sans, JetBrains Mono) with system fallbacks |
| Tests | pytest 9.2.0 |
| Deploy | Render (`Procfile`) |

### Firebase / database integration

Plate Relay does **not** use Firebase or any hosted NoSQL/backend service. Persistence is a
single local SQLite file (`platerelay.db` by default) created and migrated from
[`schema.sql`](schema.sql) by [`db.py`](db.py). There is no Firebase project, SDK, Auth,
Firestore, or Storage integration in this repository, and none is required to run the app.

The database layer provides:

- `db.connect()` per request via Flask `g`, with `PRAGMA foreign_keys = ON`,
  `PRAGMA busy_timeout = 10000`, and `synchronous = NORMAL` in WAL mode.
- One connection per request, closed in a `teardown_appcontext` hook, so connections are not
  shared across requests or threads.
- Additive startup migrations (`ALTER TABLE ... ADD COLUMN`, backfills) that preserve existing
  rows; older databases are migrated in place and the file is never deleted by the app.
- WAL mode for readers during writes, with a single-writer model and a documented backup path.

---

## Project structure

```
app.py                 Application factory, routes, auth, listing/claim/recovery logic
db.py                  Connection handling, schema init, additive migrations
schema.sql             Full SQLite schema, indexes, triggers
rules.py               Expiry, claim, and state-transition rules
recovery.py            Missed-pickup and relist/expire recovery logic
clock.py               Simulated clock service
audit.py               Append-only audit log, SHA-256 chain, receipts, export
seed.py                Demo users and sample listings
auth.py                Authentication helpers
zones.py               Zone definitions
static/                Frontend: home.html, dashboard.html, index.html, get-started.html,
                       app.js, map.js, scene.js, home.js, styles.css, home.css
templates/             Jinja templates (including the about/impact/how-it-works stubs)
docs/API.md            HTTP API reference
docs/DEMO_SCRIPT.md    Walkthrough script
docs/SAFETY_CHECKLIST.md  Safety checklist and non-certification statement
docs/TEST_REPORT.md    Test matrix and results
tests/                 pytest suite (21 test modules)
screenshots/           README images (home, about, map, howitworks)
```

---

## Getting started

Requirements: Python 3 (developed and tested on 3.14/3.15) and pip.

```bash
git clone https://github.com/vaibhavssulakhe-26/plate-relay.git
cd plate-relay

python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# Optional: seed demo users and 3 sample listings. A fresh database is also seeded
# automatically; set PLATERELAY_SAMPLES=0 to skip sample data.
.venv/bin/python seed.py

# Production-style server on :8000
.venv/bin/gunicorn "app:create_app()"

# Or the development server on :5000
.venv/bin/python app.py
```

Open `http://127.0.0.1:8000/` (or `:5000` for the dev server). Use **Open App** to reach the
Map Hub at `/app`, or jump to `/batches`, `/donor`, `/receiver`, `/audit`, or
`/batches/<id>`.

Provision the first admin (never via public registration):

```bash
.venv/bin/flask --app app create-admin --email admin@example.com --name "Site Admin"
```

Run the test suite:

```bash
.venv/bin/python -m pytest
```

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PLATERELAY_DB` | `./platerelay.db` | SQLite file path |
| `PLATERELAY_ENV` | unset | Set `production` to force real auth (demo switching off) |
| `PLATERELAY_DEMO_AUTH` | `0` | Opt-in legacy `X-User-Id` switcher for walkthroughs |
| `PLATERELAY_COOKIE_SECURE` | on in production | Force Secure cookies |
| `PLATERELAY_ADMIN_EMAIL` / `PLATERELAY_ADMIN_PASSWORD` | — | Admin provisioning via `create-admin` |
| `PLATERELAY_SAMPLES` | on | Set `0` to skip sample listings on a fresh database |
| `PLATERELAY_DEBUG` | off | Local development only; not for production |

### Deployment (Render)

- Start command: `gunicorn "app:create_app()" --workers 2 --threads 4 --timeout 60`
  (see `Procfile`).
- Set `PLATERELAY_ENV=production`. `PLATERELAY_COOKIE_SECURE` defaults on in production.
- Set `PLATERELAY_DB` to a path on a persistent disk (for example `/data/platerelay.db`).
  Render's default filesystem is ephemeral: without an attached disk the SQLite file is
  lost on redeploy or restart. Attach a persistent disk (or use a managed database) before
  go-live; this repository does not configure one.
- Create the admin with `flask --app app create-admin` after the first deploy; do not enable
  public admin registration.

---

## Database schema

SQLite, one file, standard library only. Full DDL lives in [`schema.sql`](schema.sql).

| Table | Purpose |
|---|---|
| `users` | Actors: `id`, `role` (`canteen`/`agency`/`admin`/`individual`), `approved`, `blocked`, `zone`, credentials. |
| `listings` | Surplus batches: canteen FK, category, quantity, diet, allergens, pickup window, hard expiry, `lock_version`, safety/flag columns, `relist_count`, `recovery_status`. |
| `claims` | Agency claims: listing/agency FKs, status, 4-digit `pickup_code`, checklist timestamp, release reason. Partial unique index allows one `active` claim per listing. |
| `events` | Append-only audit log: actor/listing (no FK on listing), `seq`, `prev_hash`, `entry_hash`, protected by triggers. |
| `profiles` | One verification profile per canteen/agency: org details, status, rejection reason. |
| `listing_photos` | Optional photo bytes per listing: `mime`, `data` BLOB (max 200 KB). |
| `sim_clock` | Singleton simulated clock (`id = 1`), enabled flag, simulated time, updated timestamp. |
| `demand_requests` | NGO demand tags: quantity/unit/diet/zone/needed-by/status. |
| `volunteer_offers` | Individual/actor help offers, optionally tied to a listing, with open/withdrawn status. |
| `sessions` | Server-side auth sessions: hashed token, CSRF token, expiry, revocation. |
| `auth_throttles` | Login rate-limit counters and temporary lockouts. |

Key indexes: `idx_listings_status_deadline`, the partial `idx_one_active_claim`,
`idx_demand_open`, `idx_volunteer_user`, `idx_volunteer_listing`, `idx_claims_agency_status`,
`idx_events_listing`, and `idx_listings_canteen_status`.

### Initialization and migrations

On startup, `create_app()` calls `db.init_db(path)`:

1. Enables WAL (persisted in the file; falls back gracefully if unsupported).
2. Executes `schema.sql` with `IF NOT EXISTS`, creating tables, indexes, and triggers.
3. Adds columns older databases lack, then backfills `pickup_start`, `expires_at`, and `zone`.
4. Ensures the `sim_clock` singleton exists.

Migrations are additive and preserve rows; the app never deletes `platerelay.db` to fix the
schema. Move the old file aside first if you want a truly fresh start. The database file is
gitignored (`*.db`).

### Backup and operational notes

- Back up with the app stopped or via SQLite's backup API; keep `-wal`/`-shm` sidecars with
  the database file.
- WAL is not supported on all network filesystems; keep the database on local disk.
- Single SQLite writer: use modest worker/process counts and one writer for the default setup.

---

## Safety, verification, and limitations

- **No food-safety certification.** Checklists and window warnings record self-reported
  attestations and operational deadlines only. The app does not inspect or certify food
  quality, and every page states that Plate Relay does not certify food safety.
- **Manual verification.** Organisation profiles (FSSAI / NGO registration details) are
  reviewed manually by a demo administrator; they are not checked against official
  registries. Changing profile details resets it to pending.
- **Synthetic localities and map pins.** Map tiles use real OpenStreetMap geography, but
  campus zones and donor/receiver coordinates are synthetic demonstration data, with no live
  GPS tracking.
- **Local single-file SQLite concurrency.** Designed for hackathon evaluation and moderate
  single-host traffic using transactions and a partial unique index, not geo-distributed
  multi-node queues.
- **Placeholder pages.** `/about`, `/impact`, and `/how-it-works` currently return a
  "Page in progress" stub; the About/Our Team and How It Works content lives on the
  animated homepage (`/` and `/story`).
- **Demo identity switching is opt-in.** `PLATERELAY_DEMO_AUTH=1` restores the legacy
  `X-User-Id` switcher; production forces real auth even if the flag is set.

---

## Documentation

- [API reference](docs/API.md) — endpoints, roles, payloads, and error codes.
- [Demo script](docs/DEMO_SCRIPT.md) — guided walkthrough.
- [Safety checklist](docs/SAFETY_CHECKLIST.md) — checklist and non-certification statement.
- [Test report](docs/TEST_REPORT.md) — test matrix and results.

---

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Vaibhav Shyamsundar Sulakhe.

---

## Development tools

AI assistance was used for planning, coding help, debugging, and documentation (including
ChatGPT, Google Stitch, Google Antigravity, and Hermes where used). All AI-assisted code was
reviewed, understood, and tested by the project team, who remain responsible for correctness,
security, and functionality. No other AI tool is claimed.