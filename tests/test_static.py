import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402


@pytest.fixture
def client(tmp_path):
    return create_app(str(tmp_path / "s.db")).test_client()


def test_home_serves_homepage(client):
    response = client.get("/")
    assert response.status_code == 200
    text = response.get_data(as_text=True)
    for marker in (
        "Surplus Food",
        "Turn Surplus Food",
        "New Smiles",
        "Meals Relayed",
        "Verified NGOs",
        "static/home.css",
        "static/home.js",
        "/static/favicon.svg",
    ):
        assert marker in text
    # The dashboard must no longer be the home page.
    for marker in ("My Listings", "Available Surplus Food", "Post Surplus"):
        assert marker not in text


def test_app_serves_dashboard(client):
    response = client.get("/app")
    assert response.status_code == 200
    text = response.get_data(as_text=True)
    for marker in (
        "My Listings",
        "Available Surplus Food",
        "Post Surplus",
        "Safety checklist",
        "History & Claims",
        "Admin Panel",
    ):
        assert marker in text
    assert "/static/app.js" in text
    assert "/static/styles.css" in text


def test_placeholder_pages_are_labelled(client):
    for path in ("/how-it-works", "/impact", "/about", "/get-started"):
        response = client.get(path)
        assert response.status_code == 200
        assert "page in progress" in response.get_data(as_text=True).lower()


def test_static_assets_are_served(client):
    assert client.get("/static/styles.css").status_code == 200
    assert client.get("/static/home.css").status_code == 200
    assert client.get("/static/home.js").status_code == 200
    assert client.get("/static/favicon.svg").status_code == 200
    js = client.get("/static/app.js").get_data(as_text=True)
    assert "/api/my/listings" in js
    assert "/api/listings/" in js
    assert "checklist_accepted" in js


def test_safety_checklist_api(client):
    data = client.get("/api/safety-checklist").get_json()
    assert data["required"] is True
    assert len(data["items"]) == 5
    assert {item["id"] for item in data["items"]} == {
        "temperature", "handling", "allergens", "times", "transport",
    }
    assert all(item["label"] and item["detail"] for item in data["items"])
    assert "does not certify food safety" in data["notice"]