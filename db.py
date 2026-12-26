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
    if "checklist_accepted" not in columns:
        conn.execute("ALTER TABLE listings ADD COLUMN checklist_accepted INTEGER NOT NULL DEFAULT 0")
    conn.commit()
    conn.close()


def log_event(conn, type_, listing_id=None, actor_id=None, detail=None):
    conn.execute(
        "INSERT INTO events (listing_id, actor_id, type, detail, created_at) VALUES (?,?,?,?,?)",
        (listing_id, actor_id, type_, detail, iso(utcnow())),
    )
