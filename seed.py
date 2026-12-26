"""Add demo users when the users table is empty."""
import os

import db

DEMO_USERS = [
    ("Admin", "admin", 1, 0),
    ("Central Canteen", "canteen", 1, 0),
    ("North Hostel Canteen", "canteen", 1, 0),
    ("Unapproved Canteen", "canteen", 0, 0),
    ("Helping Hands NGO", "agency", 1, 0),
    ("City Food Bank", "agency", 1, 0),
]


def seed(path):
    conn = db.connect(path)
    if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
        conn.executemany(
            "INSERT INTO users (name, role, approved, blocked) VALUES (?,?,?,?)", DEMO_USERS
        )
        conn.commit()
    conn.close()


if __name__ == "__main__":
    path = os.environ.get("PLATERELAY_DB", "platerelay.db")
    db.init_db(path)
    seed(path)
