"""Demo user seeding, initial sample listings, and synthetic judge-demo scenarios."""
import json
import os
import secrets
from datetime import timedelta

import clock
import db

DEMO_USERS = [
    ("Admin", "admin", 1, 0),
    ("Central Canteen", "canteen", 1, 0),
    ("North Hostel Canteen", "canteen", 1, 0),
    ("Unapproved Canteen", "canteen", 0, 0),
    ("Helping Hands NGO", "agency", 1, 0),
    ("City Food Bank", "agency", 1, 0),
]

MOCK_DATA_NOTICE = (
    "Synthetic sample/mock data for hackathon demonstration only. "
    "PlateRelay does not certify food safety."
)

DEMO_PRESETS = (
    {
        "id": "all",
        "label": "All Demo Scenarios (Full Showcase)",
        "description": (
            "Loads active canteen surplus, a competing-agencies claim lock, "
            "a missed pickup past pickup_window_end, and an expired batch."
        ),
    },
    {
        "id": "active_surplus",
        "label": "Active Canteen Surplus",
        "description": "Two live sample batches (one open now, one opening in +15m).",
    },
    {
        "id": "competing_claims",
        "label": "Competing Agencies Claim Race",
        "description": "Sample batch claimed by Helping Hands NGO while City Food Bank is blocked by atomic lock.",
    },
    {
        "id": "missed_pickup",
        "label": "Missed Pickup (Past Window)",
        "description": "Sample batch claimed by an agency whose pickup was missed past pickup_window_end.",
    },
    {
        "id": "expired_batch",
        "label": "Expired Batch",
        "description": "Unclaimed sample batch past pickup_deadline and hard expiry, removed from live listings.",
    },
)

DEMO_PRESET_IDS = {p["id"] for p in DEMO_PRESETS}


def seed_profiles(conn):
    """Fake verified profiles (DEMO- numbers) for approved canteens/agencies lacking one."""
    rows = conn.execute(
        "SELECT id, name, role FROM users WHERE approved = 1 AND role IN ('canteen','agency') "
        "AND id NOT IN (SELECT user_id FROM profiles)"
    ).fetchall()
    now_iso = db.iso(db.utcnow(conn))
    for u in rows:
        kind = "FSSAI" if u["role"] == "canteen" else "NGO registration"
        number = "DEMO-%s-%04d" % ("FSSAI" if u["role"] == "canteen" else "NGO", u["id"])
        conn.execute(
            "INSERT INTO profiles (user_id, org_name, registration_type, registration_number, contact_person,"
            " address, status, updated_at) VALUES (?,?,?,?,?,?, 'verified', ?)",
            (u["id"], u["name"], kind, number, "Demo Contact", "1 Demo Street, Demo City", now_iso),
        )
    conn.commit()


def ensure_users_and_profiles(conn):
    """Ensure demo users and fake verified profiles exist on an open connection."""
    if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
        conn.executemany(
            "INSERT INTO users (name, role, approved, blocked) VALUES (?,?,?,?)", DEMO_USERS
        )
        conn.commit()
    seed_profiles(conn)


def seed(path):
    conn = db.connect(path)
    ensure_users_and_profiles(conn)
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
    now = db.utcnow(conn)
    for canteen_name, name, qty, diet, allergens, hrs, loc in SAMPLES:
        canteen_id = canteens.get(canteen_name) or next(iter(canteens.values()))
        deadline = now + timedelta(hours=hrs)
        cur = conn.execute(
            "INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
            " pickup_deadline, location, checklist_accepted, status, created_at, category, pickup_start,"
            " expires_at, is_sample) VALUES (?,?,?,?,?,?,?,?,1,'available',?,'cooked',?,?,1)",
            (canteen_id, name, qty, diet, json.dumps(allergens), db.iso(now - timedelta(hours=1)),
             db.iso(deadline), loc, db.iso(now), db.iso(now), db.iso(deadline)),
        )
        db.log_event(
            conn,
            "listing_created",
            listing_id=cur.lastrowid,
            actor_id=canteen_id,
            created_at=now,
            previous_status=None,
            new_status="OPEN",
            actor_role="canteen",
            actor_name=canteen_name,
            reason="Initial sample listing seeded (mock data)",
        )
    conn.commit()
    conn.close()


def _pick_actor(rows, preferred_name):
    for row in rows:
        if row["name"] == preferred_name:
            return row
    return rows[0] if rows else None


def _insert_sample_listing(conn, *, canteen_id, food_name, quantity, diet, allergens,
                           category, location, prepared_at, pickup_start,
                           pickup_deadline, expires_at, status, created_at,
                           recovery_status=None, last_recovery_reason=None):
    cur = conn.execute(
        "INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
        " pickup_deadline, location, checklist_accepted, status, created_at, category, pickup_start,"
        " expires_at, is_sample, recovery_status, last_recovery_reason) "
        "VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?,?,1,?,?)",
        (
            canteen_id,
            food_name,
            quantity,
            diet,
            json.dumps(allergens),
            db.iso(prepared_at),
            db.iso(pickup_deadline),
            location,
            status,
            db.iso(created_at),
            category,
            db.iso(pickup_start),
            db.iso(expires_at),
            recovery_status,
            last_recovery_reason,
        ),
    )
    return cur.lastrowid


def _insert_claim(conn, *, listing_id, agency_id, status, reason, created_at):
    code = f"{secrets.randbelow(10000):04d}"
    cur = conn.execute(
        "INSERT INTO claims (listing_id, agency_id, status, pickup_code, reason, created_at)"
        " VALUES (?,?,?,?,?,?)",
        (listing_id, agency_id, status, code, reason, db.iso(created_at)),
    )
    return cur.lastrowid


def _clear_sample_data(conn, clear_all=False):
    if clear_all:
        conn.execute("DELETE FROM listing_photos")
        conn.execute("DELETE FROM events")
        conn.execute("DELETE FROM claims")
        conn.execute("DELETE FROM listings")
        return
    sample_filter = "SELECT id FROM listings WHERE is_sample = 1"
    conn.execute(f"DELETE FROM listing_photos WHERE listing_id IN ({sample_filter})")
    conn.execute(f"DELETE FROM events WHERE listing_id IN ({sample_filter})")
    conn.execute(f"DELETE FROM claims WHERE listing_id IN ({sample_filter})")
    conn.execute("DELETE FROM listings WHERE is_sample = 1")


def seed_scenarios(conn_or_path, preset="all", reset_clock=True, clear_all=False):
    """Load synthetic demo presets tagged as sample/mock data.

    Accepts either an open sqlite3.Connection or a database file path.
    """
    if preset not in DEMO_PRESET_IDS:
        raise ValueError(f"Unknown preset '{preset}'")

    owns_conn = isinstance(conn_or_path, (str, os.PathLike))
    conn = db.connect(conn_or_path) if owns_conn else conn_or_path
    try:
        ensure_users_and_profiles(conn)
        if reset_clock:
            clock.reset(conn)

        _clear_sample_data(conn, clear_all=clear_all)

        canteens = conn.execute(
            "SELECT id, name FROM users WHERE role = 'canteen' AND approved = 1 AND blocked = 0 ORDER BY id"
        ).fetchall()
        agencies = conn.execute(
            "SELECT id, name FROM users WHERE role = 'agency' AND approved = 1 AND blocked = 0 ORDER BY id"
        ).fetchall()
        if not canteens or not agencies:
            raise RuntimeError("Approved canteen and agency accounts are required to seed scenarios")

        central = _pick_actor(canteens, "Central Canteen")
        north = _pick_actor(canteens, "North Hostel Canteen")
        agency1 = _pick_actor(agencies, "Helping Hands NGO")
        agency2 = next((a for a in agencies if a["id"] != agency1["id"]), agency1)

        now = db.utcnow(conn).replace(microsecond=0)
        selected = (
            {"active_surplus", "competing_claims", "missed_pickup", "expired_batch"}
            if preset == "all"
            else {preset}
        )

        created_listings = []
        claims_created = 0
        events_created = 0

        if "active_surplus" in selected:
            lid1 = _insert_sample_listing(
                conn,
                canteen_id=central["id"],
                food_name="[SAMPLE] Vegetable Biryani & Raita",
                quantity="25 plates",
                diet="veg",
                allergens=["dairy"],
                category="cooked",
                location="Central Canteen, Gate 2",
                prepared_at=now - timedelta(minutes=40),
                pickup_start=now - timedelta(minutes=10),
                pickup_deadline=now + timedelta(minutes=45),
                expires_at=now + timedelta(minutes=90),
                status="available",
                created_at=now - timedelta(minutes=15),
            )
            db.log_event(
                conn,
                "listing_created",
                listing_id=lid1,
                actor_id=central["id"],
                detail="Sample active canteen surplus (mock data)",
                created_at=now - timedelta(minutes=15),
                previous_status=None,
                new_status="OPEN",
                actor_role="canteen",
                actor_name=central["name"],
                reason="Sample active canteen surplus (mock data)",
            )
            events_created += 1
            created_listings.append(
                {
                    "scenario": "active_surplus",
                    "listing_id": lid1,
                    "food_name": "[SAMPLE] Vegetable Biryani & Raita",
                    "status": "available",
                    "is_sample": True,
                }
            )

            lid2 = _insert_sample_listing(
                conn,
                canteen_id=north["id"],
                food_name="[SAMPLE] Packaged Whole-Wheat Sandwiches",
                quantity="18 packs",
                diet="veg",
                allergens=["gluten"],
                category="uncooked",
                location="North Hostel Canteen, Gate 1",
                prepared_at=now - timedelta(minutes=20),
                pickup_start=now + timedelta(minutes=15),
                pickup_deadline=now + timedelta(hours=2),
                expires_at=now + timedelta(hours=3),
                status="available",
                created_at=now - timedelta(minutes=5),
            )
            db.log_event(
                conn,
                "listing_created",
                listing_id=lid2,
                actor_id=north["id"],
                detail="Sample surplus with upcoming pickup window (+15m)",
                created_at=now - timedelta(minutes=5),
                previous_status=None,
                new_status="OPEN",
                actor_role="canteen",
                actor_name=north["name"],
                reason="Sample surplus with upcoming pickup window (+15m)",
            )
            events_created += 1
            created_listings.append(
                {
                    "scenario": "active_surplus",
                    "listing_id": lid2,
                    "food_name": "[SAMPLE] Packaged Whole-Wheat Sandwiches",
                    "status": "available",
                    "is_sample": True,
                }
            )

        if "competing_claims" in selected:
            lid3 = _insert_sample_listing(
                conn,
                canteen_id=north["id"],
                food_name="[SAMPLE] Chickpea Rice Bowls (Competing Claims)",
                quantity="30 boxes",
                diet="veg",
                allergens=[],
                category="cooked",
                location="North Hostel Canteen, Counter B",
                prepared_at=now - timedelta(hours=1),
                pickup_start=now - timedelta(minutes=20),
                pickup_deadline=now + timedelta(minutes=75),
                expires_at=now + timedelta(hours=2),
                status="claimed",
                created_at=now - timedelta(minutes=20),
            )
            _insert_claim(
                conn,
                listing_id=lid3,
                agency_id=agency1["id"],
                status="active",
                reason=None,
                created_at=now - timedelta(minutes=10),
            )
            claims_created += 1
            db.log_event(
                conn,
                "listing_created",
                listing_id=lid3,
                actor_id=north["id"],
                detail="Sample competing-rescue batch (mock data)",
                created_at=now - timedelta(minutes=20),
                previous_status=None,
                new_status="OPEN",
                actor_role="canteen",
                actor_name=north["name"],
                reason="Sample competing-rescue batch (mock data)",
            )
            db.log_event(
                conn,
                "claimed",
                listing_id=lid3,
                actor_id=agency1["id"],
                detail=f"Sample claim won by {agency1['name']}",
                created_at=now - timedelta(minutes=10),
                previous_status="OPEN",
                new_status="CLAIMED",
                actor_role="agency",
                actor_name=agency1["name"],
                reason=f"Sample claim won by {agency1['name']}",
            )
            db.log_event(
                conn,
                "claim_conflict",
                listing_id=lid3,
                actor_id=agency2["id"],
                detail=(
                    f"Sample competing claim by {agency2['name']} blocked by atomic lock "
                    f"(held by {agency1['name']})"
                ),
                created_at=now - timedelta(minutes=9),
                previous_status="CLAIMED",
                new_status="CLAIMED",
                actor_role="agency",
                actor_name=agency2["name"],
                reason=(
                    f"Sample competing claim by {agency2['name']} blocked by atomic lock "
                    f"(held by {agency1['name']})"
                ),
            )
            events_created += 3
            created_listings.append(
                {
                    "scenario": "competing_claims",
                    "listing_id": lid3,
                    "food_name": "[SAMPLE] Chickpea Rice Bowls (Competing Claims)",
                    "status": "claimed",
                    "is_sample": True,
                }
            )

        if "missed_pickup" in selected:
            lid4 = _insert_sample_listing(
                conn,
                canteen_id=central["id"],
                food_name="[SAMPLE] Dal Makhani & Roti (Missed Pickup)",
                quantity="16 meals",
                diet="veg",
                allergens=["dairy"],
                category="cooked",
                location="Central Canteen, Side Ramp",
                prepared_at=now - timedelta(hours=3),
                pickup_start=now - timedelta(hours=2),
                pickup_deadline=now - timedelta(minutes=15),
                expires_at=now + timedelta(minutes=30),
                status="expired",
                created_at=now - timedelta(minutes=135),
                recovery_status="pending_recovery",
                last_recovery_reason="Sample no-show past pickup_window_end",
            )
            _insert_claim(
                conn,
                listing_id=lid4,
                agency_id=agency1["id"],
                status="missed",
                reason="Sample no-show past pickup_window_end",
                created_at=now - timedelta(minutes=105),
            )
            claims_created += 1
            db.log_event(
                conn,
                "listing_created",
                listing_id=lid4,
                actor_id=central["id"],
                detail="Sample missed-pickup scenario (mock data)",
                created_at=now - timedelta(minutes=135),
                previous_status=None,
                new_status="OPEN",
                actor_role="canteen",
                actor_name=central["name"],
                reason="Sample missed-pickup scenario (mock data)",
            )
            db.log_event(
                conn,
                "claimed",
                listing_id=lid4,
                actor_id=agency1["id"],
                detail=f"Sample claim by {agency1['name']}",
                created_at=now - timedelta(minutes=105),
                previous_status="OPEN",
                new_status="CLAIMED",
                actor_role="agency",
                actor_name=agency1["name"],
                reason=f"Sample claim by {agency1['name']}",
            )
            db.log_event(
                conn,
                "missed",
                listing_id=lid4,
                actor_id=central["id"],
                detail="Sample missed pickup past pickup_window_end; listing expired",
                created_at=now - timedelta(minutes=15),
                previous_status="CLAIMED",
                new_status="EXPIRED",
                actor_role="canteen",
                actor_name=central["name"],
                reason="Sample missed pickup past pickup_window_end; listing expired",
            )
            db.log_event(
                conn,
                "listing_expired",
                listing_id=lid4,
                actor_id=None,
                detail="was claimed (sample missed past pickup_window_end)",
                created_at=now - timedelta(minutes=15),
                previous_status="CLAIMED",
                new_status="EXPIRED",
                actor_role="system",
                actor_name="Expiry Engine",
                reason="Sample missed pickup past pickup_window_end",
            )
            events_created += 4
            created_listings.append(
                {
                    "scenario": "missed_pickup",
                    "listing_id": lid4,
                    "food_name": "[SAMPLE] Dal Makhani & Roti (Missed Pickup)",
                    "status": "expired",
                    "is_sample": True,
                }
            )

        if "expired_batch" in selected:
            lid5 = _insert_sample_listing(
                conn,
                canteen_id=north["id"],
                food_name="[SAMPLE] Samosa & Chutney Trays (Expired Batch)",
                quantity="40 pieces",
                diet="veg",
                allergens=["gluten"],
                category="cooked",
                location="North Hostel Canteen, Annex",
                prepared_at=now - timedelta(hours=4),
                pickup_start=now - timedelta(hours=3),
                pickup_deadline=now - timedelta(minutes=45),
                expires_at=now - timedelta(minutes=15),
                status="expired",
                created_at=now - timedelta(minutes=195),
            )
            db.log_event(
                conn,
                "listing_created",
                listing_id=lid5,
                actor_id=north["id"],
                detail="Sample expired batch (mock data)",
                created_at=now - timedelta(minutes=195),
                previous_status=None,
                new_status="OPEN",
                actor_role="canteen",
                actor_name=north["name"],
                reason="Sample expired batch (mock data)",
            )
            db.log_event(
                conn,
                "listing_expired",
                listing_id=lid5,
                actor_id=None,
                detail="was available (sample expired batch)",
                created_at=now - timedelta(minutes=45),
                previous_status="OPEN",
                new_status="EXPIRED",
                actor_role="system",
                actor_name="Expiry Engine",
                reason="Sample batch expired past pickup_deadline",
            )
            events_created += 2
            created_listings.append(
                {
                    "scenario": "expired_batch",
                    "listing_id": lid5,
                    "food_name": "[SAMPLE] Samosa & Chutney Trays (Expired Batch)",
                    "status": "expired",
                    "is_sample": True,
                }
            )

        conn.commit()
        return {
            "preset": preset,
            "is_sample_data": True,
            "mock_data_notice": MOCK_DATA_NOTICE,
            "seeded_at": db.iso(now),
            "clock": clock.get_state(conn),
            "created_listings": created_listings,
            "summary": {
                "listings_created": len(created_listings),
                "claims_created": claims_created,
                "events_created": events_created,
            },
        }
    finally:
        if owns_conn:
            conn.close()


if __name__ == "__main__":
    path = os.environ.get("PLATERELAY_DB", "platerelay.db")
    db.init_db(path)
    seed(path)
    seed_listings(path)
