import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, CANTEEN2, act, make  # noqa: E402
from test_migration import OLD_SCHEMA  # noqa: E402


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "enf.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(uid):
    return {"X-User-Id": str(uid)}


def test_auto_lock_claiming_when_sim_clock_reaches_expires_at(env):
    _, c, path = env
    base = datetime(2026, 12, 27, 10, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})

    r = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Hard Expiry Dal",
        "quantity": "15 bowls",
        "diet": "veg",
        "allergens": [],
        "prepared_at": (base - timedelta(minutes=30)).isoformat(),
        "pickup_start": base.isoformat(),
        "pickup_deadline": (base + timedelta(minutes=60)).isoformat(),
        "expires_at": (base + timedelta(minutes=60)).isoformat(),
        "location": "Gate 1",
        "checklist_accepted": True,
    })
    assert r.status_code == 201
    lid = r.get_json()["id"]

    # Advance exactly to expires_at (>= expires_at)
    c.post("/api/clock/advance", json={"minutes": 60})
    claim_resp = act(c, lid, "claim", AG1)
    assert claim_resp.status_code == 409
    assert "expired" in claim_resp.get_json()["error"].lower()
    assert c.get("/api/listings").get_json() == []

    # Also lock if expires_at in DB is earlier than pickup_deadline
    c.post("/api/clock/set", json={"time": base.isoformat()})
    lid2 = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Early Hard Expiry",
        "quantity": "10 plates",
        "diet": "veg",
        "allergens": [],
        "prepared_at": base.isoformat(),
        "pickup_deadline": (base + timedelta(minutes=120)).isoformat(),
        "expires_at": (base + timedelta(minutes=120)).isoformat(),
        "location": "Gate 1",
        "checklist_accepted": True,
    }).get_json()["id"]
    conn = db.connect(path)
    conn.execute(
        "UPDATE listings SET expires_at = ? WHERE id = ?",
        (db.iso(base + timedelta(minutes=45)), lid2),
    )
    conn.commit()
    conn.close()

    c.post("/api/clock/advance", json={"minutes": 45})
    assert act(c, lid2, "claim", AG1).status_code == 409
    evs = c.get(f"/api/audit?listing_id={lid2}", headers=H(ADMIN)).get_json()["events"]
    assert evs[0]["type"] == "listing_expired" and evs[0]["new_status"] == "EXPIRED"
    assert "expires_at" in evs[0]["reason"]


def test_remaining_safe_window_urgency_and_caution_with_sim_clock(env):
    _, c, _ = env
    base = datetime(2026, 12, 27, 8, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})

    lid = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Cooked Curry",
        "quantity": "20 boxes",
        "diet": "veg",
        "allergens": [],
        "prepared_at": (base - timedelta(hours=3, minutes=30)).isoformat(),
        "pickup_start": (base + timedelta(minutes=15)).isoformat(),
        "pickup_deadline": (base + timedelta(minutes=60)).isoformat(),
        "expires_at": (base + timedelta(minutes=90)).isoformat(),
        "location": "Gate 2",
        "checklist_accepted": True,
    }).get_json()["id"]

    # At T+0: upcoming (window opens in 15m), holding age 3h30m (< 4h)
    item0 = c.get("/api/listings").get_json()[0]
    assert item0["window_phase"] == "upcoming"
    assert item0["urgency_level"] == "upcoming"
    assert item0["remaining_window_seconds"] == 3600
    assert item0["holding_age_minutes"] == 210
    assert item0["window_caution"] is None
    assert item0["claiming_locked"] is False

    # Advance +35m (now 08:35): 25m left -> closing_soon / warning, holding age 4h05m -> window_caution
    c.post("/api/clock/advance", json={"minutes": 35})
    item1 = c.get("/api/listings").get_json()[0]
    assert item1["window_phase"] == "closing_soon"
    assert item1["urgency_level"] == "warning"
    assert item1["remaining_window_seconds"] == 1500
    assert item1["holding_age_minutes"] == 245
    assert item1["window_caution"] is not None
    assert "not a food-safety inspection" in item1["window_caution"]

    enf = c.get("/api/enforcement", headers=H(CANTEEN)).get_json()
    assert enf["simulation_mode"] is True
    assert enf["counts"]["urgent"] == 1
    assert enf["urgent_batches"][0]["id"] == lid

    # Advance +15m (now 08:50): 10m left -> critical
    c.post("/api/clock/advance", json={"minutes": 15})
    item2 = c.get("/api/listings").get_json()[0]
    assert item2["urgency_level"] == "critical"
    assert item2["remaining_window_seconds"] == 600


def test_flag_unsafe_removes_available_and_claimed_batches_and_audits(env):
    _, c, path = env
    base = datetime(2026, 12, 27, 11, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})

    # Batch 1: available, flagged by owning canteen
    lid1 = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Milk Pudding",
        "quantity": "12 cups",
        "diet": "veg",
        "allergens": ["dairy"],
        "prepared_at": (base - timedelta(minutes=20)).isoformat(),
        "pickup_deadline": (base + timedelta(hours=2)).isoformat(),
        "location": "Main Kitchen",
        "checklist_accepted": True,
    }).get_json()["id"]

    # Permissions & validation
    assert c.post(f"/api/listings/{lid1}/flag-unsafe", headers=H(AG1), json={"reason": "x"}).status_code == 403
    assert c.post(f"/api/listings/{lid1}/flag-unsafe", headers=H(CANTEEN2), json={"reason": "x"}).status_code == 403
    assert c.post(f"/api/listings/{lid1}/flag-unsafe", headers=H(CANTEEN), json={"reason": "   "}).status_code == 400
    assert c.post(f"/api/listings/{lid1}/flag-unsafe", headers=H(CANTEEN), json={}).status_code == 400

    res1 = c.post(f"/api/listings/{lid1}/flag-unsafe", headers=H(CANTEEN), json={
        "reason": "Chiller temperature rose above 8C",
    })
    assert res1.status_code == 200
    j1 = res1.get_json()
    assert j1["status"] == "cancelled"
    assert j1["audit_status"] == "REMOVED"
    assert j1["flagged_unsafe"] is True

    # Immediately removed from live listings and cannot be claimed or re-flagged
    assert c.get("/api/listings").get_json() == []
    assert act(c, lid1, "claim", AG1).status_code == 409
    assert c.post(f"/api/listings/{lid1}/flag-unsafe", headers=H(ADMIN), json={"reason": "again"}).status_code == 409

    # Batch 2: claimed by AG1, then flagged unsafe by Admin
    lid2 = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Paneer Wrap",
        "quantity": "15 pcs",
        "diet": "veg",
        "allergens": ["dairy"],
        "prepared_at": base.isoformat(),
        "pickup_deadline": (base + timedelta(hours=2)).isoformat(),
        "location": "Counter A",
        "checklist_accepted": True,
    }).get_json()["id"]
    code = act(c, lid2, "claim", AG1).get_json()["pickup_code"]

    res2 = c.post(f"/api/listings/{lid2}/flag-unsafe", headers=H(ADMIN), json={
        "reason": "Container seal compromised during storage",
    })
    assert res2.status_code == 200
    # Active claim cancelled and pickup refused
    assert act(c, lid2, "pickup", CANTEEN, code=code).status_code == 409
    conn = sqlite3.connect(path)
    cl_status, cl_reason = conn.execute(
        "SELECT status, reason FROM claims WHERE listing_id = ?", (lid2,)
    ).fetchone()
    conn.close()
    assert cl_status == "cancelled" and "unsafe/spoiled" in cl_reason

    # My listings & enforcement reflect flagged_unsafe without claiming food is safe
    mine = c.get("/api/my/listings", headers=H(CANTEEN)).get_json()
    by_id = {x["id"]: x for x in mine}
    assert by_id[lid1]["flagged_unsafe"] is True
    assert by_id[lid1]["safety_badge"] == "not_verified"
    assert "flagged_unsafe" in by_id[lid1]["safety_reasons"]
    assert by_id[lid1]["claiming_locked"] is True

    enf = c.get("/api/enforcement", headers=H(ADMIN)).get_json()
    assert enf["counts"]["flagged_unsafe"] == 2

    # Audit trail recorded both REMOVED transitions with simulated timestamp
    evs1 = c.get(f"/api/audit?listing_id={lid1}", headers=H(ADMIN)).get_json()["events"]
    evs2 = c.get(f"/api/audit?listing_id={lid2}", headers=H(ADMIN)).get_json()["events"]
    assert evs1[0]["type"] == "flagged_unsafe" and evs1[0]["previous_status"] == "OPEN" and evs1[0]["new_status"] == "REMOVED"
    assert evs2[0]["type"] == "flagged_unsafe" and evs2[0]["previous_status"] == "CLAIMED" and evs2[0]["new_status"] == "REMOVED"
    assert c.get("/api/audit/integrity", headers=H(ADMIN)).get_json()["integrity_ok"] is True


def test_cannot_flag_collected_listing(env):
    _, c, _ = env
    lid = make(c)
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    act(c, lid, "pickup", CANTEEN, code=code)
    assert c.post(f"/api/listings/{lid}/flag-unsafe", headers=H(CANTEEN), json={"reason": "late"}).status_code == 409


def test_legacy_db_migrates_flagged_columns(tmp_path):
    path = str(tmp_path / "legacy_enf.db")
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
    assert row["id"] == lid and row["flagged_unsafe"] is False and row["claiming_locked"] is False
