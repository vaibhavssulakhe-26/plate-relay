import os
import sqlite3
import sys
import threading
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402
from app import create_app  # noqa: E402

ADMIN, CANTEEN, CANTEEN2, UNAPPROVED, AG1, AG2 = 1, 2, 3, 4, 5, 6


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "f.db")
    app = create_app(path)
    return app, app.test_client(), path


def hours(h):
    return (datetime.now(timezone.utc) + timedelta(hours=h)).isoformat()


def make(client, h=2, uid=CANTEEN):
    r = client.post("/api/listings", headers={"X-User-Id": str(uid)}, json={
        "food_name": "Rice", "quantity": "5", "diet": "veg", "allergens": [],
        "prepared_at": hours(-1), "pickup_deadline": hours(h), "location": "G1",
        "checklist_accepted": True})
    assert r.status_code == 201
    return r.get_json()["id"]


def act(client, lid, action, uid, **body):
    if action == "claim":
        body.setdefault("checklist_accepted", True)  # claiming now requires the agency checklist
    return client.post(f"/api/listings/{lid}/{action}", headers={"X-User-Id": str(uid)}, json=body)


def sql(path, query, args=()):
    c = sqlite3.connect(path)
    c.execute(query, args)
    c.commit()
    c.close()


def past_deadline(path, lid):
    sql(path, "UPDATE listings SET pickup_deadline = ? WHERE id = ?",
        (db.iso(datetime.now(timezone.utc) - timedelta(minutes=1)), lid))


def status(client, lid, path=None):
    c = sqlite3.connect(path)
    s = c.execute("SELECT status FROM listings WHERE id=?", (lid,)).fetchone()[0]
    c.close()
    return s


def test_claim_success_code_only_to_claimer(env):
    _, c, path = env
    lid = make(c)
    r = act(c, lid, "claim", AG1)
    assert r.status_code == 201
    code = r.get_json()["pickup_code"]
    assert len(code) == 4 and code.isdigit()
    assert status(c, lid, path) == "claimed"
    # not exposed in listing data, nor to other roles' history
    assert code not in c.get("/api/listings").get_data(as_text=True)
    for uid in (CANTEEN, AG2, ADMIN):
        h = c.get("/api/history", headers={"X-User-Id": str(uid)})
        assert code not in h.get_data(as_text=True)
    mine = c.get("/api/history", headers={"X-User-Id": str(AG1)}).get_json()
    assert mine["claims"][0]["pickup_code"] == code


def test_claim_permissions_and_states(env):
    _, c, path = env
    lid = make(c)
    assert act(c, lid, "claim", CANTEEN).status_code == 403
    assert act(c, lid, "claim", ADMIN).status_code == 403
    assert act(c, 999, "claim", AG1).status_code == 404
    sql(path, "UPDATE users SET approved = 0 WHERE id = ?", (AG1,))
    assert act(c, lid, "claim", AG1).status_code == 403
    sql(path, "UPDATE users SET approved = 1, blocked = 1 WHERE id = ?", (AG1,))
    assert act(c, lid, "claim", AG1).status_code == 403
    assert act(c, lid, "claim", AG2).status_code == 201
    assert act(c, lid, "claim", AG1).status_code in (403, 409)
    lid2 = make(c)
    past_deadline(path, lid2)
    assert act(c, lid2, "claim", AG2).status_code == 409  # expired


def test_two_agencies_claim_at_once(env):
    app, _, path = env
    lid = make(app.test_client())
    barrier = threading.Barrier(2)
    results = []

    def go(uid):
        client = app.test_client()  # own request -> own SQLite connection
        barrier.wait()
        results.append((uid, act(client, lid, "claim", uid).status_code))

    ts = [threading.Thread(target=go, args=(u,)) for u in (AG1, AG2)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(code for _, code in results) == [201, 409]
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM claims WHERE listing_id=? AND status='active'", (lid,)).fetchone()[0] == 1
    conn.close()


def test_unique_active_claim_index(env):
    _, c, path = env
    lid = make(c)
    conn = sqlite3.connect(path)
    ins = "INSERT INTO claims (listing_id, agency_id, status, pickup_code, created_at) VALUES (?,?,?,?,'x')"
    conn.execute(ins, (lid, AG1, "active", "1111"))
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(ins, (lid, AG2, "active", "2222"))
    conn.execute(ins, (lid, AG2, "missed", "3333"))  # non-active rows are fine
    conn.close()


def test_pickup(env):
    _, c, path = env
    lid = make(c)
    assert act(c, lid, "pickup", CANTEEN, code="1234").status_code == 409  # unclaimed
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    wrong = "0000" if code != "0000" else "0001"
    assert act(c, lid, "pickup", CANTEEN, code=wrong).status_code == 403
    assert act(c, lid, "pickup", CANTEEN, code="abc").status_code == 400
    assert act(c, lid, "pickup", CANTEEN2, code=code).status_code == 403  # not owner
    assert act(c, lid, "pickup", AG1, code=code).status_code == 403
    assert act(c, lid, "pickup", CANTEEN, code=code).status_code == 200
    assert status(c, lid, path) == "collected"
    assert act(c, lid, "pickup", CANTEEN, code=code).status_code == 409


def test_missed_reopens_and_blocks_reclaim(env):
    _, c, path = env
    lid = make(c)
    act(c, lid, "claim", AG1)
    assert act(c, lid, "missed", CANTEEN2).status_code == 403
    assert act(c, lid, "missed", AG1).status_code == 403
    r = act(c, lid, "missed", CANTEEN)
    assert r.get_json()["status"] == "available"
    assert act(c, lid, "claim", AG1).status_code == 409  # same agency barred
    assert act(c, lid, "claim", AG2).status_code == 201  # others may claim


def test_missed_after_deadline_expires(env, monkeypatch):
    import rules
    _, c, path = env
    lid = make(c)
    act(c, lid, "claim", AG1)
    past_deadline(path, lid)
    monkeypatch.setattr(rules, "expire_listings", lambda *a, **k: 0)  # simulate the race window
    r = act(c, lid, "missed", CANTEEN)
    assert r.get_json()["status"] == "expired"
    assert status(c, lid, path) == "expired"


def test_release_and_cancel(env):
    _, c, path = env
    lid = make(c)
    assert act(c, lid, "release", AG1, reason="x").status_code == 403  # no claim
    act(c, lid, "claim", AG1)
    assert act(c, lid, "release", AG2, reason="x").status_code == 403
    assert act(c, lid, "release", AG1).status_code == 400  # reason required
    assert act(c, lid, "cancel", CANTEEN).status_code == 409  # claimed, cannot cancel
    r = act(c, lid, "release", AG1, reason="van broke down")
    assert r.get_json()["status"] == "available"
    assert act(c, lid, "claim", AG1).status_code == 201  # release is not a miss
    act(c, lid, "release", AG1, reason="again")
    assert act(c, lid, "cancel", CANTEEN2).status_code == 403
    assert act(c, lid, "cancel", AG1).status_code == 403
    assert act(c, lid, "cancel", CANTEEN).status_code == 200
    assert status(c, lid, path) == "cancelled"
    assert c.get("/api/listings").get_json() == []


def test_expiry_of_claimed_listing_marks_claim_missed(env):
    _, c, path = env
    lid = make(c)
    act(c, lid, "claim", AG1)
    past_deadline(path, lid)
    c.get("/api/listings")  # expiry runs before every read
    assert status(c, lid, path) == "expired"
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT status FROM claims WHERE listing_id=?", (lid,)).fetchone()[0] == "missed"
    conn.close()
    # also before actions: pickup on an overdue claimed listing is refused
    lid2 = make(c)
    code = act(c, lid2, "claim", AG1).get_json()["pickup_code"]
    past_deadline(path, lid2)
    assert act(c, lid2, "pickup", CANTEEN, code=code).status_code == 409


def test_expiry_does_not_touch_collected(env):
    _, c, path = env
    lid = make(c)
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    act(c, lid, "pickup", CANTEEN, code=code)
    past_deadline(path, lid)
    c.get("/api/listings")
    assert status(c, lid, path) == "collected"


def test_admin_approve_block(env):
    _, c, _ = env
    h = lambda u: {"X-User-Id": str(u)}  # noqa: E731
    assert c.post(f"/api/users/{UNAPPROVED}/approve", headers=h(CANTEEN)).status_code == 403
    assert c.post(f"/api/users/{UNAPPROVED}/approve").status_code == 401
    r = c.post(f"/api/users/{UNAPPROVED}/approve", headers=h(ADMIN))
    assert r.get_json()["approved"] is True
    assert make(c, uid=UNAPPROVED)
    assert c.post("/api/users/999/block", headers=h(ADMIN)).status_code == 404
    assert c.post(f"/api/users/{AG1}/block", headers=h(ADMIN)).get_json()["blocked"] is True
    assert act(c, make(c), "claim", AG1).status_code == 403


def test_history_scoping(env):
    _, c, _ = env
    h = lambda u: {"X-User-Id": str(u)}  # noqa: E731
    l1, l2 = make(c, uid=CANTEEN), make(c, uid=CANTEEN2)
    act(c, l1, "claim", AG1)
    act(c, l2, "claim", AG2)
    ev = lambda u: c.get("/api/history", headers=h(u)).get_json()["events"]  # noqa: E731
    assert {e["listing_id"] for e in ev(CANTEEN)} == {l1}
    assert {e["listing_id"] for e in ev(CANTEEN2)} == {l2}
    assert {e["listing_id"] for e in ev(AG1)} == {l1}
    assert {e["listing_id"] for e in ev(AG2)} == {l2}
    assert {e["listing_id"] for e in ev(ADMIN)} == {l1, l2}
    assert c.get("/api/history").status_code == 401
