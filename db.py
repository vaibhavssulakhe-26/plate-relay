import sqlite3
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = Path(__file__).with_name("schema.sql")


def utcnow():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def connect(path):
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db(path):
    conn = connect(path)
    conn.executescript(SCHEMA.read_text())
    # Light migration for databases created before checklist_accepted existed.
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(listings)")}
    added = {
        "checklist_accepted": "INTEGER NOT NULL DEFAULT 0",
        "category": "TEXT NOT NULL DEFAULT 'cooked' CHECK (category IN ('cooked','uncooked'))",
        "pickup_start": "TEXT",
        "expires_at": "TEXT",
        "has_photo": "INTEGER NOT NULL DEFAULT 0",
    }
    for name, ddl in added.items():
        if name not in columns:
            conn.execute(f"ALTER TABLE listings ADD COLUMN {name} {ddl}")
    # Old rows: window opened when posted, hard expiry equals the deadline.
    conn.execute("UPDATE listings SET pickup_start = created_at WHERE pickup_start IS NULL")
    conn.execute("UPDATE listings SET expires_at = pickup_deadline WHERE expires_at IS NULL")
    conn.commit()
    conn.close()


def log_event(conn, type_, listing_id=None, actor_id=None, detail=None):
    conn.execute(
        "INSERT INTO events (listing_id, actor_id, type, detail, created_at) VALUES (?,?,?,?,?)",
        (listing_id, actor_id, type_, detail, iso(utcnow())),
    )
