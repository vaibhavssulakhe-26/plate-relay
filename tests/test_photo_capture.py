"""In-app photo capture: photos must carry the device location; the server stamps its own time."""
import base64
import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402
from test_flow import AG1, CANTEEN, act, hours  # noqa: E402

JPG = b"\xff\xd8\xff\xe0" + b"\x00" * 200
PHOTO = "data:image/jpeg;base64," + base64.b64encode(JPG).decode()
LOC = {"lat": 12.971634, "lng": 77.594562, "accuracy_m": 18.4}


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "p.db")
    app = create_app(path)
    return app.test_client(), path


def post(c, **kw):
    b = {"food_name": "Rice", "quantity": "5", "diet": "veg", "allergens": [], "prepared_at": hours(-1),
         "pickup_deadline": hours(3), "location": "G1", "checklist_accepted": True}
    b.update(kw)
    return c.post("/api/listings", json=b, headers={"X-User-Id": str(CANTEEN)})


def test_photo_without_location_is_rejected(env):
    c, _ = env
    r = post(c, photo=PHOTO)
    assert r.status_code == 400
    assert "photo_location" in r.get_json()["fields"]
    assert c.get("/api/listings").get_json() == []


@pytest.mark.parametrize("loc", [
    "12.9,77.5", [12.9, 77.5], {"lat": 12.9}, {"lng": 77.5},
    {"lat": 91, "lng": 0}, {"lat": 0, "lng": 181}, {"lat": True, "lng": 0},
    {"lat": "12.9", "lng": "77.5"}, {"lat": 12.9, "lng": 77.5, "accuracy_m": -1},
    {"lat": 12.9, "lng": 77.5, "accuracy_m": "10"},
])
def test_bad_locations_rejected(env, loc):
    c, _ = env
    r = post(c, photo=PHOTO, photo_location=loc)
    assert r.status_code == 400 and "photo_location" in r.get_json()["fields"]


def test_location_without_photo_rejected(env):
    c, _ = env
    r = post(c, photo_location=LOC)
    assert r.status_code == 400 and "photo_location" in r.get_json()["fields"]


def test_capture_stored_with_server_time_and_approximate_location(env):
    c, path = env
    before = datetime.now(timezone.utc) - timedelta(seconds=2)
    # A client-supplied time is ignored: the server records when it received the photo.
    r = post(c, photo=PHOTO, photo_location=dict(LOC, timestamp="2001-01-01T00:00:00Z"),
             photo_captured_at="2001-01-01T00:00:00Z")
    assert r.status_code == 201
    j = r.get_json()
    cap = j["photo_capture"]
    assert cap["label"] == "Captured in app" and cap["source"] == "in_app_camera"
    stamped = datetime.fromisoformat(cap["captured_at"].replace("Z", "+00:00"))
    assert before <= stamped <= datetime.now(timezone.utc) + timedelta(seconds=2)
    # Approximate only (~1 km) in the API; ~110 m in the database; precise fix not kept.
    assert (cap["approx_lat"], cap["approx_lng"]) == (12.97, 77.59)
    assert cap["accuracy_m"] == 18.4
    assert "verified" not in str(cap).lower().replace("does not verify", "")
    row = sqlite3.connect(path).execute(
        "SELECT photo_lat, photo_lng, photo_source, photo_captured_at FROM listings WHERE id = ?", (j["id"],)).fetchone()
    assert row[:3] == (12.972, 77.595, "in_app_camera") and row[3] == cap["captured_at"]
    # The same details appear on list and detail reads.
    assert c.get("/api/listings").get_json()[0]["photo_capture"] == cap
    assert c.get("/api/listings/%d" % j["id"]).get_json()["photo_capture"] == cap


def test_posting_without_photo_still_works(env):
    c, _ = env
    r = post(c)
    assert r.status_code == 201
    assert r.get_json()["photo_capture"] is None and r.get_json()["photo_url"] is None


def test_capture_does_not_change_claim_rules(env):
    c, _ = env
    lid = post(c, photo=PHOTO, photo_location=LOC).get_json()["id"]
    r = act(c, lid, "claim", AG1)
    assert r.status_code == 201 and len(r.get_json()["pickup_code"]) == 4
