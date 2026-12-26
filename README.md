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

Demo role switching uses the `X-User-Id` header. **This is not real
authentication.**

## Frontend

Open `/` (served by the same Flask app) for the public homepage:

- **Homepage** — hero, a self-contained CSS-3D cloche scene, live impact cards,
  how-it-works preview, safety notice and calls to action. The dashboard is at `/app`.
  Live counts come from `/api/users` and `/api/stats`; cards without a matching
  measurement are labelled `Demo figure`.

The dashboard at `/app` keeps the original functionality:

- **My listings** — role-scoped: canteens see all their listings with the agency that
  claimed or collected them; agencies see their claims with their own pickup code;
  admins see everything.
- **Available food** — live listings with a countdown and a Claim button for agencies
  (claims go through the same API).
- **Post a listing** — canteen form with a required 5-item safety checklist; every box
  must be ticked before posting.
- **Safety checklist** — the canonical items and the no-certification notice.

Sample data: a fresh DB gets 3 listings across the two approved canteens (set
`PLATERELAY_SAMPLES=0` to skip). See [docs/SAFETY_CHECKLIST.md](docs/SAFETY_CHECKLIST.md).

## Run
```
# If you ran an earlier version, delete the old platerelay.db first (schema changed).
# A fresh DB gets demo users and 3 sample listings (set PLATERELAY_SAMPLES=0 to skip).
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python seed.py                 # optional; the app also seeds an empty DB
.venv/bin/gunicorn "app:create_app()"    # http://127.0.0.1:8000
# or: .venv/bin/python app.py            # dev server on :5000
.venv/bin/python -m pytest               # tests
```

Open http://127.0.0.1:8000/ (gunicorn) or http://127.0.0.1:5000/ (dev server) for the
homepage, and append `/app` for the dashboard. Set `PLATERELAY_DB` to change the SQLite
file (default `platerelay.db`).
API reference: [docs/API.md](docs/API.md). The frontend lives in `static/`.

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

## AI assistance
AI coding tools helped write code, tests and docs.
