import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, act, hours  # noqa: E402


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "h.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(u):
    return {"X-User-Id": str(u)}


def sql(path, q, args=()):
    c = sqlite3.connect(path)
    c.execute(q, args)
    c.commit()
    c.close()


def one(path, q, args=()):
    c = sqlite3.connect(path)
    r = c.execute(q, args).fetchone()
    c.close()
    return r


def listing(c, h=3):
    r = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "F", "quantity": "1", "diet": "veg", "prepared_at": hours(-1),
        "pickup_deadline": hours(h), "location": "L", "checklist_accepted": True})
    assert r.status_code == 201
    return r.get_json()["id"]


def add_verified_agency(path, name):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    cur = conn.execute("INSERT INTO users (name, role, approved, blocked) VALUES (?, 'agency', 1, 0)", (name,))
    conn.execute("INSERT INTO profiles (user_id, org_name, registration_type, registration_number, contact_person,"
                 " address, status, updated_at) VALUES (?, ?, 'NGO registration', 'DEMO-NGO-T', 'C', 'A',"
                 " 'verified', '2026-01-01T00:00:00Z')", (cur.lastrowid, name))
    conn.commit()
    conn.close()
    return cur.lastrowid


def race(c, lid):
    return c.post(f"/api/listings/{lid}/simulate-race", headers=H(ADMIN))  # no body, like the UI


# ---- simulate-race follows real claim rules --------------------------------

def test_race_still_works_with_two_verified_agencies(env):
    _, c, path = env
    lid = listing(c)
    r = race(c, lid)
    assert r.status_code == 200
    assert {r.get_json()["winner"]["agency_id"], r.get_json()["loser"]["agency_id"]} == {AG1, AG2}


@pytest.mark.parametrize("setup", [
    "UPDATE profiles SET status = 'pending' WHERE user_id = {ag}",
    "UPDATE profiles SET status = 'rejected' WHERE user_id = {ag}",
    "DELETE FROM profiles WHERE user_id = {ag}",
    "UPDATE users SET approved = 0 WHERE id = {ag}",
    "UPDATE users SET blocked = 1 WHERE id = {ag}",
])
def test_race_skips_ineligible_agencies(env, setup):
    _, c, path = env
    lid = listing(c)
    sql(path, setup.format(ag=AG1))
    r = race(c, lid)
    assert r.status_code == 409 and "verified" in r.get_json()["error"]
    assert one(path, "SELECT COUNT(*) FROM claims WHERE listing_id = ?", (lid,))[0] == 0
    third = add_verified_agency(path, "Third Verified NGO")
    r = race(c, lid)
    assert r.status_code == 200
    racers = {r.get_json()["winner"]["agency_id"], r.get_json()["loser"]["agency_id"]}
    assert racers == {AG2, third} and AG1 not in racers


def test_race_claim_records_checklist_acceptance(env):
    _, c, path = env
    lid = listing(c)
    winner = race(c, lid).get_json()["winner"]
    row = one(path, "SELECT checklist_accepted_at, created_at, agency_id FROM claims WHERE id = ?",
              (winner["claim_id"],))
    assert row[0] is not None and row[0] == row[1] and row[2] == winner["agency_id"]


# ---- checklist_accepted_at is written in the claim transaction -------------

def test_claim_writes_checklist_time_with_the_claim_row(env):
    _, c, path = env
    lid = listing(c)
    r = act(c, lid, "claim", AG1)
    j = r.get_json()
    row = one(path, "SELECT checklist_accepted_at, created_at FROM claims WHERE id = ?", (j["claim_id"],))
    assert j["checklist_accepted_at"] == row[0] == row[1]


def test_no_separate_update_of_checklist_time(env):
    """A trigger forbids any UPDATE of checklist_accepted_at; claiming must still succeed."""
    _, c, path = env
    sql(path, "CREATE TRIGGER no_late_checklist BEFORE UPDATE OF checklist_accepted_at ON claims "
              "BEGIN SELECT RAISE(ABORT, 'checklist time must be set on insert'); END")
    lid = listing(c)
    assert act(c, lid, "claim", AG1).status_code == 201
    lid2 = listing(c)
    assert race(c, lid2).status_code == 200


def test_every_active_claim_has_checklist_time(env):
    _, c, path = env
    for _ in range(3):
        act(c, listing(c), "claim", AG1)
    race(c, listing(c))
    assert one(path, "SELECT COUNT(*) FROM claims WHERE status = 'active' AND checklist_accepted_at IS NULL")[0] == 0


def test_rejected_checklist_leaves_nothing_behind(env):
    _, c, path = env
    lid = listing(c)
    r = c.post(f"/api/listings/{lid}/claim", headers=H(AG1), json={"checklist_accepted": False})
    assert r.status_code == 400
    assert one(path, "SELECT COUNT(*) FROM claims")[0] == 0
    assert one(path, "SELECT status, lock_version FROM listings WHERE id = ?", (lid,)) == ("available", 1)


def test_demo_presets_still_load(env):
    _, c, _ = env
    r = c.post("/api/demo/scenarios", json={"preset": "all"})
    assert r.status_code == 200
