"""Add demo users when the users table is empty, and sample listings when there are none."""
import json
import os
from datetime import timedelta

import db

DEMO_USERS = [
    ("Admin", "admin", 1, 0),
    ("Central Canteen", "canteen", 1, 0),
    ("North Hostel Canteen", "canteen", 1, 0),
    ("Unapproved Canteen", "canteen", 0, 0),
    ("Helping Hands NGO", "agency", 1, 0),
    ("City Food Bank", "agency", 1, 0),
]


def seed_profiles(conn):
    """Fake verified profiles (DEMO- numbers) for approved canteens/agencies lacking one."""
    rows = conn.execute(
        "SELECT id, name, role FROM users WHERE approved = 1 AND role IN ('canteen','agency') "
        "AND id NOT IN (SELECT user_id FROM profiles)").fetchall()
    for u in rows:
        kind = "FSSAI" if u["role"] == "canteen" else "NGO registration"
        number = "DEMO-%s-%04d" % ("FSSAI" if u["role"] == "canteen" else "NGO", u["id"])
        conn.execute(
            "INSERT INTO profiles (user_id, org_name, registration_type, registration_number, contact_person,"
            " address, status, updated_at) VALUES (?,?,?,?,?,?, 'verified', ?)",
            (u["id"], u["name"], kind, number, "Demo Contact", "1 Demo Street, Demo City", db.iso(db.utcnow())))
    conn.commit()


def seed(path):
    conn = db.connect(path)
    if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
        conn.executemany(
            "INSERT INTO users (name, role, approved, blocked) VALUES (?,?,?,?)", DEMO_USERS
        )
        conn.commit()
    seed_profiles(conn)
    conn.close()

SAMPLES = [
    ("Central Canteen", "Vegetable biryani", "20 plates", "veg", ["dairy"], 2, "Central Canteen, Gate 2"),
    ("Central Canteen", "Chicken curry and rice", "15 boxes", "non-veg", [], 4, "Central Canteen, Gate 2"),
    ("North Hostel Canteen", "Peanut chikki trays", "30 pieces", "veg", ["peanuts"], 6, "North Hostel Canteen, Gate 1"),
]


def seed_listings(path):
    """Add 3 sample listings across the approved canteens if the listings table is empty."""
    conn = db.connect(path)
    if conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0] != 0:
        conn.close()
        return
    canteens = {
        row["name"]: row["id"]
        for row in conn.execute(
            "SELECT id, name FROM users WHERE role='canteen' AND approved=1 AND blocked=0"
        )
    }
    if not canteens:
        conn.close()
        return
    now = db.utcnow()
    for canteen_name, name, qty, diet, allergens, hrs, loc in SAMPLES:
        canteen_id = canteens.get(canteen_name) or next(iter(canteens.values()))
        cur = conn.execute(
            "INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
            " pickup_deadline, location, checklist_accepted, status, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,1,'available',?)",
            (canteen_id, name, qty, diet, json.dumps(allergens), db.iso(now - timedelta(hours=1)),
             db.iso(now + timedelta(hours=hrs)), loc, db.iso(now)))
        db.log_event(conn, "listing_created", listing_id=cur.lastrowid, actor_id=canteen_id)
    conn.commit()
    conn.close()


if __name__ == "__main__":
    path = os.environ.get("PLATERELAY_DB", "platerelay.db")
    db.init_db(path)
    seed(path)
    seed_listings(path)
