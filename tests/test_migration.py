import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402

OLD_SCHEMA = """
CREATE TABLE users (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    role     TEXT NOT NULL CHECK (role IN ('canteen','agency','admin')),
    approved INTEGER NOT NULL DEFAULT 0,
    blocked  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE listings (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    canteen_id      INTEGER NOT NULL REFERENCES users(id),
    food_name       TEXT NOT NULL,
    quantity        TEXT NOT NULL,
    diet            TEXT NOT NULL CHECK (diet IN ('veg','non-veg')),
    allergens       TEXT NOT NULL DEFAULT '[]',
    prepared_at     TEXT NOT NULL,
    pickup_deadline TEXT NOT NULL,
    location        TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'available'
        CHECK (status IN ('available','claimed','collected','expired','cancelled')),
    created_at      TEXT NOT NULL
);

CREATE TABLE claims (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL REFERENCES listings(id),
    agency_id  INTEGER NOT NULL REFERENCES users(id),
    status     TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','collected','missed','cancelled')),
    pickup_code TEXT NOT NULL,
    reason     TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER REFERENCES listings(id),
    actor_id   INTEGER REFERENCES users(id),
    type       TEXT NOT NULL,
    detail     TEXT,
    created_at TEXT NOT NULL
);
"""


def test_legacy_db_gets_checklist_column_and_samples(tmp_path):
    path = str(tmp_path / "legacy.db")
    conn = sqlite3.connect(path)
    conn.executescript(OLD_SCHEMA)
    conn.executemany(
        "INSERT INTO users (name, role, approved, blocked) VALUES (?,?,?,?)",
        [("Admin", "admin", 1, 0), ("Canteen", "canteen", 1, 0), ("Agency", "agency", 1, 0)],
    )
    conn.commit()
    conn.close()

    client = create_app(path, samples=True).test_client()
    rows = client.get("/api/listings").get_json()
    assert len(rows) == 3
    assert all(row["checklist_accepted"] is True for row in rows)

    check = sqlite3.connect(path)
    columns = {row[1] for row in check.execute("PRAGMA table_info(listings)")}
    check.close()
    assert "checklist_accepted" in columns