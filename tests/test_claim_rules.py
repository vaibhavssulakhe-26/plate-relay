import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, act, hours  # noqa: E402

# Claim checklist and verified-agency rules. Locking/conflict behaviour is covered in test_claim_locking.py.


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "c.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(u):
    return {"X-User-Id": str(u)}


def sql(path, q, args=()):
    c = sqlite3.connect(path)
    c.execute(q, args)
    c.commit()
    c.close()


def listing(c, uid=CANTEEN, h=3, **kw):
    b = {"food_name": "F", "quantity": "1", "diet": "veg", "prepared_at": hours(-1),
         "pickup_deadline": hours(h), "location": "L", "checklist_accepted": True}
    b.update(kw)
    r = c.post("/api/listings", json=b, headers=H(uid))
    assert r.status_code == 201, r.get_json()
    return r.get_json()["id"]


def claim(c, lid, uid, body=None):
    return c.post(f"/api/listings/{lid}/claim", headers=H(uid), json=body)


@pytest.mark.parametrize("body", [None, {}, {"checklist_accepted": False}, {"checklist_accepted": "true"},
                                  {"checklist_accepted": 1}])
def test_claim_requires_checklist(env, body):
    _, c, path = env
    lid = listing(c)
    r = claim(c, lid, AG1, body)
    assert r.status_code == 400 and "checklist_accepted" in r.get_json()["fields"]
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT status FROM listings WHERE id=?", (lid,)).fetchone()[0] == "available"
    conn.close()


def test_checklist_acceptance_time_stored(env):
    _, c, path = env
    lid = listing(c)
    r = claim(c, lid, AG1, {"checklist_accepted": True})
    assert r.status_code == 201
    at = r.get_json()["checklist_accepted_at"]
    assert at.endswith("Z")
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT checklist_accepted_at FROM claims WHERE listing_id=?", (lid,)).fetchone()[0] == at
    conn.close()


def test_checklist_time_follows_simulated_clock(env):
    _, c, _ = env
    lid = listing(c, h=48)
    st = c.post("/api/clock/advance", json={"hours": 5}).get_json()
    r = claim(c, lid, AG1, {"checklist_accepted": True})
    assert r.get_json()["checklist_accepted_at"] == st["current_time"]  # simulated time is frozen
    c.post("/api/clock/reset")


@pytest.mark.parametrize("setup", [
    "UPDATE profiles SET status = 'pending' WHERE user_id = {ag}",
    "UPDATE profiles SET status = 'rejected' WHERE user_id = {ag}",
    "DELETE FROM profiles WHERE user_id = {ag}",
    "UPDATE users SET approved = 0 WHERE id = {ag}",
])
def test_only_verified_agency_can_claim(env, setup):
    _, c, path = env
    lid = listing(c)
    sql(path, setup.format(ag=AG1))
    assert act(c, lid, "claim", AG1).status_code == 403
    assert act(c, lid, "claim", AG2).status_code == 201


def test_blocked_agency_cannot_claim(env):
    _, c, _ = env
    lid = listing(c)
    c.post(f"/api/users/{AG1}/block", headers=H(ADMIN))
    assert act(c, lid, "claim", AG1).status_code == 403


def test_non_agencies_cannot_claim(env):
    _, c, _ = env
    lid = listing(c)
    for uid in (CANTEEN, ADMIN):
        assert act(c, lid, "claim", uid).status_code == 403


@pytest.mark.parametrize("change", [
    ("sql", "UPDATE profiles SET status = 'pending' WHERE user_id = %d" % AG1),
    ("sql", "UPDATE profiles SET status = 'rejected' WHERE user_id = %d" % AG1),
    ("sql", "UPDATE users SET approved = 0 WHERE id = %d" % AG1),
    ("block", None),
])
def test_pickup_requires_agency_still_verified(env, change):
    _, c, path = env
    lid = listing(c)
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    if change[0] == "sql":
        sql(path, change[1])
    else:
        c.post(f"/api/users/{AG1}/block", headers=H(ADMIN))
    r = act(c, lid, "pickup", CANTEEN, code=code)
    assert r.status_code == 409 and "no longer verified" in r.get_json()["error"]
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT status FROM listings WHERE id=?", (lid,)).fetchone()[0] == "claimed"
    conn.close()


def test_pickup_still_needs_the_code(env):
    _, c, _ = env
    lid = listing(c)
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    wrong = "0000" if code != "0000" else "0001"
    assert act(c, lid, "pickup", CANTEEN, code=wrong).status_code == 403
    assert act(c, lid, "pickup", CANTEEN, code=code).status_code == 200


def test_teammate_conflict_response_still_returned(env):
    """Locking still works with the new rules: second verified agency gets the teammate's 409."""
    _, c, _ = env
    lid = listing(c)
    assert act(c, lid, "claim", AG1).status_code == 201
    r = act(c, lid, "claim", AG2)
    assert r.status_code == 409 and "conflict" in r.get_json() and "alternatives" in r.get_json()
