"""Real (non-demo) authentication and authorization tests.

The legacy suite runs in explicit demo mode (conftest). These tests force
PLATERELAY_DEMO_AUTH=0 and verify server-side sessions, CSRF, lockout and
role boundaries. No production settings are changed.
"""
import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import auth  # noqa: E402
from app import create_app  # noqa: E402


PASSWORD = "password123"
ADMIN_PASSWORD = "adminpass123"


@pytest.fixture
def real_app(tmp_path, monkeypatch):
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "0")
    monkeypatch.setenv("PLATERELAY_COOKIE_SECURE", "0")
    monkeypatch.setenv("PLATERELAY_ENV", "testing")
    return create_app(str(tmp_path / "real.db"), samples=False)


@pytest.fixture
def client(real_app):
    return real_app.test_client()


def db(app):
    conn = sqlite3.connect(app.config["DB_PATH"])
    conn.row_factory = sqlite3.Row
    return conn


def register(c, email, password=PASSWORD, name="Test Canteen", role="canteen"):
    return c.post("/api/register", json={
        "name": name, "email": email, "password": password, "role": role,
    })


def login(c, email, password=PASSWORD):
    return c.post("/api/login", json={"email": email, "password": password})


def csrf(c):
    r = c.get("/api/me")
    assert r.status_code == 200, r.get_json()
    return r.get_json()["csrf_token"]


def make_admin(app, email="admin@example.com", password=ADMIN_PASSWORD):
    conn = db(app)
    try:
        conn.execute(
            "INSERT OR REPLACE INTO users"
            " (name,email,password_hash,role,approved,blocked,zone)"
            " VALUES (?,?,?,?,1,0,?)",
            ("Administrator", email, auth.hash_password(password), "admin", "main-campus"),
        )
        conn.commit()
    finally:
        conn.close()


def admin_client(app):
    c = app.test_client()
    r = login(c, "admin@example.com", ADMIN_PASSWORD)
    assert r.status_code == 200, r.get_json()
    return c


def approve(admin, uid):
    return admin.post(f"/api/users/{uid}/approve",
                     headers={"X-CSRF-Token": csrf(admin)})


def verify_profile(admin, uid):
    return admin.post(f"/api/admin/profiles/{uid}/verify",
                     headers={"X-CSRF-Token": csrf(admin)})


def uid_for(app, email):
    conn = db(app)
    try:
        return conn.execute("SELECT id FROM users WHERE email = ?",
                            (email.strip().lower(),)).fetchone()["id"]
    finally:
        conn.close()


def iso_offset(**kwargs):
    return (datetime.now(timezone.utc) + timedelta(**kwargs)).isoformat()


def listing_payload(food="Test Rice", hours=3):
    return {
        "food_name": food,
        "quantity": "10 plates",
        "diet": "veg",
        "allergens": [],
        "prepared_at": iso_offset(hours=-1),
        "pickup_deadline": iso_offset(hours=hours),
        "location": "Gate 1",
        "checklist_accepted": True,
    }


def make_listing(canteen, food="Test Rice", hours=3):
    return canteen.post("/api/listings", json=listing_payload(food, hours),
                       headers={"X-CSRF-Token": csrf(canteen)})


def submit_profile(agency, org="Helping Hands", reg="NGO-123"):
    return agency.put(
        "/api/profile",
        json={"org_name": org, "registration_number": reg,
              "contact_person": "Contact", "address": "1 Road"},
        headers={"X-CSRF-Token": csrf(agency)},
    )


def claim(agency, lid, checklist=True):
    return agency.post(
        f"/api/listings/{lid}/claim",
        json={"checklist_accepted": checklist},
        headers={"X-CSRF-Token": csrf(agency)},
    )


def test_register_login_logout_me(client):
    r = register(client, "canteen@example.com")
    assert r.status_code == 201
    body = r.get_json()
    assert body["requires_approval"] is True
    assert body["user"]["approved"] is False
    assert "password_hash" not in body["user"]

    r = login(client, "canteen@example.com")
    assert r.status_code == 200
    me = r.get_json()
    assert me["user"]["email"] == "canteen@example.com"
    assert me["user"]["role"] == "canteen"
    assert me["csrf_token"]
    assert "password_hash" not in me["user"]
    assert client.get("/api/me").status_code == 200

    assert client.post("/api/logout").status_code == 200
    assert client.get("/api/me").status_code == 401


def test_registration_validation_and_no_public_admin(client):
    assert register(client, "admin@example.com", role="admin").status_code == 400
    assert register(client, "superadmin@example.com", role="superadmin").status_code == 400
    assert register(client, "not-an-email").status_code == 400
    assert register(client, "weak@example.com", password="short").status_code == 400
    assert register(client, "noname@example.com", name="   ").status_code == 400
    assert register(client, "ok@example.com").status_code == 201


def test_duplicate_email_is_case_insensitive(client):
    assert register(client, "dup@example.com").status_code == 201
    assert register(client, "DUP@Example.com").status_code == 409


def test_passwords_are_hashed_not_plaintext(client, real_app):
    register(client, "hash@example.com")
    conn = db(real_app)
    try:
        stored = conn.execute(
            "SELECT password_hash FROM users WHERE email = ?", ("hash@example.com",)
        ).fetchone()["password_hash"]
    finally:
        conn.close()
    assert stored != PASSWORD
    assert stored.startswith(("scrypt:", "pbkdf2:"))
    assert auth.verify_password(PASSWORD, stored)
    r = login(client, "hash@example.com")
    assert r.status_code == 200
    assert PASSWORD not in r.get_data(as_text=True)


def test_csrf_required_for_state_changing_requests(client, real_app):
    make_admin(real_app)
    register(client, "canteen@example.com")
    admin = admin_client(real_app)
    uid = uid_for(real_app, "canteen@example.com")
    assert approve(admin, uid).status_code == 200
    assert login(client, "canteen@example.com").status_code == 200

    payload = listing_payload()
    assert client.post("/api/listings", json=payload).status_code == 403
    assert client.post("/api/listings", json=payload,
                      headers={"X-CSRF-Token": "wrong"}).status_code == 403
    ok = client.post("/api/listings", json=payload,
                    headers={"X-CSRF-Token": csrf(client)})
    assert ok.status_code == 201


def test_unapproved_canteen_cannot_list_until_approved(client, real_app):
    make_admin(real_app)
    register(client, "pending@example.com")
    admin = admin_client(real_app)
    uid = uid_for(real_app, "pending@example.com")

    assert login(client, "pending@example.com").status_code == 200
    denied = client.post("/api/listings", json=listing_payload(),
                        headers={"X-CSRF-Token": csrf(client)})
    assert denied.status_code == 403

    assert approve(admin, uid).status_code == 200
    assert client.post("/api/listings", json=listing_payload(),
                      headers={"X-CSRF-Token": csrf(client)}).status_code == 201


def test_unverified_agency_cannot_claim_until_admin_verifies(client, real_app):
    make_admin(real_app)

    # Approved canteen creates a live listing.
    register(client, "canteen2@example.com")
    admin = admin_client(real_app)
    cu = uid_for(real_app, "canteen2@example.com")
    assert approve(admin, cu).status_code == 200
    assert login(client, "canteen2@example.com").status_code == 200
    created = make_listing(client)
    assert created.status_code == 201
    lid = created.get_json()["id"]

    # Agency is approved but its profile is not verified.
    register(client, "agency@example.com", role="agency")
    au = uid_for(real_app, "agency@example.com")
    assert approve(admin, au).status_code == 200
    assert login(client, "agency@example.com").status_code == 200
    assert claim(client, lid).status_code == 403

    # Submit the typed profile, then admin verifies it.
    assert submit_profile(client).status_code == 200
    assert verify_profile(admin, au).status_code == 200
    assert claim(client, lid).status_code == 201


def test_role_permissions_are_enforced(client, real_app):
    make_admin(real_app)
    register(client, "canteen3@example.com")
    admin = admin_client(real_app)
    cu = uid_for(real_app, "canteen3@example.com")
    assert approve(admin, cu).status_code == 200
    assert login(client, "canteen3@example.com").status_code == 200

    # Canteen cannot use admin-only or other-role operations.
    assert client.get("/api/users").status_code == 403
    assert client.get("/api/admin/profiles").status_code == 403
    assert client.post(f"/api/users/{cu}/block",
                      headers={"X-CSRF-Token": csrf(client)}).status_code == 403

    created = make_listing(client)
    assert created.status_code == 201
    lid = created.get_json()["id"]
    assert client.post(f"/api/listings/{lid}/claim",
                      json={"checklist_accepted": True},
                      headers={"X-CSRF-Token": csrf(client)}).status_code == 403

    # Admin can use the directory and moderation endpoints.
    assert admin.get("/api/users").status_code == 200
    assert admin.get("/api/admin/profiles").status_code == 200
    assert admin.post(f"/api/users/{cu}/block",
                     headers={"X-CSRF-Token": csrf(admin)}).status_code == 200


def test_admin_cli_provisions_admin(real_app, monkeypatch):
    monkeypatch.setenv("PLATERELAY_ADMIN_EMAIL", "cliadmin@example.com")
    monkeypatch.setenv("PLATERELAY_ADMIN_PASSWORD", "clipass123")
    runner = real_app.test_cli_runner()
    result = runner.invoke(args=[
        "create-admin", "--email", "cliadmin@example.com", "--name", "CLI Admin",
    ])
    assert result.exit_code == 0, result.output
    c = real_app.test_client()
    assert login(c, "cliadmin@example.com", "clipass123").status_code == 200
    assert c.get("/api/users").status_code == 200


def test_login_rotates_session_and_invalidates_old_token(client, real_app):
    make_admin(real_app)
    register(client, "rotate@example.com")
    admin = admin_client(real_app)
    assert approve(admin, uid_for(real_app, "rotate@example.com")).status_code == 200

    assert login(client, "rotate@example.com").status_code == 200
    old_value = client.get_cookie(auth.SESSION_COOKIE_NAME).value

    assert login(client, "rotate@example.com").status_code == 200
    new_value = client.get_cookie(auth.SESSION_COOKIE_NAME).value
    assert new_value != old_value

    old_client = real_app.test_client()
    old_client.set_cookie(auth.SESSION_COOKIE_NAME, old_value)
    assert old_client.get("/api/me").status_code == 401


def test_logout_revokes_server_side_session(client, real_app):
    make_admin(real_app)
    register(client, "logout@example.com")
    admin = admin_client(real_app)
    assert approve(admin, uid_for(real_app, "logout@example.com")).status_code == 200
    assert login(client, "logout@example.com").status_code == 200
    value = client.get_cookie(auth.SESSION_COOKIE_NAME).value

    assert client.post("/api/logout").status_code == 200
    replay = real_app.test_client()
    replay.set_cookie(auth.SESSION_COOKIE_NAME, value)
    assert replay.get("/api/me").status_code == 401


def test_expired_session_rejected(client, real_app):
    make_admin(real_app)
    register(client, "expire@example.com")
    admin = admin_client(real_app)
    assert approve(admin, uid_for(real_app, "expire@example.com")).status_code == 200
    assert login(client, "expire@example.com").status_code == 200

    conn = db(real_app)
    try:
        conn.execute("UPDATE sessions SET expires_at = '2000-01-01T00:00:00Z'")
        conn.commit()
    finally:
        conn.close()
    assert client.get("/api/me").status_code == 401


def test_login_lockout_then_unlock(client, real_app):
    register(client, "canteen-lock@example.com")
    c = real_app.test_client()
    for _ in range(4):
        assert c.post("/api/login", json={
            "email": "nobody@example.com", "password": "wrongpass",
        }).status_code == 401
    assert c.post("/api/login", json={
        "email": "nobody@example.com", "password": "wrongpass",
    }).status_code == 429

    # The IP lock also blocks the correct password from the same client.
    assert login(client, "canteen-lock@example.com").status_code == 429

    conn = db(real_app)
    try:
        conn.execute("DELETE FROM auth_throttles")
        conn.commit()
    finally:
        conn.close()
    assert login(client, "canteen-lock@example.com").status_code == 200


def test_blocked_account_cannot_login(client, real_app):
    make_admin(real_app)
    register(client, "blocked@example.com")
    admin = admin_client(real_app)
    uid = uid_for(real_app, "blocked@example.com")
    assert approve(admin, uid).status_code == 200
    assert login(client, "blocked@example.com").status_code == 200

    assert admin.post(f"/api/users/{uid}/block",
                     headers={"X-CSRF-Token": csrf(admin)}).status_code == 200
    assert login(real_app.test_client(), "blocked@example.com").status_code == 403


def test_login_cross_origin_rejected(client):
    register(client, "origin@example.com")
    r = client.post(
        "/api/login",
        json={"email": "origin@example.com", "password": PASSWORD},
        headers={"Origin": "https://evil.example"},
    )
    assert r.status_code == 403
    assert login(client, "origin@example.com").status_code == 200


def test_real_mode_requires_sessions_for_reads(client, real_app):
    assert client.get("/api/listings").status_code == 401
    assert client.get("/api/batches").status_code == 401
    assert client.get("/api/clock").status_code == 401
    assert client.get("/api/users").status_code == 401
    assert client.get("/api/me").status_code == 401
    # X-User-Id is not trusted in production mode.
    assert client.get("/api/listings", headers={"X-User-Id": "2"}).status_code == 401


def test_demo_mode_is_opt_in_and_off_in_production(tmp_path, monkeypatch):
    monkeypatch.setenv("PLATERELAY_ENV", "testing")
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "1")
    monkeypatch.setenv("PLATERELAY_COOKIE_SECURE", "0")
    demo_app = create_app(str(tmp_path / "demo.db"), samples=False)
    dc = demo_app.test_client()
    assert dc.get("/api/auth/status").get_json()["demo_mode"] is True
    assert dc.get("/api/listings", headers={"X-User-Id": "2"}).status_code == 200
    assert dc.get("/api/users").status_code == 200  # explicit legacy demo behavior

    monkeypatch.setenv("PLATERELAY_ENV", "production")
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "1")
    prod_app = create_app(str(tmp_path / "prod.db"), samples=False)
    pc = prod_app.test_client()
    assert pc.get("/api/auth/status").get_json()["demo_mode"] is False
    assert pc.get("/api/listings", headers={"X-User-Id": "2"}).status_code == 401


def test_directory_counts_are_public_aggregate(client, real_app):
    make_admin(real_app)
    register(client, "counts@example.com")
    r = client.get("/api/directory-counts")
    assert r.status_code == 200
    data = r.get_json()
    assert set(data["users"]) == {"canteen", "agency", "admin", "individual"}
    assert "email" not in data and "name" not in data and "id" not in data


def test_agency_cannot_see_other_agencies_claims(client, real_app):
    make_admin(real_app)

    register(client, "canteen4@example.com")
    admin = admin_client(real_app)
    cu = uid_for(real_app, "canteen4@example.com")
    assert approve(admin, cu).status_code == 200
    assert login(client, "canteen4@example.com").status_code == 200
    lid = make_listing(client).get_json()["id"]

    register(client, "agencyA@example.com", role="agency")
    au = uid_for(real_app, "agencyA@example.com")
    assert approve(admin, au).status_code == 200
    assert login(client, "agencyA@example.com").status_code == 200
    assert submit_profile(client).status_code == 200
    assert verify_profile(admin, au).status_code == 200
    won = claim(client, lid)
    assert won.status_code == 201
    claim_id = won.get_json()["claim_id"]
    code = won.get_json()["pickup_code"]

    register(client, "agencyB@example.com", role="agency")
    bu = uid_for(real_app, "agencyB@example.com")
    assert approve(admin, bu).status_code == 200
    assert login(client, "agencyB@example.com").status_code == 200
    assert submit_profile(client).status_code == 200
    assert verify_profile(admin, bu).status_code == 200

    history = client.get("/api/history").get_json()
    claims = history.get("claims") or []
    assert all(item.get("id") != claim_id for item in claims)
    serialized = str(history)
    assert code not in serialized


def test_session_tokens_are_stored_hashed(client, real_app):
    make_admin(real_app)
    register(client, "tokenhash@example.com")
    admin = admin_client(real_app)
    assert approve(admin, uid_for(real_app, "tokenhash@example.com")).status_code == 200
    assert login(client, "tokenhash@example.com").status_code == 200

    raw = client.get_cookie(auth.SESSION_COOKIE_NAME).value
    conn = db(real_app)
    try:
        user_id = conn.execute("SELECT id FROM users WHERE email = ?",
                              ("tokenhash@example.com",)).fetchone()["id"]
        row = conn.execute("SELECT token_hash, csrf_token FROM sessions WHERE user_id = ?",
                          (user_id,)).fetchone()
    finally:
        conn.close()
    assert row["token_hash"] != raw
    assert row["token_hash"] == auth.token_hash(raw)
    assert row["csrf_token"] != raw


def test_session_cookie_flags(real_app, tmp_path, monkeypatch):
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "0")
    monkeypatch.setenv("PLATERELAY_ENV", "testing")
    monkeypatch.setenv("PLATERELAY_COOKIE_SECURE", "1")
    app = create_app(str(tmp_path / "secure.db"), samples=False)
    c = app.test_client()
    assert c.post("/api/register", json={
        "name": "Secure Canteen", "email": "secure@example.com",
        "password": PASSWORD, "role": "canteen",
    }).status_code == 201
    r = c.post("/api/login", json={"email": "secure@example.com", "password": PASSWORD})
    assert r.status_code == 200
    cookie = r.headers.get("Set-Cookie", "")
    assert "HttpOnly" in cookie
    assert "Secure" in cookie
    assert "SameSite=Lax" in cookie


def test_rejected_profile_blocks_claim(client, real_app):
    make_admin(real_app)
    register(client, "canteen5@example.com")
    admin = admin_client(real_app)
    cu = uid_for(real_app, "canteen5@example.com")
    assert approve(admin, cu).status_code == 200
    assert login(client, "canteen5@example.com").status_code == 200
    lid = make_listing(client).get_json()["id"]

    register(client, "agency-reject@example.com", role="agency")
    au = uid_for(real_app, "agency-reject@example.com")
    assert approve(admin, au).status_code == 200
    assert login(client, "agency-reject@example.com").status_code == 200
    assert submit_profile(client).status_code == 200
    rejected = admin.post(
        f"/api/admin/profiles/{au}/reject",
        json={"reason": "Incomplete documentation"},
        headers={"X-CSRF-Token": csrf(admin)},
    )
    assert rejected.status_code == 200
    assert claim(client, lid).status_code == 403
