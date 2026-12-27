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
    # Foreign keys are per-connection in SQLite, so they must be set on every
    # connection (including the short-lived ones simulate-race opens itself).
    conn.execute("PRAGMA foreign_keys = ON")
    # Wait for a competing writer instead of failing at once with "database is
    # locked"; the per-request expiry scan is the most frequent writer.
    conn.execute("PRAGMA busy_timeout = 10000")
    # WAL allows concurrent readers while a writer writes. NORMAL avoids a
    # full sync per commit and is safe with WAL. Only apply it when this
    # connection is actually in WAL mode (init_db enables it).
    mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
    if mode and mode.lower() == "wal":
        conn.execute("PRAGMA synchronous = NORMAL")
    return conn


USER_COLUMNS = ("id", "name", "role", "approved", "blocked", "zone", "email", "password_hash")


def _allow_individual_role(conn):
    """Rebuild the users table once so its role CHECK also allows 'individual'.

    SQLite cannot alter a CHECK constraint, so this follows SQLite's documented
    table-rebuild procedure: foreign keys off, copy rows (ids kept), swap tables,
    verify foreign keys, all inside one transaction. Runs only on older databases.
    """
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").fetchone()
    if row is None or "'individual'" in row["sql"]:
        return
    existing = {r["name"] for r in conn.execute("PRAGMA table_info(users)")}
    cols = ", ".join(c for c in USER_COLUMNS if c in existing)
    conn.commit()
    conn.execute("PRAGMA foreign_keys = OFF")
    conn.execute("PRAGMA legacy_alter_table = ON")  # do not re-parse triggers mid-swap
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "CREATE TABLE users_new ("
            " id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " name TEXT NOT NULL,"
            " role TEXT NOT NULL CHECK (role IN ('canteen','agency','admin','individual')),"
            " approved INTEGER NOT NULL DEFAULT 0,"
            " blocked INTEGER NOT NULL DEFAULT 0,"
            " zone TEXT, email TEXT, password_hash TEXT)")
        conn.execute(f"INSERT INTO users_new ({cols}) SELECT {cols} FROM users")
        conn.execute("DROP TABLE users")
        conn.execute("ALTER TABLE users_new RENAME TO users")
        broken = conn.execute("PRAGMA foreign_key_check").fetchall()
        if broken:
            raise RuntimeError(f"users rebuild would break {len(broken)} foreign key(s)")
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.execute("PRAGMA legacy_alter_table = OFF")
        conn.execute("PRAGMA foreign_keys = ON")


def init_db(path):
    conn = connect(path)
    # WAL is persistent in the database file. Enable it before any DDL/DML so
    # this connection is not inside a transaction when the mode changes. If the
    # filesystem does not support it (e.g. some network mounts), SQLite keeps
    # the current journal mode and startup continues.
    try:
        conn.execute("PRAGMA journal_mode = WAL")
    except sqlite3.OperationalError:
        pass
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
        "photo_source": "TEXT",
        "photo_lat": "REAL",
        "photo_lng": "REAL",
        "photo_accuracy_m": "REAL",
        "photo_captured_at": "TEXT",
        # Donor opt-in for individual claims. Additive, defaults to off for every existing listing.
        "allow_individual_claims": "INTEGER NOT NULL DEFAULT 0",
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
    # Authentication columns: additive only. Existing/demo users keep NULL
    # email/password_hash and remain usable through the explicit demo mode.
    user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)")}
    if "email" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
    if "password_hash" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN password_hash TEXT")
    _allow_individual_role(conn)
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email COLLATE NOCASE)")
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
