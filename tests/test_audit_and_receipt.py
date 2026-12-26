import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import audit  # noqa: E402
from app import create_app  # noqa: E402
from test_flow import ADMIN, AG1, AG2, CANTEEN, CANTEEN2, act, hours, make  # noqa: E402
from test_migration import OLD_SCHEMA  # noqa: E402


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "audit.db")
    app = create_app(path)
    return app, app.test_client(), path


def H(uid):
    return {"X-User-Id": str(uid)}


def test_audit_records_all_transitions_with_simulated_clock(env):
    _, c, _ = env
    base = datetime(2026, 12, 27, 9, 0, 0, tzinfo=timezone.utc)
    c.post("/api/clock/set", json={"time": base.isoformat()})

    # 1. OPEN
    r = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Audit Biryani",
        "quantity": "20 plates",
        "diet": "veg",
        "allergens": ["dairy"],
        "prepared_at": (base - timedelta(minutes=20)).isoformat(),
        "pickup_deadline": (base + timedelta(hours=2)).isoformat(),
        "location": "Gate 2",
        "checklist_accepted": True,
    })
    assert r.status_code == 201
    lid1 = r.get_json()["id"]

    # 2. CLAIMED + competing claim conflict
    c.post("/api/clock/advance", json={"minutes": 10})
    code1 = act(c, lid1, "claim", AG1).get_json()["pickup_code"]
    assert act(c, lid1, "claim", AG2).status_code == 409

    # 3. RELISTED via missed pickup, then reclaimed by AG2 and PICKED_UP
    c.post("/api/clock/advance", json={"minutes": 10})
    assert act(c, lid1, "missed", CANTEEN).get_json()["status"] == "available"
    code2 = act(c, lid1, "claim", AG2).get_json()["pickup_code"]
    c.post("/api/clock/advance", json={"minutes": 15})
    assert act(c, lid1, "pickup", CANTEEN, code=code2).get_json()["status"] == "collected"

    # 4. RELISTED via release, then REMOVED via cancel
    lid2 = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Audit Salad",
        "quantity": "10 bowls",
        "diet": "veg",
        "allergens": [],
        "prepared_at": base.isoformat(),
        "pickup_deadline": (base + timedelta(hours=3)).isoformat(),
        "location": "Gate 1",
        "checklist_accepted": True,
    }).get_json()["id"]
    act(c, lid2, "claim", AG1)
    assert act(c, lid2, "release", AG1, reason="Van delayed").get_json()["status"] == "available"
    assert act(c, lid2, "cancel", CANTEEN, reason="Donated on campus").get_json()["status"] == "cancelled"

    # 5. EXPIRED via clock advance
    lid3 = c.post("/api/listings", headers=H(CANTEEN), json={
        "food_name": "Audit Soup",
        "quantity": "5 pots",
        "diet": "veg",
        "allergens": [],
        "prepared_at": base.isoformat(),
        "pickup_deadline": (base + timedelta(hours=1)).isoformat(),
        "location": "Gate 1",
        "checklist_accepted": True,
    }).get_json()["id"]
    c.post("/api/clock/advance", json={"hours": 2})

    # Verify all transitions in /api/audit
    trail = c.get(f"/api/audit?listing_id={lid1}", headers=H(ADMIN)).get_json()
    assert trail["integrity"]["integrity_ok"] is True
    assert trail["integrity"]["chain_breaks"] == 0
    assert trail["integrity"]["tampered_event_ids"] == []
    evs1 = list(reversed(trail["events"]))
    assert [(e["type"], e["previous_status"], e["new_status"]) for e in evs1] == [
        ("listing_created", None, "OPEN"),
        ("claimed", "OPEN", "CLAIMED"),
        ("claim_conflict", "CLAIMED", "CLAIMED"),
        ("missed", "CLAIMED", "RELISTED"),
        ("claimed", "OPEN", "CLAIMED"),
        ("collected", "CLAIMED", "PICKED_UP"),
    ]
    assert evs1[0]["created_at"] == "2026-12-27T09:00:00Z"
    assert evs1[1]["created_at"] == "2026-12-27T09:10:00Z"
    assert evs1[1]["actor_role"] == "agency" and evs1[1]["actor_name"] == "Helping Hands NGO"
    assert evs1[5]["created_at"] == "2026-12-27T09:35:00Z"
    assert code1 not in str(evs1) and code2 not in str(evs1)

    evs2 = list(reversed(c.get(f"/api/audit?listing_id={lid2}", headers=H(ADMIN)).get_json()["events"]))
    assert [(e["type"], e["previous_status"], e["new_status"], e["reason"]) for e in evs2] == [
        ("listing_created", None, "OPEN", "Surplus batch posted with safety checklist confirmed"),
        ("claimed", "OPEN", "CLAIMED", "Claimed by approved receiver agency"),
        ("released", "CLAIMED", "RELISTED", "Van delayed"),
        ("cancelled", "OPEN", "REMOVED", "Donated on campus"),
    ]

    evs3 = c.get(f"/api/audit?listing_id={lid3}&status=EXPIRED", headers=H(ADMIN)).get_json()["events"]
    assert len(evs3) == 1
    assert evs3[0]["type"] == "listing_expired"
    assert evs3[0]["actor_role"] == "system"
    assert evs3[0]["previous_status"] == "OPEN"
    assert evs3[0]["new_status"] == "EXPIRED"


def test_append_only_enforced_in_db_and_api(env):
    _, c, path = env
    lid = make(c)
    act(c, lid, "claim", AG1)

    # HTTP methods that mutate/delete audit log are rejected
    assert c.post("/api/audit", headers=H(ADMIN), json={}).status_code == 405
    assert c.put("/api/audit", headers=H(ADMIN), json={}).status_code == 405
    assert c.delete("/api/audit", headers=H(ADMIN)).status_code == 405

    # SQLite triggers block UPDATE and DELETE on real audit entries
    conn = sqlite3.connect(path)
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        conn.execute("UPDATE events SET reason = 'tampered' WHERE listing_id = ?", (lid,))
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        conn.execute("DELETE FROM events WHERE listing_id = ?", (lid,))
    conn.close()

    # Even if trigger were bypassed, SHA-256 chain integrity detects tampering
    conn = sqlite3.connect(path)
    conn.execute("DROP TRIGGER trg_events_no_update")
    conn.execute("UPDATE events SET reason = 'tampered' WHERE id = 1")
    conn.commit()
    conn.close()
    integ = c.get("/api/audit/integrity", headers=H(ADMIN)).get_json()
    assert integ["integrity_ok"] is False
    assert 1 in integ["tampered_event_ids"]


def test_audit_filtering_and_role_scoping(env):
    _, c, _ = env
    l1 = make(c, uid=CANTEEN)
    l2 = make(c, uid=CANTEEN2)
    act(c, l1, "claim", AG1)
    act(c, l2, "claim", AG2)

    assert c.get("/api/audit").status_code == 401
    assert c.get("/api/audit?listing_id=abc", headers=H(ADMIN)).status_code == 400

    # Canteen 1 sees l1 only; Agency 1 sees l1 only; Admin sees both
    c1_ids = {e["listing_id"] for e in c.get("/api/audit", headers=H(CANTEEN)).get_json()["events"]}
    ag1_ids = {e["listing_id"] for e in c.get("/api/audit", headers=H(AG1)).get_json()["events"]}
    adm_ids = {e["listing_id"] for e in c.get("/api/audit", headers=H(ADMIN)).get_json()["events"]}
    assert c1_ids == {l1}
    assert ag1_ids == {l1}
    assert adm_ids == {l1, l2}

    # Filter by event type
    claimed_only = c.get("/api/audit?type=claimed", headers=H(ADMIN)).get_json()["events"]
    assert len(claimed_only) == 2 and all(e["type"] == "claimed" for e in claimed_only)


def test_handover_receipt_json_text_and_access(env):
    _, c, _ = env
    lid = make(c, uid=CANTEEN)
    # Not collected yet -> 409
    assert c.get(f"/api/listings/{lid}/receipt", headers=H(CANTEEN)).status_code == 409
    assert c.get("/api/listings/999/receipt", headers=H(CANTEEN)).status_code == 404

    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    assert c.get(f"/api/listings/{lid}/receipt", headers=H(CANTEEN)).status_code == 409

    act(c, lid, "pickup", CANTEEN, code=code)

    # Owning canteen, collecting agency, and admin can access receipt; unrelated users get 403
    for uid in (CANTEEN, AG1, ADMIN):
        r = c.get(f"/api/listings/{lid}/receipt", headers=H(uid))
        assert r.status_code == 200
        rcpt = r.get_json()
        assert rcpt["receipt_id"].startswith("PR-RCPT-")
        assert rcpt["is_sample"] is False and rcpt["sample_notice"] is None
        assert "does not certify food safety" in rcpt["non_certification_notice"]
        assert "not a food-safety certificate" in rcpt["non_certification_notice"]
        assert rcpt["batch"]["listing_id"] == lid
        assert rcpt["batch"]["food_name"] == "Rice"
        assert rcpt["donor"]["label"] == "Central Canteen"
        assert rcpt["receiver"]["label"] == "Helping Hands NGO"
        assert rcpt["safety_checklist"]["checklist_accepted"] is True
        assert rcpt["handover"]["status"] == "PICKED_UP"
        assert rcpt["handover"]["handover_code"] == code
        assert len(rcpt["audit_events"]) == 3

    assert c.get(f"/api/listings/{lid}/receipt", headers=H(CANTEEN2)).status_code == 403
    assert c.get(f"/api/listings/{lid}/receipt", headers=H(AG2)).status_code == 403
    assert c.get(f"/api/listings/{lid}/receipt").status_code == 401

    # Text / printable format + download disposition
    txt = c.get(f"/api/listings/{lid}/receipt?format=text&download=1", headers=H(AG1))
    assert txt.status_code == 200
    assert "text/plain" in txt.content_type
    assert f"platerelay-receipt-{lid}.txt" in txt.headers["Content-Disposition"]
    body_txt = txt.get_data(as_text=True)
    assert "SURPLUS HANDOVER RECEIPT" in body_txt
    assert f"Handover Code    : {code}" in body_txt
    assert "not a food-safety certificate" in body_txt

    assert c.get(f"/api/listings/{lid}/receipt?format=pdf", headers=H(ADMIN)).status_code == 400

    # /api/receipts scoped per user
    assert len(c.get("/api/receipts", headers=H(CANTEEN)).get_json()) == 1
    assert len(c.get("/api/receipts", headers=H(AG1)).get_json()) == 1
    assert len(c.get("/api/receipts", headers=H(AG2)).get_json()) == 0
    assert len(c.get("/api/receipts", headers=H(CANTEEN2)).get_json()) == 0


def test_sample_receipt_and_one_click_evidence_export(env):
    _, c, _ = env
    c.post("/api/demo/scenarios", json={"preset": "active_surplus"})
    sample = next(
        x for x in c.get("/api/listings").get_json() if "Vegetable Biryani" in x["food_name"]
    )
    code = act(c, sample["id"], "claim", AG1).get_json()["pickup_code"]
    act(c, sample["id"], "pickup", CANTEEN, code=code)

    rcpt = c.get(f"/api/listings/{sample['id']}/receipt", headers=H(ADMIN)).get_json()
    assert rcpt["is_sample"] is True
    assert "SAMPLE / MOCK DATA" in rcpt["sample_notice"]
    txt = c.get(f"/api/listings/{sample['id']}/receipt?format=text", headers=H(ADMIN)).get_data(as_text=True)
    assert "SYNTHETIC SAMPLE / MOCK DATA" in txt

    exp = c.get(f"/api/audit/export?listing_id={sample['id']}&download=1", headers=H(ADMIN))
    assert exp.status_code == 200
    assert "platerelay-audit-evidence.json" in exp.headers["Content-Disposition"]
    bundle = exp.get_json()
    assert bundle["integrity"]["integrity_ok"] is True
    assert len(bundle["events"]) == 3
    assert len(bundle["handover_receipts"]) == 1
    assert bundle["handover_receipts"][0]["handover"]["handover_code"] == code
    assert "not a food-safety certificate" in bundle["non_certification_notice"]


def test_registration_details_never_leak_via_audit_or_receipts(env):
    _, c, _ = env
    c.put("/api/profile", headers=H(CANTEEN), json={
        "org_name": "Central Canteen",
        "registration_number": "SECRET-REG-AUDIT-999",
        "contact_person": "A. Person",
        "address": "12 Lane",
    })
    c.post(f"/api/admin/profiles/{CANTEEN}/verify", headers=H(ADMIN))
    lid = make(c, uid=CANTEEN)
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    act(c, lid, "pickup", CANTEEN, code=code)

    for path in (
        "/api/audit",
        "/api/audit/export",
        "/api/receipts",
        f"/api/listings/{lid}/receipt",
        f"/api/listings/{lid}/receipt?format=text",
    ):
        text = c.get(path, headers=H(ADMIN)).get_data(as_text=True)
        assert "SECRET-REG-AUDIT-999" not in text
        assert "DEMO-" not in text


def test_legacy_db_events_migration_and_integrity(tmp_path):
    path = str(tmp_path / "legacy_events.db")
    conn = sqlite3.connect(path)
    conn.executescript(OLD_SCHEMA)
    conn.executemany(
        "INSERT INTO users (name, role, approved, blocked) VALUES (?,?,?,?)",
        [("Admin", "admin", 1, 0), ("Canteen", "canteen", 1, 0), ("Agency", "agency", 1, 0)],
    )
    conn.execute(
        "INSERT INTO events (listing_id, actor_id, type, detail, created_at) "
        "VALUES (NULL, 1, 'user_approved', 'legacy row', '2026-01-01T00:00:00Z')"
    )
    conn.commit()
    conn.close()

    c = create_app(path, samples=False).test_client()
    lid = make(c, uid=2)
    trail = c.get("/api/audit", headers=H(1)).get_json()
    assert trail["integrity"]["legacy_unhashed"] == 1
    assert trail["integrity"]["hashed_events"] >= 1
    assert trail["integrity"]["integrity_ok"] is True
    assert any(e["listing_id"] == lid and e["new_status"] == "OPEN" for e in trail["events"])

    # Trigger was installed on legacy DB
    check = sqlite3.connect(path)
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        check.execute("UPDATE events SET detail = 'x' WHERE id = 1")
    check.close()
