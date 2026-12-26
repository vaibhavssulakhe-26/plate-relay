import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import zones  # noqa: E402
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, CANTEEN2, hours  # noqa: E402
from test_migration import OLD_SCHEMA  # noqa: E402

# Seeded zones: Central Canteen market-road (central), North Hostel hostel-block (north),
# Helping Hands admin-block (central), City Food Bank north-gate (north).


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "z.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(u):
    return {"X-User-Id": str(u)}


def post_listing(c, uid=CANTEEN, h=2, **kw):
    b = {"food_name": "F", "quantity": "1", "diet": "veg", "prepared_at": hours(-1),
         "pickup_deadline": hours(h), "location": "L", "checklist_accepted": True}
    b.update(kw)
    r = c.post("/api/listings", json=b, headers=H(uid))
    assert r.status_code == 201, r.get_json()
    return r.get_json()


def demand(c, uid=AG1, **kw):
    b = {"quantity": 20, "unit": "plates", "diet": "any", "needed_by": hours(4)}
    b.update(kw)
    return c.post("/api/demand", json=b, headers=H(uid))


def ids(resp):
    assert resp.status_code == 200, resp.get_json()
    return [x["id"] for x in resp.get_json()]


def test_zones_endpoint_is_labelled_mock(env):
    j = env[1].get("/api/zones").get_json()
    assert j["mock_data"] is True and "mock" in j["notice"].lower()
    assert {r["id"] for r in j["regions"]} == {"north", "central", "south"}
    assert all(len(r["zones"]) >= 2 for r in j["regions"])


def test_seeded_users_have_zones(env):
    users = {u["name"]: u for u in env[1].get("/api/users").get_json()}
    assert users["Central Canteen"]["zone"] == "market-road" and users["Central Canteen"]["region"] == "central"
    assert users["City Food Bank"]["zone"] == "north-gate"
    assert users["Admin"]["zone"] is None


def test_listing_defaults_to_canteen_zone_and_can_override(env):
    _, c, _ = env
    j = post_listing(c)
    assert j["zone"] == "market-road" and j["region"] == "central"
    assert post_listing(c, zone="main-campus")["zone"] == "main-campus"
    r = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "F", "quantity": "1", "diet": "veg", "prepared_at": hours(-1),
        "pickup_deadline": hours(2), "location": "L", "checklist_accepted": True, "zone": "mars"})
    assert r.status_code == 400 and "zone" in r.get_json()["fields"]


def test_listing_zone_filters(env):
    _, c, _ = env
    a = post_listing(c, h=5)["id"]                         # market-road, central
    b = post_listing(c, h=1, zone="admin-block")["id"]     # central, earlier deadline
    n = post_listing(c, uid=CANTEEN2, h=2)["id"]           # hostel-block, north
    assert ids(c.get("/api/listings")) == [b, n, a]        # no params: unchanged behaviour
    assert ids(c.get("/api/listings?zone=market-road&scope=local")) == [a]
    assert ids(c.get("/api/listings?zone=market-road")) == [a]  # scope defaults to local
    # region: same zone first, then earliest deadline
    assert ids(c.get("/api/listings?zone=market-road&scope=region")) == [a, b]
    assert ids(c.get("/api/listings?zone=admin-block&scope=region")) == [b, a]
    assert ids(c.get("/api/listings?zone=north-gate&scope=region")) == [n]
    assert ids(c.get("/api/listings?zone=south-gate&scope=region")) == []
    for q in ("zone=nowhere", "scope=local", "zone=market-road&scope=planet"):
        assert c.get("/api/listings?" + q).status_code == 400


def test_seed_scenarios_listings_get_zones(env):
    _, c, path = env
    c.post("/api/demo/scenarios", json={"preset": "all"})
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM listings WHERE zone IS NULL").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0] > 0
    conn.close()


def test_migration_adds_zones_to_existing_data(tmp_path):
    path = str(tmp_path / "old.db")
    conn = sqlite3.connect(path)
    conn.executescript(OLD_SCHEMA)
    conn.executemany("INSERT INTO users (name, role, approved) VALUES (?,?,1)",
                     [("Central Canteen", "canteen"), ("Some Other Canteen", "canteen"), ("Admin", "admin")])
    for cid in (1, 2):
        conn.execute("INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
                     " pickup_deadline, location, status, created_at) VALUES (?,'Old','1','veg','[]',"
                     "'2099-01-01T00:00:00Z','2099-01-02T00:00:00Z','L','available','2098-12-31T00:00:00Z')",
                     (cid,))
    conn.commit()
    conn.close()
    c = create_app(path, samples=False).test_client()
    rows = {r["canteen_id"]: r for r in c.get("/api/listings").get_json()}
    assert len(rows) == 2
    assert rows[1]["zone"] == "market-road" and rows[2]["zone"] == zones.DEFAULT_ZONE
    users = {u["name"]: u["zone"] for u in c.get("/api/users").get_json()}
    assert users == {"Central Canteen": "market-road", "Some Other Canteen": zones.DEFAULT_ZONE, "Admin": None}
    create_app(path, samples=False)  # idempotent


def test_create_demand(env):
    _, c, _ = env
    r = demand(c, needed_by="2099-01-01T10:00:00+05:30", diet="veg")
    j = r.get_json()
    assert r.status_code == 201
    assert j["zone"] == "admin-block" and j["region"] == "central"   # defaults to agency's zone
    assert j["needed_by"] == "2099-01-01T04:30:00Z" and j["status"] == "open"
    assert j["agency_name"] == "Helping Hands NGO" and j["quantity"] == 20
    assert demand(c, zone="south-gate").get_json()["zone"] == "south-gate"


@pytest.mark.parametrize("override,field", [
    ({"quantity": 0}, "quantity"), ({"quantity": -3}, "quantity"), ({"quantity": 2.5}, "quantity"),
    ({"quantity": "10"}, "quantity"), ({"quantity": True}, "quantity"),
    ({"unit": ""}, "unit"), ({"diet": "vegan"}, "diet"), ({"zone": "mars"}, "zone"),
    ({"needed_by": "2099-01-01T10:00:00"}, "needed_by"), ({"needed_by": hours(-1)}, "needed_by"),
])
def test_demand_validation(env, override, field):
    r = demand(env[1], **override)
    assert r.status_code == 400 and field in r.get_json()["fields"]


def test_demand_permissions(env):
    _, c, path = env
    for uid in (CANTEEN, ADMIN):
        assert demand(c, uid=uid).status_code == 403
    assert c.post("/api/demand", json={}).status_code == 401
    conn = sqlite3.connect(path)
    conn.execute("UPDATE users SET approved = 0 WHERE id = ?", (AG2,))
    conn.commit()
    conn.close()
    assert demand(c, uid=AG2).status_code == 403


def test_close_demand(env):
    _, c, _ = env
    did = demand(c).get_json()["id"]
    assert c.post(f"/api/demand/{did}/close", headers=H(AG2)).status_code == 403
    assert c.post(f"/api/demand/{did}/close", headers=H(CANTEEN)).status_code == 403
    assert c.post("/api/demand/999/close", headers=H(AG1)).status_code == 404
    r = c.post(f"/api/demand/{did}/close", headers=H(AG1))
    assert r.status_code == 200 and r.get_json()["status"] == "closed" and r.get_json()["closed_at"]
    assert c.post(f"/api/demand/{did}/close", headers=H(AG1)).status_code == 409
    assert ids(c.get("/api/demand", headers=H(CANTEEN))) == []


def test_view_demand_filters_and_roles(env):
    _, c, _ = env
    late = demand(c, needed_by=hours(6)).get_json()["id"]                       # admin-block
    soon = demand(c, zone="market-road", needed_by=hours(2)).get_json()["id"]   # central
    north = demand(c, uid=AG2, needed_by=hours(3)).get_json()["id"]             # north-gate
    assert ids(c.get("/api/demand", headers=H(CANTEEN))) == [soon, north, late]
    assert ids(c.get("/api/demand", headers=H(AG2))) == [soon, north, late]
    assert ids(c.get("/api/demand?zone=admin-block", headers=H(CANTEEN))) == [late]
    assert ids(c.get("/api/demand?zone=admin-block&scope=region", headers=H(CANTEEN))) == [late, soon]
    assert ids(c.get("/api/demand?zone=hostel-block&scope=region", headers=H(CANTEEN))) == [north]
    assert c.get("/api/demand?scope=region", headers=H(CANTEEN)).status_code == 400
    assert c.get("/api/demand").status_code == 401


def test_expired_demand_hidden(env):
    _, c, _ = env
    did = demand(c, needed_by=hours(1)).get_json()["id"]
    assert did in ids(c.get("/api/demand", headers=H(CANTEEN)))
    c.post("/api/clock/advance", json={"hours": 2})   # shared simulated clock
    assert did not in ids(c.get("/api/demand", headers=H(CANTEEN)))
    c.post("/api/clock/reset")


def test_no_auto_matching(env):
    _, c, _ = env
    post_listing(c)
    demand(c, zone="market-road", diet="veg")
    claims = c.get("/api/history", headers=H(AG1)).get_json()["claims"]
    assert claims == []
    assert all(x["status"] == "available" for x in c.get("/api/listings").get_json())


def test_clear_all_requires_admin(env):
    _, c, path = env
    post_listing(c)
    demand(c)
    for headers, code in (({}, 401), (H(CANTEEN), 403), (H(AG1), 403)):
        r = c.post("/api/demo/scenarios", json={"preset": "all", "clear_all": True}, headers=headers)
        assert r.status_code == code
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM listings WHERE is_sample = 0").fetchone()[0] == 1
    conn.close()
    # the existing frontend button (no clear_all) still works without admin
    assert c.post("/api/demo/scenarios", json={"preset": "all"}, headers=H(CANTEEN)).status_code == 200
    r = c.post("/api/demo/scenarios", json={"preset": "all", "clear_all": True}, headers=H(ADMIN))
    assert r.status_code == 200
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM listings WHERE is_sample = 0").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM demand_requests").fetchone()[0] == 0
    conn.close()
