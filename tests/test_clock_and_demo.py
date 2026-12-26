import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import clock  # noqa: E402
import db  # noqa: E402
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, act, hours  # noqa: E402


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "clock.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(uid):
    return {"X-User-Id": str(uid)}


def test_clock_defaults_to_live_time(env):
    app, c, path = env
    state = c.get("/api/clock").get_json()
    assert state["simulation_mode"] is False
    assert state["simulated_time"] is None
    assert state["offset_seconds"] == 0
    current = clock.parse_utc(state["current_time"])
    real = clock.parse_utc(state["real_time"])
    assert abs((current - real).total_seconds()) < 2
    with app.app_context():
        assert abs((db.utcnow() - datetime.now(timezone.utc)).total_seconds()) < 2
    conn = db.connect(path)
    assert abs((clock.now(conn) - datetime.now(timezone.utc)).total_seconds()) < 2
    conn.close()


def test_clock_advance_and_reset_shared_across_app(env):
    app, c, path = env
    r1 = c.post("/api/clock/advance", json={"minutes": 15})
    assert r1.status_code == 200
    s1 = r1.get_json()
    assert s1["simulation_mode"] is True
    assert s1["simulated_time"] == s1["current_time"]
    assert 895 <= s1["offset_seconds"] <= 905

    r2 = c.post("/api/clock/advance", json={"hours": 1})
    assert r2.status_code == 200
    s2 = r2.get_json()
    t1 = clock.parse_utc(s1["current_time"])
    t2 = clock.parse_utc(s2["current_time"])
    assert (t2 - t1) == timedelta(hours=1)

    with app.app_context():
        assert db.utcnow() == t2
        assert clock.now() == t2

    # Shared state persists across fresh app instance against the same DB
    app2 = create_app(path)
    s_reload = app2.test_client().get("/api/clock").get_json()
    assert s_reload["simulation_mode"] is True
    assert s_reload["current_time"] == s2["current_time"]

    # Reset restores live time
    r_reset = c.post("/api/clock/reset")
    assert r_reset.status_code == 200
    sr = r_reset.get_json()
    assert sr["simulation_mode"] is False
    assert sr["simulated_time"] is None
    assert sr["offset_seconds"] == 0
    with app.app_context():
        assert abs((db.utcnow() - datetime.now(timezone.utc)).total_seconds()) < 2


@pytest.mark.parametrize("body", [
    {},
    {"minutes": 0},
    {"minutes": -15},
    {"hours": "1"},
    {"minutes": True},
    {"hours": 10**9},
])
def test_clock_advance_validation(env, body):
    _, c, _ = env
    assert c.post("/api/clock/advance", json=body).status_code == 400


def test_clock_advance_non_json(env):
    _, c, _ = env
    assert c.post("/api/clock/advance", data="nope").status_code == 400


def test_clock_set_and_pickup_window_integration(env):
    _, c, _ = env
    base = datetime(2026, 12, 27, 10, 0, 0, tzinfo=timezone.utc)
    r = c.post("/api/clock/set", json={"time": base.isoformat()})
    assert r.status_code == 200
    assert r.get_json()["current_time"] == "2026-12-27T10:00:00Z"

    # Invalid time rejected
    assert c.post("/api/clock/set", json={"time": "2026-12-27T10:00:00"}).status_code == 400

    # Create a listing whose pickup window opens in +15m and closes in +45m
    created = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Poha",
        "quantity": "15 plates",
        "diet": "veg",
        "allergens": [],
        "prepared_at": (base - timedelta(minutes=15)).isoformat(),
        "pickup_start": (base + timedelta(minutes=15)).isoformat(),
        "pickup_deadline": (base + timedelta(minutes=45)).isoformat(),
        "location": "Main Counter",
        "checklist_accepted": True,
    })
    assert created.status_code == 201
    listing = created.get_json()
    assert listing["created_at"] == "2026-12-27T10:00:00Z"

    code = act(c, listing["id"], "claim", AG1).get_json()["pickup_code"]
    # Before pickup_start: blocked
    assert act(c, listing["id"], "pickup", CANTEEN, code=code).status_code == 409

    # Advance +15m: pickup window opens and collection succeeds
    c.post("/api/clock/advance", json={"minutes": 15})
    assert act(c, listing["id"], "pickup", CANTEEN, code=code).status_code == 200


def test_jump_to_expiry_expires_earliest_batch_step_by_step(env):
    _, c, path = env
    assert c.post("/api/clock/jump-to-expiry").status_code == 409

    base = datetime(2026, 12, 27, 12, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})

    def create_at(name, mins):
        r = c.post("/api/listings", headers=H(CANTEEN), json={
            "food_name": name,
            "quantity": "10",
            "diet": "veg",
            "allergens": [],
            "prepared_at": (base - timedelta(minutes=30)).isoformat(),
            "pickup_deadline": (base + timedelta(minutes=mins)).isoformat(),
            "location": "Gate 1",
            "checklist_accepted": True,
        })
        assert r.status_code == 201
        return r.get_json()["id"]

    l_soon = create_at("Soon batch", 30)
    l_claimed = create_at("Claimed batch", 60)
    l_late = create_at("Late batch", 120)
    act(c, l_claimed, "claim", AG1)

    # First jump expires only l_soon
    j1 = c.post("/api/clock/jump-to-expiry").get_json()
    assert j1["simulation_mode"] is True
    assert j1["jumped_to_listing_id"] == l_soon
    assert j1["expired_count"] == 1
    assert j1["current_time"] == "2026-12-27T12:30:01Z"
    assert [x["id"] for x in c.get("/api/listings").get_json()] == [l_late]

    # Second jump expires l_claimed and marks its active claim missed
    j2 = c.post("/api/clock/jump-to-expiry").get_json()
    assert j2["jumped_to_listing_id"] == l_claimed
    assert j2["expired_count"] == 1
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT status FROM claims WHERE listing_id = ?", (l_claimed,)).fetchone()[0] == "missed"
    conn.close()

    # Third jump expires l_late
    j3 = c.post("/api/clock/jump-to-expiry").get_json()
    assert j3["jumped_to_listing_id"] == l_late
    assert j3["expired_count"] == 1
    assert c.post("/api/clock/jump-to-expiry").status_code == 409


def test_list_and_load_all_demo_scenarios(env):
    _, c, path = env
    meta = c.get("/api/demo/scenarios").get_json()
    assert "mock" in meta["mock_data_notice"].lower()
    assert {p["id"] for p in meta["presets"]} == {
        "all", "active_surplus", "competing_claims", "missed_pickup", "expired_batch"
    }

    # Create a custom user listing to ensure Load Demo Scenarios preserves non-sample data
    custom = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Custom Manual Batch",
        "quantity": "8 bowls",
        "diet": "veg",
        "allergens": [],
        "prepared_at": hours(-1),
        "pickup_deadline": hours(5),
        "location": "Gate 3",
        "checklist_accepted": True,
    }).get_json()
    assert custom["is_sample"] is False

    # Advance clock first, then load demo scenarios -> clock resets cleanly
    c.post("/api/clock/advance", json={"hours": 2})
    res = c.post("/api/demo/scenarios", json={"preset": "all"})
    assert res.status_code == 200
    body = res.get_json()
    assert body["preset"] == "all"
    assert body["is_sample_data"] is True
    assert "does not certify food safety" in body["mock_data_notice"]
    assert body["clock"]["simulation_mode"] is False
    assert body["summary"]["listings_created"] == 5

    # Active sample listings + custom listing appear in /api/listings, expired ones do not
    live = c.get("/api/listings").get_json()
    live_names = [x["food_name"] for x in live]
    assert "[SAMPLE] Vegetable Biryani & Raita" in live_names
    assert "[SAMPLE] Packaged Whole-Wheat Sandwiches" in live_names
    assert "Custom Manual Batch" in live_names
    assert all("Expired Batch" not in n and "Missed Pickup" not in n for n in live_names)
    for item in live:
        if item["food_name"].startswith("[SAMPLE]"):
            assert item["is_sample"] is True

    # Stats reflect available (2 sample + 1 custom), claimed (1), expired (2), and missed_claims (1)
    stats = c.get("/api/stats").get_json()
    assert stats["listings"]["available"] == 3
    assert stats["listings"]["claimed"] == 1
    assert stats["listings"]["expired"] == 2
    assert stats["missed_claims"] == 1

    # Admin history includes competing claim conflict and missed pickup events without leaking codes or DEMO-
    hist_resp = c.get("/api/history", headers=H(ADMIN))
    hist_text = hist_resp.get_data(as_text=True)
    assert "DEMO-" not in hist_text
    assert "pickup_code" not in hist_text
    hist = hist_resp.get_json()
    assert any(e["type"] == "claim_conflict" for e in hist["events"])
    assert any(e["type"] == "missed" for e in hist["events"])

    # Reloading demo scenarios does not duplicate sample listings and keeps custom listing
    c.post("/api/demo/scenarios", json={"preset": "all"})
    conn = sqlite3.connect(path)
    sample_count = conn.execute("SELECT COUNT(*) FROM listings WHERE is_sample = 1").fetchone()[0]
    custom_count = conn.execute("SELECT COUNT(*) FROM listings WHERE is_sample = 0").fetchone()[0]
    conn.close()
    assert sample_count == 5
    assert custom_count == 1


@pytest.mark.parametrize("preset,expected_count", [
    ("active_surplus", 2),
    ("competing_claims", 1),
    ("missed_pickup", 1),
    ("expired_batch", 1),
])
def test_individual_demo_presets(env, preset, expected_count):
    _, c, _ = env
    r = c.post("/api/demo/scenarios", json={"preset": preset})
    assert r.status_code == 200
    assert r.get_json()["summary"]["listings_created"] == expected_count


def test_demo_scenarios_validation(env):
    _, c, _ = env
    assert c.post("/api/demo/scenarios", json={"preset": "unknown"}).status_code == 400
    assert c.post("/api/demo/scenarios", json={"reset_clock": "yes"}).status_code == 400
    assert c.post("/api/demo/scenarios", json={"clear_all": 1}).status_code == 400


def test_judge_end_to_end_demo_flow(env):
    _, c, _ = env
    c.post("/api/demo/scenarios", json={"preset": "all"})
    # Jump to expiry expires the earliest active sample batch (Vegetable Biryani & Raita)
    j = c.post("/api/clock/jump-to-expiry").get_json()
    assert "Vegetable Biryani" in j["jumped_to_food_name"]
    live_names = [x["food_name"] for x in c.get("/api/listings").get_json()]
    assert "[SAMPLE] Vegetable Biryani & Raita" not in live_names
    assert "[SAMPLE] Packaged Whole-Wheat Sandwiches" in live_names

    # Advance +15m then check Sandwiches window is open
    c.post("/api/clock/advance", json={"minutes": 15})
    sandwich = next(x for x in c.get("/api/listings").get_json() if "Sandwiches" in x["food_name"])
    code = act(c, sandwich["id"], "claim", AG2).get_json()["pickup_code"]
    assert act(c, sandwich["id"], "pickup", 3, code=code).status_code == 200
