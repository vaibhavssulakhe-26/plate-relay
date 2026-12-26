import sqlite3
from pathlib import Path

import audit
import clock
import zones

SCHEMA = Path(__file__).with_name("schema.sql")


def utcnow(conn=None):
    return clock.now(conn)


def iso(dt):
    return clock.iso(dt)


def connect(path):
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db(path):
    conn = connect(path)
    conn.executescript(SCHEMA.read_text())
    # Light migration for databases created before newer columns existed.
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(listings)")}
    added = {
        "checklist_accepted": "INTEGER NOT NULL DEFAULT 0",
        "category": "TEXT NOT NULL DEFAULT 'cooked' CHECK (category IN ('cooked','uncooked'))",
        "pickup_start": "TEXT",
        "expires_at": "TEXT",
        "has_photo": "INTEGER NOT NULL DEFAULT 0",
        "is_sample": "INTEGER NOT NULL DEFAULT 0",
        "relist_count": "INTEGER NOT NULL DEFAULT 0",
        "recovery_status": "TEXT",
        "last_recovery_reason": "TEXT",
        "zone": "TEXT",
        "flagged_unsafe": "INTEGER NOT NULL DEFAULT 0",
        "unsafe_reason": "TEXT",
        "flagged_at": "TEXT",
        "flagged_by": "INTEGER",
        "lock_version": "INTEGER NOT NULL DEFAULT 1",
    }
    for name, ddl in added.items():
        if name not in columns:
            conn.execute(f"ALTER TABLE listings ADD COLUMN {name} {ddl}")
    event_columns = {row["name"] for row in conn.execute("PRAGMA table_info(events)")}
    event_added = {
        "previous_status": "TEXT",
        "new_status": "TEXT",
        "actor_role": "TEXT",
        "actor_name": "TEXT",
        "reason": "TEXT",
        "seq": "INTEGER",
        "prev_hash": "TEXT",
        "entry_hash": "TEXT",
    }
    for name, ddl in event_added.items():
        if name not in event_columns:
            conn.execute(f"ALTER TABLE events ADD COLUMN {name} {ddl}")
    # Old rows: window opened when posted, hard expiry equals the deadline.
    conn.execute("UPDATE listings SET pickup_start = created_at WHERE pickup_start IS NULL")
    conn.execute("UPDATE listings SET expires_at = pickup_deadline WHERE expires_at IS NULL")
    # Zones (mock localities): users first, then listings inherit their canteen's zone.
    if "checklist_accepted_at" not in {row["name"] for row in conn.execute("PRAGMA table_info(claims)")}:
        conn.execute("ALTER TABLE claims ADD COLUMN checklist_accepted_at TEXT")
    if "zone" not in {row["name"] for row in conn.execute("PRAGMA table_info(users)")}:
        conn.execute("ALTER TABLE users ADD COLUMN zone TEXT")
    backfill_zones(conn)
    # Any later insert without a zone (seed presets, old code paths) gets the canteen's zone.
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS listings_default_zone AFTER INSERT ON listings WHEN NEW.zone IS NULL "
        "BEGIN UPDATE listings SET zone = (SELECT zone FROM users WHERE id = NEW.canteen_id) "
        "WHERE id = NEW.id; END")
    clock.ensure_row(conn)
    conn.commit()
    conn.close()


def backfill_zones(conn):
    """Give zone-less canteens/agencies a mock zone, and zone-less listings their canteen's zone."""
    for name, zone in zones.DEMO_USER_ZONES.items():
        conn.execute("UPDATE users SET zone = ? WHERE zone IS NULL AND name = ?", (zone, name))
    conn.execute("UPDATE users SET zone = ? WHERE zone IS NULL AND role IN ('canteen','agency')",
                 (zones.DEFAULT_ZONE,))
    conn.execute("UPDATE listings SET zone = (SELECT u.zone FROM users u WHERE u.id = listings.canteen_id) "
                 "WHERE zone IS NULL")


def log_event(
    conn,
    type_,
    listing_id=None,
    actor_id=None,
    detail=None,
    created_at=None,
    previous_status=None,
    new_status=None,
    actor_role=None,
    actor_name=None,
    reason=None,
):
    return audit.append_event(
        conn,
        type_,
        listing_id=listing_id,
        actor_id=actor_id,
        detail=detail,
        created_at=created_at,
        previous_status=previous_status,
        new_status=new_status,
        actor_role=actor_role,
        actor_name=actor_name,
        reason=reason,
    )
