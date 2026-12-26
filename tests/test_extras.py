import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, CANTEEN2, act, hours, make  # noqa: E402


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "x.db")
    app = create_app(path)
    return app, app.test_client(), path


def mine(c, uid):
    r = c.get("/api/my/listings", headers={"X-User-Id": str(uid)})
    assert r.status_code == 200
    return r.get_json()


def test_tests_start_without_samples(env):
    _, c, _ = env
    assert c.get("/api/listings").get_json() == []


def test_my_listings_requires_user(env):
    assert env[1].get("/api/my/listings").status_code == 401


def test_my_listings_canteen(env):
    _, c, _ = env
    l1, l2 = make(c, uid=CANTEEN), make(c, uid=CANTEEN2)
    make(c, uid=CANTEEN)
    code = act(c, l1, "claim", AG1).get_json()["pickup_code"]
    rows = mine(c, CANTEEN)
    assert len(rows) == 2 and l2 not in {r["id"] for r in rows}
    by_id = {r["id"]: r for r in rows}
    assert by_id[l1]["status"] == "claimed" and by_id[l1]["claimed_by_name"] == "Helping Hands NGO"
    other = [r for r in rows if r["id"] != l1][0]
    assert other["claimed_by_name"] is None
    assert code not in c.get("/api/my/listings", headers={"X-User-Id": "2"}).get_data(as_text=True)
    assert all("pickup_code" not in r for r in rows)
    # still named after collection
    act(c, l1, "pickup", CANTEEN, code=code)
    assert {r["id"]: r for r in mine(c, CANTEEN)}[l1]["claimed_by_name"] == "Helping Hands NGO"


def test_my_listings_agency(env):
    _, c, _ = env
    l1, l2 = make(c), make(c)
    code = act(c, l1, "claim", AG1).get_json()["pickup_code"]
    act(c, l2, "claim", AG2)
    rows = mine(c, AG1)
    assert len(rows) == 1
    r = rows[0]
    assert r["id"] == l1 and r["pickup_code"] == code and r["claim_status"] == "active"
    assert r["food_name"] == "Rice" and r["canteen_name"] == "Central Canteen" and r["allergens"] == []
    act(c, l1, "release", AG1, reason="no van")
    assert mine(c, AG1)[0]["claim_status"] == "cancelled"
    assert mine(c, AG2)[0]["id"] == l2


def test_my_listings_admin_sees_all_without_codes(env):
    _, c, _ = env
    l1, l2 = make(c, uid=CANTEEN), make(c, uid=CANTEEN2)
    code = act(c, l1, "claim", AG1).get_json()["pickup_code"]
    r = c.get("/api/my/listings", headers={"X-User-Id": str(ADMIN)})
    assert {x["id"] for x in r.get_json()} == {l1, l2}
    assert "pickup_code" not in r.get_data(as_text=True)
    assert code not in r.get_data(as_text=True)


@pytest.mark.parametrize("value", [None, False, "true", 1])
def test_checklist_required(env, value):
    _, c, _ = env
    body = {"food_name": "Rice", "quantity": "5", "diet": "veg", "allergens": [],
            "prepared_at": hours(-1), "pickup_deadline": hours(2), "location": "G1"}
    if value is not None:
        body["checklist_accepted"] = value
    r = c.post("/api/listings", json=body, headers={"X-User-Id": str(CANTEEN)})
    assert r.status_code == 400 and "checklist_accepted" in r.get_json()["fields"]


def test_checklist_stored(env):
    _, c, path = env
    lid = make(c)
    assert c.get("/api/listings").get_json()[0]["checklist_accepted"] is True
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT checklist_accepted FROM listings WHERE id=?", (lid,)).fetchone()[0] == 1
    conn.close()


def test_notice_and_list_shape(env):
    _, c, _ = env
    make(c)
    assert isinstance(c.get("/api/listings").get_json(), list)
    n = c.get("/api/notice").get_json()["notice"]
    assert "does not certify food safety" in n


def test_sample_seeding(tmp_path):
    path = str(tmp_path / "s.db")
    c = create_app(path, samples=True).test_client()
    rows = c.get("/api/listings").get_json()
    assert len(rows) == 3
    assert [r["pickup_deadline"] for r in rows] == sorted(r["pickup_deadline"] for r in rows)
    assert all(r["checklist_accepted"] for r in rows)
    assert {r["canteen_name"] for r in rows} == {"Central Canteen", "North Hostel Canteen"}
    # not re-added once listings exist
    c2 = create_app(path, samples=True).test_client()
    assert len(c2.get("/api/listings").get_json()) == 3


def test_admin_cannot_block_self_and_unblock(env):
    _, c, _ = env
    h = lambda u: {"X-User-Id": str(u)}  # noqa: E731
    r = c.post(f"/api/users/{ADMIN}/block", headers=h(ADMIN))
    assert r.status_code == 403
    assert c.get("/api/users").get_json()[0]["blocked"] is False
    c.post(f"/api/users/{AG1}/block", headers=h(ADMIN))
    assert act(c, make(c), "claim", AG1).status_code == 403
    assert c.post(f"/api/users/{AG1}/unblock", headers=h(CANTEEN)).status_code == 403
    r = c.post(f"/api/users/{AG1}/unblock", headers=h(ADMIN))
    assert r.status_code == 200 and r.get_json()["blocked"] is False
    assert act(c, make(c), "claim", AG1).status_code == 201
    assert c.post("/api/users/999/unblock", headers=h(ADMIN)).status_code == 404


def test_stats_counts_only(env):
    _, c, path = env
    empty = c.get("/api/stats").get_json()
    assert empty == {"listings": {"available": 0, "claimed": 0, "collected": 0,
                                  "expired": 0, "cancelled": 0}, "missed_claims": 0}
    a, b, d, e, f = (make(c) for _ in range(5))
    code = act(c, a, "claim", AG1).get_json()["pickup_code"]
    act(c, a, "pickup", CANTEEN, code=code)           # collected
    act(c, b, "claim", AG1)
    act(c, b, "missed", CANTEEN)                       # missed claim, listing available again
    act(c, d, "cancel", CANTEEN)                       # cancelled
    act(c, e, "claim", AG2)                            # claimed
    from test_flow import past_deadline
    past_deadline(path, f)                             # expires on the next request
    s = c.get("/api/stats").get_json()
    assert s["listings"] == {"available": 1, "claimed": 1, "collected": 1, "expired": 1, "cancelled": 1}
    assert s["missed_claims"] == 1
    assert set(s) == {"listings", "missed_claims"}     # no invented estimates
