import os
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402

CANTEEN, UNAPPROVED, AGENCY = 2, 4, 5


@pytest.fixture
def client(tmp_path):
    return create_app(str(tmp_path / "t.db")).test_client()


def hours(h):
    return (datetime.now(timezone.utc) + timedelta(hours=h)).isoformat()


def payload(**kw):
    p = {"food_name": "Rice", "quantity": "10 plates", "diet": "veg",
         "allergens": ["nuts"], "prepared_at": hours(-1),
         "pickup_deadline": hours(2), "location": "Gate 1",
         "checklist_accepted": True}
    p.update(kw)
    return p


def post(client, body, uid=CANTEEN):
    return client.post("/api/listings", json=body, headers={"X-User-Id": str(uid)})


def test_health_and_index(client):
    assert client.get("/api/health").get_json() == {"status": "ok"}
    assert b"PlateRelay" in client.get("/").data


def test_users_seeded(client):
    roles = {u["role"] for u in client.get("/api/users").get_json()}
    assert roles == {"admin", "canteen", "agency"}


def test_create_listing(client):
    r = post(client, payload(pickup_deadline="2099-01-01T12:00:00+05:30"))
    assert r.status_code == 201
    body = r.get_json()
    assert body["status"] == "available"
    assert body["pickup_deadline"] == "2099-01-01T06:30:00Z"  # stored as UTC
    assert body["allergens"] == ["nuts"]


@pytest.mark.parametrize("override", [
    {"food_name": ""},
    {"diet": "vegan"},
    {"allergens": "nuts"},
    {"pickup_deadline": "2099-01-01T12:00:00"},  # no offset
    {"pickup_deadline": "garbage"},
    {"pickup_deadline": hours(-5)},              # past
    {"prepared_at": hours(5)},                   # after deadline
])
def test_validation_errors(client, override):
    r = post(client, payload(**override))
    assert r.status_code == 400
    assert "error" in r.get_json() and r.get_json()["fields"]


def test_non_json_body(client):
    r = client.post("/api/listings", data="x", headers={"X-User-Id": str(CANTEEN)})
    assert r.status_code == 400


def test_role_checks(client):
    assert post(client, payload(), uid=AGENCY).status_code == 403
    assert post(client, payload(), uid=UNAPPROVED).status_code == 403
    assert post(client, payload(), uid=999).status_code == 401
    assert client.post("/api/listings", json=payload()).status_code == 401


def test_ordering_earliest_deadline_first(client):
    for name, h in [("late", 5), ("soon", 1), ("mid", 3)]:
        assert post(client, payload(food_name=name, pickup_deadline=hours(h))).status_code == 201
    names = [l["food_name"] for l in client.get("/api/listings").get_json()]
    assert names == ["soon", "mid", "late"]


def test_expired_listings_hidden(client, tmp_path):
    import db
    import rules
    app = create_app(str(tmp_path / "e.db"))
    c = app.test_client()
    assert post(c, payload(food_name="keep")).status_code == 201
    assert post(c, payload(food_name="gone")).status_code == 201
    # Push one listing's deadline into the past directly in the DB.
    conn = db.connect(str(tmp_path / "e.db"))
    conn.execute("UPDATE listings SET pickup_deadline = ? WHERE food_name = 'gone'",
                 (db.iso(datetime.now(timezone.utc) - timedelta(minutes=1)),))
    conn.commit()
    assert [l["food_name"] for l in c.get("/api/listings").get_json()] == ["keep"]
    status = conn.execute("SELECT status FROM listings WHERE food_name='gone'").fetchone()[0]
    assert status == "expired"
    assert rules.expire_listings(conn) == 0  # idempotent
    conn.close()
