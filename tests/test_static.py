import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402


@pytest.fixture
def client(tmp_path):
    return create_app(str(tmp_path / "s.db")).test_client()


def test_home_serves_animated_intro_page(client):
    response = client.get("/")
    assert response.status_code == 200
    text = response.get_data(as_text=True)
    assert "Nourishment" in text
    assert "PlateRelay does not certify food safety." in text
    assert '<a class="pill-btn" href="/app">Open App</a>' in text
    assert '<a class="pill-btn primary" id="nav-get-started" href="/app">Get Started</a>' in text


def test_multipage_dashboard_routes_serve_shell(client):
    for path in ("/app", "/batches", "/batches/1", "/donor", "/receiver", "/audit"):
        response = client.get(path)
        assert response.status_code == 200, f"{path} failed"
        text = response.get_data(as_text=True)
        assert "safety-banner" not in text
        assert 'href="/"' in text
        assert 'id="homePageBtn"' in text
        for marker in (
            "Plate Relay",
            "Plus+Jakarta+Sans",
            "JetBrains+Mono",
            "Simulation Mode",
            "Jump to Expiry",
            "Reset Clock",
            "Load Sample Demo Scenarios",
            "Sample/Mock",
            "does not certify food safety",
            "maplibre-gl",
            "Globe",
            "Map",
            "3D",
            "Donors",
            "Receivers",
            "Skip Intro",
            "Replay Intro",
            "Surplus Batches",
            "Batch Inspector",
            "Donor Verification",
            "Receiver Verification",
            "Audit Trail",
            "Export Demo Evidence",
            "Handover Receipt",
            "Claim Conflict",
            "data-tip",
            "/static/styles.css",
            "/static/map.js",
            "/static/app.js",
        ):
            assert marker in text


def test_story_serves_scroll_homepage(client):
    response = client.get("/story")
    assert response.status_code == 200
    text = response.get_data(as_text=True)
    assert "Nourishment" in text
    assert "PlateRelay does not certify food safety." in text
    assert '<a class="pill-btn" href="/app">Open App</a>' in text
    assert '<a class="pill-btn primary" id="nav-get-started" href="/app">Get Started</a>' in text
    assert "onclick=\"location.href='/app'\">Get Started</button>" in text
    assert "navTo(4)\">Get Started" not in text


def test_placeholder_pages_are_labelled(client):
    for path in ("/how-it-works", "/impact", "/about", "/get-started"):
        response = client.get(path)
        assert response.status_code == 200
        assert "page in progress" in response.get_data(as_text=True).lower()


def test_static_assets_are_served(client):
    css_resp = client.get("/static/styles.css")
    assert css_resp.status_code == 200
    css = css_resp.get_data(as_text=True)
    assert "#F8FAF9" in css
    assert "#15803D" in css
    assert "Plus Jakarta Sans" in css
    assert "JetBrains Mono" in css
    assert "tabular-nums" in css
    assert ".kv-row" in css

    assert client.get("/static/map.js").status_code == 200
    map_js = client.get("/static/map.js").get_data(as_text=True)
    assert "openfreemap.org" in map_js
    assert 'type: "globe"' in map_js
    assert client.get("/static/favicon.svg").status_code == 200

    js = client.get("/static/app.js").get_data(as_text=True)
    for token in (
        "/api/my/listings",
        "/api/batches",
        "/api/listings/",
        "checklist_accepted",
        "/api/clock/",
        "/api/demo/scenarios",
        "PlateRelayClock",
        "/api/audit",
        "/api/receipts",
        "/receipt",
        "/api/recovery",
        "/recover",
        "/flag-unsafe",
        "/api/enforcement",
        "expected_version",
        "/simulate-race",
    ):
        assert token in js


def test_batches_and_detail_endpoints_enforce_privacy(client):
    resp = client.get("/api/batches?status=available&category=cooked&zone=market-road&scope=local")
    assert resp.status_code == 200
    rows = resp.get_json()
    assert isinstance(rows, list)
    assert all(r["category"] == "cooked" and r["zone"] == "market-road" for r in rows)
    raw = resp.get_data(as_text=True)
    assert "DEMO-" not in raw
    assert "registration" not in raw.lower()

    if rows:
        lid = rows[0]["id"]
        detail = client.get(f"/api/listings/{lid}")
        assert detail.status_code == 200
        data = detail.get_json()
        assert data["id"] == lid
        assert "audit_status" in data
        assert "recovery" in data
        assert data["my_pickup_code"] is None

    assert client.get("/api/listings/999999").status_code == 404


def test_safety_checklist_api(client):
    data = client.get("/api/safety-checklist").get_json()
    assert data["required"] is True
    assert len(data["items"]) == 5
    assert {item["id"] for item in data["items"]} == {
        "temperature", "handling", "allergens", "times", "transport",
    }
    assert all(item["label"] and item["detail"] for item in data["items"])
