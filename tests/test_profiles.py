import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import seed  # noqa: E402
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, UNAPPROVED, act, make  # noqa: E402

BODY = {"org_name": "Acme Mess", "registration_number": "SECRET-REG-777",
        "contact_person": "A. Person", "address": "12 Lane, Town"}


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "p.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(u):
    return {"X-User-Id": str(u)}


def put(c, uid, **kw):
    return c.put("/api/profile", json={**BODY, **kw}, headers=H(uid))


def test_seeded_demo_profiles(env):
    _, c, _ = env
    for uid, kind in ((CANTEEN, "FSSAI"), (AG1, "NGO registration")):
        p = c.get("/api/profile", headers=H(uid)).get_json()
        assert p["status"] == "verified" and p["registration_number"].startswith("DEMO-")
        assert p["registration_type"] == kind and p["approved"] is True
    assert c.get("/api/profile", headers=H(UNAPPROVED)).status_code == 404
    admin = [p["user_id"] for p in c.get("/api/admin/profiles", headers=H(ADMIN)).get_json()]
    assert UNAPPROVED not in admin and CANTEEN in admin


def test_seeding_existing_db_without_profiles(env):
    _, _, path = env
    conn = sqlite3.connect(path)
    conn.execute("DROP TABLE profiles")  # simulate a DB created before profiles existed
    conn.commit()
    conn.close()
    c = create_app(path).test_client()  # init_db recreates the table, seed fills it
    assert c.get("/api/profile", headers=H(CANTEEN)).get_json()["status"] == "verified"
    assert c.get("/api/profile", headers=H(UNAPPROVED)).status_code == 404
    seed.seed(path)  # idempotent
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM profiles").fetchone()[0] == 4
    conn.close()


def test_profile_access_and_validation(env):
    _, c, _ = env
    assert c.get("/api/profile").status_code == 401
    assert c.get("/api/profile", headers=H(ADMIN)).status_code == 403
    assert put(c, ADMIN).status_code == 403
    assert put(c, UNAPPROVED, org_name="").status_code == 400
    assert put(c, UNAPPROVED, address=5).status_code == 400
    assert c.put("/api/profile", data="x", headers=H(UNAPPROVED)).status_code == 400


def test_submit_review_cycle(env):
    _, c, _ = env
    r = put(c, UNAPPROVED)
    p = r.get_json()
    assert r.status_code == 200 and p["status"] == "pending" and p["approved"] is False
    assert p["registration_type"] == "FSSAI"  # derived from role, not client input
    assert make_status(c, UNAPPROVED) == 403
    # admin only
    assert c.get("/api/admin/profiles", headers=H(CANTEEN)).status_code == 403
    assert c.post(f"/api/admin/profiles/{UNAPPROVED}/verify", headers=H(AG1)).status_code == 403
    pend = c.get("/api/admin/profiles?status=pending", headers=H(ADMIN)).get_json()
    assert [x["user_id"] for x in pend] == [UNAPPROVED] and pend[0]["registration_number"] == BODY["registration_number"]
    # reject needs a reason
    assert c.post(f"/api/admin/profiles/{UNAPPROVED}/reject", json={}, headers=H(ADMIN)).status_code == 400
    r = c.post(f"/api/admin/profiles/{UNAPPROVED}/reject", json={"reason": "Number unreadable"}, headers=H(ADMIN))
    assert r.get_json()["status"] == "rejected" and r.get_json()["approved"] is False
    assert c.get("/api/profile", headers=H(UNAPPROVED)).get_json()["rejection_reason"] == "Number unreadable"
    assert make_status(c, UNAPPROVED) == 403
    # resubmitting changed details goes back to pending and clears the reason
    p = put(c, UNAPPROVED, registration_number="NEW-1").get_json()
    assert p["status"] == "pending" and p["rejection_reason"] is None
    r = c.post(f"/api/admin/profiles/{UNAPPROVED}/verify", headers=H(ADMIN))
    assert r.get_json()["status"] == "verified" and r.get_json()["approved"] is True
    assert make_status(c, UNAPPROVED) == 201
    assert c.post("/api/admin/profiles/999/verify", headers=H(ADMIN)).status_code == 404
    assert c.post("/api/admin/profiles/999/reject", json={"reason": "x"}, headers=H(ADMIN)).status_code == 404


def make_status(c, uid):
    return c.post("/api/listings", headers=H(uid), json={
        "food_name": "Rice", "quantity": "5", "diet": "veg", "allergens": [],
        "prepared_at": "2020-01-01T00:00:00+00:00", "pickup_deadline": "2099-01-01T00:00:00+00:00",
        "location": "G", "checklist_accepted": True}).status_code


def test_changed_details_reset_approval_but_unchanged_does_not(env):
    _, c, _ = env
    same = c.get("/api/profile", headers=H(CANTEEN)).get_json()
    r = put(c, CANTEEN, **{k: same[k] for k in BODY})
    assert r.get_json()["status"] == "verified" and r.get_json()["approved"] is True
    r = put(c, CANTEEN, address="New address")
    assert r.get_json()["status"] == "pending" and r.get_json()["approved"] is False
    assert make_status(c, CANTEEN) == 403
    # an agency loses claiming rights the same way
    # canteen 2 is now unapproved, so list from canteen 3
    lid = make(c, uid=3)
    put(c, AG1, address="Moved")
    assert act(c, lid, "claim", AG1).status_code == 403
    assert act(c, lid, "claim", AG2).status_code == 201


def test_own_profile_only(env):
    _, c, _ = env
    put(c, AG1, org_name="Mine")
    assert c.get("/api/profile", headers=H(AG2)).get_json()["org_name"] != "Mine"


def test_registration_details_never_leak(env):
    _, c, _ = env
    put(c, CANTEEN, registration_number="LEAKCHECK-999")
    c.post(f"/api/admin/profiles/{CANTEEN}/verify", headers=H(ADMIN))
    lid = make(c)
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    act(c, lid, "pickup", CANTEEN, code=code)
    paths = ["/api/listings", "/api/my/listings", "/api/history", "/api/users", "/api/stats"]
    for uid in (CANTEEN, AG1, AG2, ADMIN):
        for p in paths:
            body = c.get(p, headers=H(uid)).get_data(as_text=True)
            assert "LEAKCHECK-999" not in body and "DEMO-" not in body and "registration" not in body.lower(), (uid, p)
