import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import recovery  # noqa: E402
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, CANTEEN2, act, make  # noqa: E402
from test_migration import OLD_SCHEMA  # noqa: E402


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "rec.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(uid):
    return {"X-User-Id": str(uid)}


def create_buffered_batch(c, base, *, deadline_mins=30, expiry_mins=120, uid=CANTEEN):
    r = c.post("/api/listings", headers=H(uid), json={
        "food_name": "Buffered Khichdi",
        "quantity": "25 bowls",
        "diet": "veg",
        "allergens": [],
        "prepared_at": (base - timedelta(minutes=15)).isoformat(),
        "pickup_start": base.isoformat(),
        "pickup_deadline": (base + timedelta(minutes=deadline_mins)).isoformat(),
        "expires_at": (base + timedelta(minutes=expiry_mins)).isoformat(),
        "location": "Central Canteen, Gate 2",
        "checklist_accepted": True,
    })
    assert r.status_code == 201
    return r.get_json()["id"]


def test_detect_overdue_claim_with_sim_clock_and_relist_as_open(env):
    _, c, _ = env
    base = datetime(2026, 12, 27, 10, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})
    lid = create_buffered_batch(c, base, deadline_mins=30, expiry_mins=120)

    # AG1 claims and never picks up
    act(c, lid, "claim", AG1)

    # Advance simulated clock past pickup_window_end (10:30) to 10:45 -> 75m buffer left before 12:00
    c.post("/api/clock/advance", json={"minutes": 45})

    q = c.get("/api/recovery", headers=H(CANTEEN)).get_json()
    assert q["min_buffer_minutes"] == recovery.MIN_RECOVERY_BUFFER_MINUTES
    assert len(q["pending"]) == 1
    item = q["pending"][0]
    assert item["listing_id"] == lid
    assert item["status"] == "expired"
    assert item["recovery_status"] == "pending_recovery"
    assert item["remaining_buffer_minutes"] == 75
    assert item["can_relist"] is True
    assert item["recommended_action"] == "relist"
    assert item["relist_count"] == 0
    assert item["missed_claim"]["agency_id"] == AG1

    # Relist as OPEN with custom deadline + reason
    new_dl = (base + timedelta(minutes=105)).isoformat()
    rec = c.post(f"/api/listings/{lid}/recover", headers=H(CANTEEN), json={
        "action": "relist",
        "reason": "AG1 delayed; 75m buffer still available",
        "new_pickup_deadline": new_dl,
    })
    assert rec.status_code == 200
    rj = rec.get_json()
    assert rj["status"] == "available"
    assert rj["audit_status"] == "OPEN"
    assert rj["relist_count"] == 1
    assert rj["recovery_status"] == "relisted"

    # Batch is back on live listings; AG1 remains barred, AG2 can claim & pick up cleanly
    live = c.get("/api/listings").get_json()
    assert len(live) == 1 and live[0]["id"] == lid and live[0]["relist_count"] == 1
    assert act(c, lid, "claim", AG1).status_code == 409
    code2 = act(c, lid, "claim", AG2).get_json()["pickup_code"]
    assert act(c, lid, "pickup", CANTEEN, code=code2).status_code == 200

    # Handover receipt succeeds and audit trail records the relist transition
    assert c.get(f"/api/listings/{lid}/receipt", headers=H(AG2)).status_code == 200
    evs = list(reversed(c.get(f"/api/audit?listing_id={lid}", headers=H(ADMIN)).get_json()["events"]))
    assert [(e["type"], e["previous_status"], e["new_status"]) for e in evs] == [
        ("listing_created", None, "OPEN"),
        ("claimed", "OPEN", "CLAIMED"),
        ("listing_expired", "CLAIMED", "EXPIRED"),
        ("relisted", "EXPIRED", "OPEN"),
        ("claimed", "OPEN", "CLAIMED"),
        ("collected", "CLAIMED", "PICKED_UP"),
    ]
    assert "Relist #1: AG1 delayed; 75m buffer still available" in evs[3]["reason"]


def test_unsafe_no_buffer_blocks_relist_and_marks_expired(env):
    _, c, _ = env
    base = datetime(2026, 12, 27, 10, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})
    lid = create_buffered_batch(c, base, deadline_mins=30, expiry_mins=50)
    act(c, lid, "claim", AG1)

    # Advance 40m -> 10m left before expires_at (< 15m minimum buffer)
    c.post("/api/clock/advance", json={"minutes": 40})

    q = c.get("/api/recovery", headers=H(CANTEEN)).get_json()
    assert len(q["pending"]) == 1
    item = q["pending"][0]
    assert item["remaining_buffer_minutes"] == 10
    assert item["can_relist"] is False
    assert item["recommended_action"] == "expire"

    # Relisting must be rejected with 409
    bad = c.post(f"/api/listings/{lid}/recover", headers=H(CANTEEN), json={"action": "relist"})
    assert bad.status_code == 409 and "buffer" in bad.get_json()["error"].lower()

    # Marking EXPIRED succeeds and appends to audit log
    ok = c.post(f"/api/listings/{lid}/recover", headers=H(ADMIN), json={
        "action": "expire",
        "reason": "Only 10m left before hard expiry",
    })
    assert ok.status_code == 200
    oj = ok.get_json()
    assert oj["status"] == "expired"
    assert oj["audit_status"] == "EXPIRED"
    assert oj["recovery_status"] == "expired_final"

    # Duplicate expire is rejected with 409; item moves to resolved
    assert c.post(f"/api/listings/{lid}/recover", headers=H(ADMIN), json={"action": "expire"}).status_code == 409
    q2 = c.get("/api/recovery", headers=H(ADMIN)).get_json()
    assert q2["pending"] == [] and len(q2["resolved"]) == 1

    evs = c.get(f"/api/audit?listing_id={lid}", headers=H(ADMIN)).get_json()["events"]
    assert evs[0]["type"] == "recovery_expired"
    assert evs[0]["previous_status"] == "EXPIRED" and evs[0]["new_status"] == "EXPIRED"
    assert evs[0]["reason"] == "Only 10m left before hard expiry"


def test_max_relist_count_enforced(env):
    _, c, _ = env
    base = datetime(2026, 12, 27, 8, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})
    lid = create_buffered_batch(c, base, deadline_mins=30, expiry_mins=300)

    # 3 missed pickups during window via /missed -> relist_count reaches 3
    act(c, lid, "claim", AG1)
    assert act(c, lid, "missed", CANTEEN, reason="Miss 1").get_json()["relist_count"] == 1
    act(c, lid, "claim", AG2)
    assert act(c, lid, "missed", CANTEEN, reason="Miss 2").get_json()["relist_count"] == 2

    # Reset AG1's earlier miss? No, test 3rd miss by having another agency or admin/canteen expire & recover
    c.post("/api/users/4/approve", headers=H(ADMIN))
    # Create a 3rd agency to test 3rd claim -> overdue -> relist blocked at count 3
    import db
    conn = db.connect(env[2])
    conn.execute("INSERT INTO users (name, role, approved, blocked) VALUES ('Third Agency', 'agency', 1, 0)")
    ag3 = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
    import seed
    seed.seed_profiles(conn)  # claiming now needs a verified agency profile
    conn.commit()
    conn.close()

    act(c, lid, "claim", ag3)
    assert act(c, lid, "missed", CANTEEN, reason="Miss 3").get_json()["relist_count"] == 3

    # Claimed by a 4th agency, expires past deadline -> cannot relist (max 3 reached)
    conn = db.connect(env[2])
    conn.execute("INSERT INTO users (name, role, approved, blocked) VALUES ('Fourth Agency', 'agency', 1, 0)")
    ag4 = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
    import seed
    seed.seed_profiles(conn)  # claiming now needs a verified agency profile
    conn.commit()
    conn.close()
    act(c, lid, "claim", ag4)
    c.post("/api/clock/advance", json={"minutes": 45})

    q = c.get("/api/recovery", headers=H(CANTEEN)).get_json()
    assert q["pending"][0]["relist_count"] == 3
    assert q["pending"][0]["can_relist"] is False
    assert "Maximum relist count" in q["pending"][0]["block_reason"]
    assert c.post(f"/api/listings/{lid}/recover", headers=H(CANTEEN), json={"action": "relist"}).status_code == 409


def test_recovery_permissions_validation_and_demo_integration(env):
    _, c, _ = env
    assert c.get("/api/recovery").status_code == 401
    assert c.get("/api/recovery", headers=H(AG1)).status_code == 403

    # Load Demo Scenarios -> Dal Makhani & Roti (Missed Pickup) starts pending with 30m buffer
    c.post("/api/demo/scenarios", json={"preset": "all"})
    q = c.get("/api/recovery", headers=H(CANTEEN)).get_json()
    assert len(q["pending"]) == 1
    dal = q["pending"][0]
    assert "Dal Makhani" in dal["food_name"]
    assert dal["can_relist"] is True and 28 <= dal["remaining_buffer_minutes"] <= 30

    lid = dal["listing_id"]
    assert c.post(f"/api/listings/{lid}/recover", headers=H(AG1), json={"action": "relist"}).status_code == 403
    assert c.post(f"/api/listings/{lid}/recover", headers=H(CANTEEN2), json={"action": "relist"}).status_code == 403
    assert c.post(f"/api/listings/{lid}/recover", headers=H(CANTEEN), json={"action": "nope"}).status_code == 400
    assert c.post(f"/api/listings/{lid}/recover", headers=H(CANTEEN), json={"action": "relist", "reason": "  "}).status_code == 400
    assert c.post(f"/api/listings/{lid}/recover", headers=H(CANTEEN), json={"action": "relist", "new_pickup_deadline": "bad"}).status_code == 400
    assert c.post("/api/listings/999/recover", headers=H(ADMIN), json={"action": "expire"}).status_code == 404

    # Advance +20m -> Dal Makhani buffer drops below 15m -> no longer eligible to relist
    c.post("/api/clock/advance", json={"minutes": 20})
    q_after = c.get("/api/recovery", headers=H(CANTEEN)).get_json()
    assert q_after["pending"][0]["can_relist"] is False
    assert q_after["pending"][0]["remaining_buffer_minutes"] <= 10

    # Ensure unclaimed expired batch (Samosa) cannot be recovered as missed-pickup
    samosa_id = next(
        r["id"] for r in c.get("/api/my/listings", headers=H(ADMIN)).get_json()
        if "Samosa" in r["food_name"]
    )
    assert c.post(f"/api/listings/{samosa_id}/recover", headers=H(ADMIN), json={"action": "expire"}).status_code == 409


def test_legacy_db_migrates_recovery_columns(tmp_path):
    path = str(tmp_path / "legacy_rec.db")
    conn = sqlite3.connect(path)
    conn.executescript(OLD_SCHEMA)
    conn.executemany(
        "INSERT INTO users (name, role, approved, blocked) VALUES (?,?,?,?)",
        [("Admin", "admin", 1, 0), ("Canteen", "canteen", 1, 0), ("Agency", "agency", 1, 0)],
    )
    conn.commit()
    conn.close()

    c = create_app(path, samples=False).test_client()
    lid = make(c, uid=2)
    row = c.get("/api/listings").get_json()[0]
    assert row["id"] == lid and row["relist_count"] == 0 and row["recovery_status"] is None
