import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, CANTEEN2, act, hours, make  # noqa: E402
from test_migration import OLD_SCHEMA  # noqa: E402


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "lock.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(uid):
    return {"X-User-Id": str(uid)}


def create_batch(c, uid=CANTEEN, name="Batch", h=2, zone=None):
    body = {
        "food_name": name,
        "quantity": "15 plates",
        "diet": "veg",
        "allergens": [],
        "prepared_at": hours(-1),
        "pickup_deadline": hours(h),
        "location": "Gate 1",
        "checklist_accepted": True,
    }
    if zone:
        body["zone"] = zone
    r = c.post("/api/listings", json=body, headers=H(uid))
    assert r.status_code == 201
    return r.get_json()


def test_optimistic_lock_version_increments_and_rejects_stale_version(env):
    _, c, _ = env
    b = create_batch(c, name="Versioned Rice")
    lid = b["id"]
    assert b["lock_version"] == 1

    # Bad expected_version inputs return 400
    for bad in (0, -1, "1", True):
        assert act(c, lid, "claim", AG1, expected_version=bad).status_code == 400

    # Claim with expected_version=1 succeeds -> bumps lock_version to 2
    r1 = act(c, lid, "claim", AG1, expected_version=1)
    assert r1.status_code == 201
    j1 = r1.get_json()
    assert j1["lock_version"] == 2
    assert j1["listing"]["lock_version"] == 2

    # Release claim -> reopens as available with lock_version=3
    assert act(c, lid, "release", AG1, reason="Van delayed").status_code == 200
    reopened = next(x for x in c.get("/api/listings").get_json() if x["id"] == lid)
    assert reopened["lock_version"] == 3

    # Stale claim with expected_version=1 must fail with 409 version_mismatch + audit log
    stale = act(c, lid, "claim", AG2, expected_version=1)
    assert stale.status_code == 409
    sj = stale.get_json()
    assert sj["conflict"]["reason"] == "version_mismatch"
    assert sj["conflict"]["lock_version"] == 3
    assert sj["conflict"]["expected_version"] == 1

    # Current expected_version=3 succeeds
    ok = act(c, lid, "claim", AG2, expected_version=3)
    assert ok.status_code == 201 and ok.get_json()["lock_version"] == 4

    evs = c.get(f"/api/audit?listing_id={lid}", headers=H(ADMIN)).get_json()["events"]
    assert any(e["type"] == "claim_conflict" and "Stale lock_version 1 != current v3" in e["reason"] for e in evs)


def test_claim_conflict_returns_state_and_ranked_alternatives_without_leaks(env):
    _, c, _ = env
    target = create_batch(c, uid=CANTEEN, name="Target Market", h=3, zone="market-road")
    alt_same_zone = create_batch(c, uid=CANTEEN, name="Alt Same Zone", h=5, zone="market-road")
    alt_same_region = create_batch(c, uid=CANTEEN, name="Alt Same Region", h=2, zone="admin-block")
    alt_far = create_batch(c, uid=CANTEEN2, name="Alt North", h=1, zone="hostel-block")
    alt_missed = create_batch(c, uid=CANTEEN, name="Alt Missed By AG2", h=1, zone="market-road")

    # AG2 previously missed alt_missed -> must NOT be recommended to AG2 as an alternative
    act(c, alt_missed["id"], "claim", AG2)
    act(c, alt_missed["id"], "missed", CANTEEN)

    # AG1 claims target
    win = act(c, target["id"], "claim", AG1, expected_version=1).get_json()
    secret_code = win["pickup_code"]

    # AG2 attempts competing claim -> 409 with conflict state + ranked alternatives
    lose = act(c, target["id"], "claim", AG2, expected_version=1)
    assert lose.status_code == 409
    text = lose.get_data(as_text=True)
    assert secret_code not in text
    assert "DEMO-" not in text

    body = lose.get_json()
    conf = body["conflict"]
    assert conf["reason"] == "already_claimed"
    assert conf["listing_id"] == target["id"]
    assert conf["current_status"] == "claimed"
    assert conf["audit_status"] == "CLAIMED"
    assert conf["lock_version"] == 2
    assert conf["claimed_by_agency_id"] == AG1
    assert conf["claimed_by_agency"] == "Helping Hands NGO"

    alt_ids = [a["id"] for a in body["alternatives"]]
    assert alt_missed["id"] not in alt_ids
    # Same zone first, then same region, then other regions
    assert alt_ids == [alt_same_zone["id"], alt_same_region["id"], alt_far["id"]]
    assert body["alternatives"][0]["same_zone"] is True
    assert body["alternatives"][1]["same_region"] is True and body["alternatives"][1]["same_zone"] is False

    # Same agency claiming again gets already_claimed_by_you
    dup_self = act(c, target["id"], "claim", AG1)
    assert dup_self.status_code == 409
    assert dup_self.get_json()["conflict"]["reason"] == "already_claimed_by_you"


def test_simulate_competing_claim_race_endpoint_and_audit(env):
    _, c, _ = env
    target = create_batch(c, name="Hot Biryani Race", h=2, zone="market-road")
    alt = create_batch(c, name="Backup Khichdi", h=4, zone="market-road")

    assert c.post(f"/api/listings/{target['id']}/simulate-race").status_code == 401
    assert c.post("/api/listings/999/simulate-race", headers=H(ADMIN)).status_code == 404

    r = c.post(f"/api/listings/{target['id']}/simulate-race", headers=H(ADMIN))
    assert r.status_code == 200
    body = r.get_json()
    assert body["listing_id"] == target["id"]
    assert body["initial_lock_version"] == 1
    assert body["winner"]["status_code"] == 201
    assert body["winner"]["lock_version"] == 2
    assert body["loser"]["status_code"] == 409
    assert body["loser"]["agency_id"] != body["winner"]["agency_id"]
    assert body["loser"]["conflict"]["reason"] == "already_claimed"
    assert [a["id"] for a in body["loser"]["alternatives"]] == [alt["id"]]
    assert "pickup_code" not in r.get_data(as_text=True)

    # Audit trail has both claimed and claim_conflict and hash chain remains intact
    trail = c.get(f"/api/audit?listing_id={target['id']}", headers=H(ADMIN)).get_json()
    types = [e["type"] for e in trail["events"]]
    assert "claimed" in types and "claim_conflict" in types
    assert trail["integrity"]["integrity_ok"] is True

    # Already claimed -> cannot simulate race again
    assert c.post(f"/api/listings/{target['id']}/simulate-race", headers=H(ADMIN)).status_code == 409


def test_legacy_db_migrates_lock_version(tmp_path):
    path = str(tmp_path / "legacy_lock.db")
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
    assert row["id"] == lid and row["lock_version"] == 1
