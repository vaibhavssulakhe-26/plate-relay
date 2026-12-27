"""Individual accounts, food requests for receivers, volunteer offers, and the users-table rebuild.

Runs with real sessions (PLATERELAY_DEMO_AUTH=0), like test_auth.py.
"""
import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402
from test_auth import (  # noqa: E402
    admin_client, approve, csrf, login, make_admin, make_listing, register, submit_profile,
    uid_for, verify_profile,
)


@pytest.fixture
def real_app(tmp_path, monkeypatch):
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "0")
    monkeypatch.setenv("PLATERELAY_COOKIE_SECURE", "0")
    monkeypatch.setenv("PLATERELAY_ENV", "testing")
    return create_app(str(tmp_path / "real.db"), samples=False)


def signed_in(app, email, role, name="Someone", approved=True, admin=None):
    c = app.test_client()
    assert register(c, email, name=name, role=role).status_code == 201
    if approved:
        assert approve(admin, uid_for(app, email)).status_code == 200
    assert login(c, email).status_code == 200
    return c


def post(c, path, body=None):
    return c.post(path, json=body or {}, headers={"X-CSRF-Token": csrf(c)})


def needed_by(hours=4):
    return (datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat()


@pytest.fixture
def world(real_app):
    make_admin(real_app)
    admin = admin_client(real_app)
    canteen = signed_in(real_app, "canteen@example.org", "canteen", "Donor Org", admin=admin)
    agency = signed_in(real_app, "agency@example.org", "agency", "Receiver Org", admin=admin)
    person = signed_in(real_app, "person@example.org", "individual", "A Person", admin=admin)
    return real_app, admin, canteen, agency, person


def test_individual_registration_is_pending_and_never_admin(real_app):
    c = real_app.test_client()
    r = register(c, "me@example.org", name="Me", role="individual")
    assert r.status_code == 201
    j = r.get_json()
    assert j["user"]["role"] == "individual" and j["user"]["approved"] is False and j["requires_approval"]
    assert register(c, "boss@example.org", role="admin").status_code == 400
    assert login(c, "me@example.org").status_code == 200
    assert c.get("/api/me").get_json()["user"]["role"] == "individual"


def test_individual_cannot_post_or_claim(world):
    app, admin, canteen, agency, person = world
    lid = make_listing(canteen).get_json()["id"]
    assert post(person, "/api/listings", {"food_name": "x"}).status_code == 403
    r = post(person, f"/api/listings/{lid}/claim", {"checklist_accepted": True})
    assert r.status_code == 403
    # Individuals browse open listings but never see other parties' listings or claims.
    assert person.get("/api/my/listings").get_json() == []
    assert person.get(f"/api/listings/{lid}").status_code == 200


def test_receivers_request_food_but_donors_do_not(world):
    _, _, canteen, agency, person = world
    body = {"quantity": 2, "unit": "plates", "diet": "veg", "zone": "main-campus", "needed_by": needed_by()}
    r = post(person, "/api/demand", body)
    assert r.status_code == 201 and r.get_json()["requester_role"] == "individual"
    assert post(agency, "/api/demand", body).status_code == 201
    assert post(canteen, "/api/demand", body).status_code == 403
    # Canteens see open requests (to match surplus); requesters can close their own only.
    listed = canteen.get("/api/demand").get_json()
    assert {d["requester_role"] for d in listed} == {"individual", "agency"}
    did = r.get_json()["id"]
    assert post(agency, f"/api/demand/{did}/close").status_code == 403
    assert post(person, f"/api/demand/{did}/close").status_code == 200


def test_unapproved_individual_cannot_request_or_volunteer(real_app):
    make_admin(real_app)
    admin = admin_client(real_app)
    person = signed_in(real_app, "new@example.org", "individual", approved=False, admin=admin)
    body = {"quantity": 1, "unit": "plates", "diet": "any", "needed_by": needed_by()}
    assert post(person, "/api/demand", body).status_code == 403
    assert post(person, "/api/volunteer", {"note": "I can help"}).status_code == 403


def test_volunteer_offers_for_all_three_roles(world):
    _, admin, canteen, agency, person = world
    lid = make_listing(canteen).get_json()["id"]
    for c in (canteen, agency, person):
        r = post(c, "/api/volunteer", {"note": "Can help carry trays at 7 pm", "listing_id": lid})
        assert r.status_code == 201, r.get_json()
    assert post(person, "/api/volunteer", {"note": "again", "listing_id": lid}).status_code == 409
    assert post(person, "/api/volunteer", {"note": ""}).status_code == 400
    assert post(person, "/api/volunteer", {"note": "x", "listing_id": 99999}).status_code == 400
    assert post(person, "/api/volunteer", {"note": "General help on weekends"}).status_code == 201
    mine = person.get("/api/volunteer").get_json()
    assert len(mine) == 2 and all(v["user_role"] == "individual" for v in mine)
    # The canteen sees offers on its own listing; admin sees everything.
    assert len(canteen.get("/api/volunteer").get_json()) == 3
    assert len(admin.get("/api/volunteer").get_json()) == 4
    vid = mine[0]["id"]
    assert post(agency, f"/api/volunteer/{vid}/withdraw").status_code == 403
    assert post(person, f"/api/volunteer/{vid}/withdraw").get_json()["status"] == "withdrawn"
    assert post(person, f"/api/volunteer/{vid}/withdraw").status_code == 409


def test_volunteer_requires_csrf_and_session(world):
    app, _, _, _, person = world
    assert person.post("/api/volunteer", json={"note": "hi"}).status_code == 403  # no CSRF token
    anon = app.test_client()
    assert anon.post("/api/volunteer", json={"note": "hi"}).status_code == 401


def test_claim_rules_unchanged_for_agencies(world):
    app, admin, canteen, agency, person = world
    assert submit_profile(agency).status_code == 200
    assert verify_profile(admin, uid_for(app, "agency@example.org")).status_code == 200
    lid = make_listing(canteen).get_json()["id"]
    r = post(agency, f"/api/listings/{lid}/claim", {"checklist_accepted": True})
    assert r.status_code == 201 and len(r.get_json()["pickup_code"]) == 4


def test_users_table_rebuild_keeps_rows_ids_and_foreign_keys(tmp_path, monkeypatch):
    """A database from before the 'individual' role is rebuilt in place on startup."""
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "1")
    path = str(tmp_path / "old.db")
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('canteen','agency','admin')),
            approved INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, zone TEXT);
        INSERT INTO users (id, name, role, approved) VALUES (1,'Admin','admin',1), (7,'Old Canteen','canteen',1);
    """)
    conn.commit()
    conn.close()
    app = create_app(path, samples=False)
    c = sqlite3.connect(path)
    sql = c.execute("SELECT sql FROM sqlite_master WHERE name = 'users'").fetchone()[0]
    assert "'individual'" in sql
    names = dict(c.execute("SELECT id, name FROM users WHERE id IN (1, 7)").fetchall())
    assert names == {1: "Admin", 7: "Old Canteen"}
    assert c.execute("PRAGMA foreign_key_check").fetchall() == []
    assert {r[1] for r in c.execute("PRAGMA table_info(users)")} >= {"email", "password_hash", "zone"}
    c.close()
    # The old canteen still works (ids kept) and new users get fresh ids.
    client = app.test_client()
    r = client.post("/api/listings", headers={"X-User-Id": "7"}, json={
        "food_name": "Rice", "quantity": "5", "diet": "veg", "allergens": [],
        "prepared_at": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
        "pickup_deadline": needed_by(3), "location": "G1", "checklist_accepted": True})
    assert r.status_code == 201
    assert register(client, "fresh@example.org", role="individual").get_json()["user"]["id"] > 7


def test_fresh_schema_has_clean_user_columns(real_app):
    conn = sqlite3.connect(real_app.config["DB_PATH"])
    types = {r[1]: r[2] for r in conn.execute("PRAGMA table_info(users)")}
    assert types["zone"] == "TEXT" and types["email"] == "TEXT" and types["password_hash"] == "TEXT"
