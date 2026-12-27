"""Error handling and logging tests.

Known API errors stay JSON; unexpected server errors must not leak internals.
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import create_app  # noqa: E402


def test_500_is_generic_json_and_logged(tmp_path, caplog, monkeypatch):
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "0")
    monkeypatch.setenv("PLATERELAY_COOKIE_SECURE", "0")
    monkeypatch.setenv("PLATERELAY_ENV", "testing")
    app = create_app(str(tmp_path / "errors.db"), samples=False)
    app.config["PROPAGATE_EXCEPTIONS"] = False

    @app.get("/__boom")
    def boom():
        raise RuntimeError("internal-detail-must-not-leak")

    client = app.test_client()
    with caplog.at_level("ERROR"):
        resp = client.get("/__boom")

    assert resp.status_code == 500
    assert resp.get_json() == {"error": "Internal server error"}
    text = resp.get_data(as_text=True)
    assert "internal-detail-must-not-leak" not in text
    assert "Traceback" not in text
    # Server-side logging keeps the path and exception type (no secrets/body).
    assert "Unhandled server error on /__boom" in caplog.text
    assert "RuntimeError" in caplog.text


def test_404_and_405_are_json(tmp_path, monkeypatch):
    # Demo mode allows anonymous requests, so the 405 JSON handler is exercised.
    monkeypatch.setenv("PLATERELAY_DEMO_AUTH", "1")
    monkeypatch.setenv("PLATERELAY_COOKIE_SECURE", "0")
    monkeypatch.setenv("PLATERELAY_ENV", "testing")
    app = create_app(str(tmp_path / "status.db"), samples=False)
    client = app.test_client()
    assert client.get("/api/does-not-exist").status_code == 404
    assert client.get("/api/does-not-exist").get_json() == {"error": "Not found"}
    assert client.post("/api/health").status_code == 405
    assert client.post("/api/health").get_json() == {"error": "Method not allowed"}
