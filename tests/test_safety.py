import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, CANTEEN, CANTEEN2, act, hours, make  # noqa: E402
from test_migration import OLD_SCHEMA  # noqa: E402

KEYS = {"safety_badge", "safety_reasons", "donor_details_reviewed"}


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "s.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(u):
    return {"X-User-Id": str(u)}


def sql(path, q, args=()):
    c = sqlite3.connect(path)
    c.execute(q, args)
    c.commit()
    c.close()


def public(c, lid):
    return next(x for x in c.get("/api/listings").get_json() if x["id"] == lid)


def test_verified_donor_with_checklist_has_no_badge(env):
    _, c, _ = env
    lid = make(c)
    j = public(c, lid)
    assert j["safety_badge"] is None and j["safety_reasons"] == [] and j["donor_details_reviewed"] is True


def test_badge_fields_in_every_listing_response(env):
    _, c, _ = env
    created = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "R", "quantity": "1", "diet": "veg", "prepared_at": hours(-1),
        "pickup_deadline": hours(2), "location": "L", "checklist_accepted": True}).get_json()
    assert KEYS <= set(created)
    lid = created["id"]
    assert KEYS <= set(public(c, lid))
    claim = act(c, lid, "claim", AG1).get_json()
    assert KEYS <= set(claim["listing"])
    for uid in (CANTEEN, AG1, ADMIN):
        rows = c.get("/api/my/listings", headers=H(uid)).get_json()
        assert rows and all(KEYS <= set(r) for r in rows)


@pytest.mark.parametrize("profile_status,reason", [("pending", "donor_profile_pending"),
                                                   ("rejected", "donor_profile_rejected")])
def test_unverified_profile_badge(env, profile_status, reason):
    _, c, path = env
    lid = make(c)
    sql(path, "UPDATE profiles SET status = ? WHERE user_id = ?", (profile_status, CANTEEN))
    j = public(c, lid)  # computed at read time, not stored at post time
    assert j["safety_badge"] == "not_verified" and j["safety_reasons"] == [reason]
    assert j["donor_details_reviewed"] is False


def test_missing_profile_badge(env):
    _, c, path = env
    lid = make(c)
    sql(path, "DELETE FROM profiles WHERE user_id = ?", (CANTEEN,))
    j = public(c, lid)
    assert j["safety_reasons"] == ["donor_profile_missing"] and j["safety_badge"] == "not_verified"


def test_checklist_missing_badge_and_combined_reasons(env):
    _, c, path = env
    lid = make(c)
    sql(path, "UPDATE listings SET checklist_accepted = 0 WHERE id = ?", (lid,))
    assert public(c, lid)["safety_reasons"] == ["checklist_not_accepted"]
    sql(path, "DELETE FROM profiles WHERE user_id = ?", (CANTEEN,))
    j = public(c, lid)
    assert j["safety_reasons"] == ["donor_profile_missing", "checklist_not_accepted"]


def test_profile_edit_flips_badge_on_existing_listing(env):
    _, c, _ = env
    lid = make(c, uid=CANTEEN2)
    assert public(c, lid)["safety_badge"] is None
    p = c.get("/api/profile", headers=H(CANTEEN2)).get_json()
    c.put("/api/profile", headers=H(CANTEEN2), json={
        "org_name": p["org_name"], "registration_number": "CHANGED-1",
        "contact_person": p["contact_person"], "address": p["address"]})
    j = public(c, lid)
    assert j["safety_badge"] == "not_verified" and j["safety_reasons"] == ["donor_profile_pending"]
    c.post(f"/api/admin/profiles/{CANTEEN2}/verify", headers=H(ADMIN))
    assert public(c, lid)["safety_badge"] is None


def test_legacy_listing_without_checklist_is_badged(tmp_path):
    path = str(tmp_path / "old.db")
    conn = sqlite3.connect(path)
    conn.executescript(OLD_SCHEMA)
    conn.execute("INSERT INTO users (name, role, approved) VALUES ('C', 'canteen', 1)")
    conn.execute("INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
                 " pickup_deadline, location, status, created_at) VALUES (1,'Old','1','veg','[]',"
                 "'2099-01-01T00:00:00Z','2099-01-02T00:00:00Z','L','available','2098-12-31T00:00:00Z')")
    conn.commit()
    conn.close()
    row = create_app(path, samples=False).test_client().get("/api/listings").get_json()[0]
    assert row["safety_badge"] == "not_verified" and "checklist_not_accepted" in row["safety_reasons"]
    assert row["donor_details_reviewed"] is True  # seeded DEMO profile for the approved canteen


def test_never_claims_food_is_safe(env):
    _, c, path = env
    lid = make(c)
    act(c, lid, "claim", AG1)
    sql(path, "UPDATE profiles SET status = 'pending' WHERE user_id = ?", (CANTEEN2,))
    for uid in (CANTEEN, AG1, ADMIN):
        for p in ("/api/listings", "/api/my/listings"):
            for item in c.get(p, headers=H(uid)).get_json():
                assert item["safety_badge"] in (None, "not_verified")
                assert all("safe" != r and "verified" not in r.replace("not_verified", "").replace(
                    "donor_profile_", "") for r in item["safety_reasons"])
                assert item["status"] not in ("safe", "safety verified")


def test_notice_text(env):
    _, c, _ = env
    n = c.get("/api/notice").get_json()["notice"]
    assert "does not certify food safety" in n
    assert "not a food inspection" in n
    assert "safety verified" not in n.lower()


def test_missed_before_pickup_start_is_409(env):
    _, c, path = env
    r = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "R", "quantity": "1", "diet": "veg", "prepared_at": hours(-1),
        "pickup_start": hours(1), "pickup_deadline": hours(3), "location": "L", "checklist_accepted": True})
    lid = r.get_json()["id"]
    act(c, lid, "claim", AG1)
    r = act(c, lid, "missed", CANTEEN)
    assert r.status_code == 409 and "window" in r.get_json()["error"]
    sql(path, "UPDATE listings SET pickup_start = '2000-01-01T00:00:00Z' WHERE id = ?", (lid,))
    assert act(c, lid, "missed", CANTEEN).get_json()["status"] == "available"


def test_blocked_canteen_hidden_and_unclaimable(env):
    _, c, _ = env
    lid = make(c, uid=CANTEEN)
    other = make(c, uid=CANTEEN2)
    c.post(f"/api/users/{CANTEEN}/block", headers=H(ADMIN))
    ids = [x["id"] for x in c.get("/api/listings").get_json()]
    assert lid not in ids and other in ids
    assert act(c, lid, "claim", AG1).status_code == 409
    assert {x["id"] for x in c.get("/api/my/listings", headers=H(ADMIN)).get_json()} >= {lid}  # admin still sees it
    c.post(f"/api/users/{CANTEEN}/unblock", headers=H(ADMIN))
    assert lid in [x["id"] for x in c.get("/api/listings").get_json()]
    assert act(c, lid, "claim", AG1).status_code == 201
