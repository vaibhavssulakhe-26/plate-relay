# PlateRelay

**Problem ID:** HLT-WM-06

**Title:** Surplus food relay between canteens and verified agencies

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

**Current status:** users, listing creation and listing view with expiry are
implemented. Claiming, reopening missed pickups, and admin actions are not yet.

Demo role switching uses the `X-User-Id` header. **This is not real
authentication.**

## Run
```
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python seed.py                 # optional; the app also seeds an empty DB
.venv/bin/gunicorn "app:create_app()"    # http://127.0.0.1:8000
# or: .venv/bin/python app.py            # dev server on :5000
.venv/bin/python -m pytest               # tests
```
Set `PLATERELAY_DB` to change the SQLite file (default `platerelay.db`).
API reference: [docs/API.md](docs/API.md). The frontend lives in `static/`.

## AI assistance
AI coding tools (Claude Code) were used to help write the backend code, tests
and documentation. Output should be reviewed by the team before submission.
