"""Server-side role permissions (real sessions): donors post and manage, receivers claim any quantity,
individuals claim only small opted-in batches when approved, with the same checklist, lock and code."""
import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app, plates_in_quantity  # noqa: E402
from test_auth import (  # noqa: E402
    admin_client, approve, csrf, listing_payload, login, make_admin, register, submit_profile,
    uid_for, verify_profile,
)


@pytest.fixture
def real_app(tmp_path, monkeypatch):
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "0")
    monkeypatch.setenv("PLATERELAY_COOKIE_SECURE", "0")
    monkeypatch.setenv("PLATERELAY_ENV", "testing")
    return create_app(str(tmp_path / "perm.db"), samples=False)


def account(app, admin, email, role, approved=True):
    c = app.test_client()
    assert register(c, email, name=email.split("@")[0], role=role).status_code == 201
    if approved:
        assert approve(admin, uid_for(app, email)).status_code == 200
    assert login(c, email).status_code == 200
    return c


def post(c, path, body=None):
    return c.post(path, json=body or {}, headers={"X-CSRF-Token": csrf(c)})


def listing(c, quantity="8 plates", allow=None):
    body = dict(listing_payload(), quantity=quantity)
    if allow is not None:
        body["allow_individual_claims"] = allow
    r = post(c, "/api/listings", body)
    assert r.status_code == 201, r.get_json()
    return r.get_json()


@pytest.fixture
def world(real_app):
    make_admin(real_app)
    admin = admin_client(real_app)
    donor = account(real_app, admin, "donor@example.org", "canteen")
    other_donor = account(real_app, admin, "donor2@example.org", "canteen")
    agency = account(real_app, admin, "agency@example.org", "agency")
    assert submit_profile(agency).status_code == 200
    assert verify_profile(admin, uid_for(real_app, "agency@example.org")).status_code == 200
    person = account(real_app, admin, "person@example.org", "individual")
    return real_app, admin, donor, other_donor, agency, person


def test_plates_parser():
    assert plates_in_quantity("8 plates") == 8
    assert plates_in_quantity("10 meals") == 10
    assert plates_in_quantity("about 12 portions") == 12
    assert plates_in_quantity("3 trays") is None


def test_individual_claim_flag_defaults_off(world):
    _, _, donor, _, _, person = world
    lst = listing(donor)
    assert lst["allow_individual_claims"] is False and lst["individual_claim_eligible"] is False
    r = post(person, f"/api/listings/{lst['id']}/claim", {"checklist_accepted": True})
    assert r.status_code == 403 and "not allowed individuals" in r.get_json()["error"]


def test_individual_claims_small_opted_in_batch_with_lock_and_code(world):
    _, _, donor, _, agency, person = world
    lst = listing(donor, "10 plates", allow=True)
    assert lst["individual_claim_eligible"] is True
    # Same checklist rule as everyone else.
    assert post(person, f"/api/listings/{lst['id']}/claim", {}).status_code == 400
    r = post(person, f"/api/listings/{lst['id']}/claim", {"checklist_accepted": True})
    assert r.status_code == 201 and len(r.get_json()["pickup_code"]) == 4
    code = r.get_json()["pickup_code"]
    # Same single-claim lock: a receiver organisation can no longer claim it.
    assert post(agency, f"/api/listings/{lst['id']}/claim", {"checklist_accepted": True}).status_code == 409
    # The individual sees its own code; the donor confirms pickup with it.
    assert person.get(f"/api/listings/{lst['id']}").get_json()["my_pickup_code"] == code
    assert [x["id"] for x in person.get("/api/my/listings").get_json()] == [lst["id"]]
    assert post(donor, f"/api/listings/{lst['id']}/pickup", {"code": code}).status_code == 200


def test_individual_cannot_claim_more_than_ten_plates_or_unstated_quantity(world):
    _, _, donor, _, _, person = world
    for qty in ("11 plates", "2 trays"):
        lst = listing(donor, qty, allow=True)
        assert lst["individual_claim_eligible"] is False
        r = post(person, f"/api/listings/{lst['id']}/claim", {"checklist_accepted": True})
        assert r.status_code == 403 and "10 plates or fewer" in r.get_json()["error"]


def test_unapproved_individual_cannot_claim(real_app):
    make_admin(real_app)
    admin = admin_client(real_app)
    donor = account(real_app, admin, "d@example.org", "canteen")
    person = account(real_app, admin, "p@example.org", "individual", approved=False)
    lst = listing(donor, "5 plates", allow=True)
    r = post(person, f"/api/listings/{lst['id']}/claim", {"checklist_accepted": True})
    assert r.status_code == 403 and "approved" in r.get_json()["error"]


def test_individual_can_release_own_claim(world):
    _, _, donor, _, _, person = world
    lst = listing(donor, "4 plates", allow=True)
    assert post(person, f"/api/listings/{lst['id']}/claim", {"checklist_accepted": True}).status_code == 201
    r = post(person, f"/api/listings/{lst['id']}/release", {"reason": "Cannot make it"})
    assert r.status_code == 200


def test_receiver_organisation_claims_any_quantity(world):
    _, _, donor, _, agency, _ = world
    lst = listing(donor, "250 plates")
    assert post(agency, f"/api/listings/{lst['id']}/claim", {"checklist_accepted": True}).status_code == 201


def test_only_donors_post_and_only_the_owner_manages(world):
    _, _, donor, other_donor, agency, person = world
    for c in (agency, person):
        assert post(c, "/api/listings", listing_payload()).status_code == 403
    lst = listing(donor)
    assert post(other_donor, f"/api/listings/{lst['id']}/cancel", {"reason": "not mine"}).status_code == 403
    assert post(donor, f"/api/listings/{lst['id']}/cancel", {"reason": "Plans changed"}).status_code == 200


def test_flag_must_be_boolean(world):
    _, _, donor, _, _, _ = world
    r = post(donor, "/api/listings", dict(listing_payload(), allow_individual_claims="yes"))
    assert r.status_code == 400 and "allow_individual_claims" in r.get_json()["fields"]


def test_migration_adds_flag_off_for_existing_listings(real_app):
    conn = sqlite3.connect(real_app.config["DB_PATH"])
    cols = {r[1]: r for r in conn.execute("PRAGMA table_info(listings)")}
    assert "allow_individual_claims" in cols and cols["allow_individual_claims"][4] == "0"
