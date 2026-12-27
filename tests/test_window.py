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
from test_migration import OLD_SCHEMA  # noqa: E402

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
JPG = b"\xff\xd8\xff\xe0" + b"\x00" * 100
LOC = {"lat": 12.9716, "lng": 77.5946, "accuracy_m": 25}  # device location sent with in-app photos


def data_url(raw, mime):
    return "data:%s;base64,%s" % (mime, base64.b64encode(raw).decode())


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "w.db")
    app = create_app(path)
    return app, app.test_client(), path


def body(**kw):
    b = {"food_name": "Rice", "quantity": "5", "diet": "veg", "allergens": [], "prepared_at": hours(-1),
         "pickup_deadline": hours(3), "location": "G1", "checklist_accepted": True}
    b.update(kw)
    return b


def post(c, **kw):
    return c.post("/api/listings", json=body(**kw), headers={"X-User-Id": str(CANTEEN)})


def test_defaults_for_old_style_request(env):
    _, c, _ = env
    r = post(c)
    j = r.get_json()
    assert r.status_code == 201
    assert j["category"] == "cooked" and j["photo_url"] is None
    assert j["expires_at"] == j["pickup_deadline"]
    assert abs(datetime.fromisoformat(j["pickup_start"].replace("Z", "+00:00")) - datetime.now(timezone.utc)) < timedelta(seconds=5)


def test_new_fields_stored_in_utc(env):
    _, c, _ = env
    j = post(c, category="uncooked", pickup_start="2099-01-01T10:00:00+05:30",
             pickup_deadline="2099-01-01T12:00:00+05:30", expires_at="2099-01-01T20:00:00+05:30").get_json()
    assert (j["category"], j["pickup_start"], j["pickup_deadline"], j["expires_at"]) == (
        "uncooked", "2099-01-01T04:30:00Z", "2099-01-01T06:30:00Z", "2099-01-01T14:30:00Z")
    assert c.get("/api/listings").get_json()[0]["category"] == "uncooked"


@pytest.mark.parametrize("override,field", [
    ({"category": "frozen"}, "category"),
    ({"pickup_start": "2099-01-01T10:00:00"}, "pickup_start"),          # no offset
    ({"expires_at": "soon"}, "expires_at"),
    ({"pickup_start": hours(4)}, "pickup_start"),                       # after deadline
    ({"pickup_start": "2099-01-01T00:00:00Z", "pickup_deadline": "2099-01-01T00:00:00Z"}, "pickup_start"),  # equal
    ({"expires_at": hours(2)}, "expires_at"),                           # before deadline
    ({"prepared_at": hours(4)}, "pickup_deadline"),                     # prepared after deadline
])
def test_time_validation(env, override, field):
    _, c, _ = env
    r = post(c, **override)
    assert r.status_code == 400 and field in r.get_json()["fields"]


def test_expires_equal_to_deadline_ok(env):
    _, c, _ = env
    d = hours(3)
    assert post(c, pickup_deadline=d, expires_at=d).status_code == 201


def test_pickup_before_start_is_409_then_ok(env):
    _, c, path = env
    lid = post(c, pickup_start=hours(1)).get_json()["id"]
    code = act(c, lid, "claim", AG1).get_json()["pickup_code"]
    r = act(c, lid, "pickup", CANTEEN, code=code)
    assert r.status_code == 409 and "window" in r.get_json()["error"]
    conn = sqlite3.connect(path)
    conn.execute("UPDATE listings SET pickup_start = '2000-01-01T00:00:00Z' WHERE id = ?", (lid,))
    conn.commit()
    conn.close()
    assert act(c, lid, "pickup", CANTEEN, code=code).status_code == 200


def test_expiry_still_on_deadline(env):
    _, c, path = env
    lid = post(c, expires_at=hours(10)).get_json()["id"]
    conn = sqlite3.connect(path)
    conn.execute("UPDATE listings SET pickup_deadline = '2000-01-01T00:00:00Z' WHERE id = ?", (lid,))
    conn.commit()
    conn.close()
    assert c.get("/api/listings").get_json() == []


@pytest.mark.parametrize("raw,mime", [(PNG, "image/png"), (JPG, "image/jpeg")])
def test_photo_roundtrip(env, raw, mime):
    _, c, _ = env
    j = post(c, photo=data_url(raw, mime), photo_location=LOC).get_json()
    assert j["photo_url"] == "/api/listings/%d/photo" % j["id"]
    assert "base64" not in str(j) and "photo" not in {k for k in j if k not in ("photo_url", "photo_capture")}
    r = c.get(j["photo_url"])
    assert r.status_code == 200 and r.data == raw and r.mimetype == mime
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    listed = c.get("/api/listings").get_data(as_text=True)
    assert "base64" not in listed and j["photo_url"] in listed


def test_no_photo_404(env):
    _, c, _ = env
    lid = post(c).get_json()["id"]
    assert c.get("/api/listings/%d/photo" % lid).status_code == 404


@pytest.mark.parametrize("photo", [
    data_url(b"GIF89a" + b"\x00" * 50, "image/gif"),       # type not allowed
    data_url(b"not an image at all", "image/jpeg"),        # signature mismatch
    data_url(PNG, "image/jpeg"),                           # mime/signature mismatch
    "data:image/png;base64,@@@@",                          # bad base64
    "hello",                                               # not a data URL
    data_url(b"\x89PNG\r\n\x1a\n" + b"\x00" * (200 * 1024), "image/png"),  # just over 200 KB
    123,
])
def test_bad_photos(env, photo):
    _, c, _ = env
    r = post(c, photo=photo)
    assert r.status_code == 400 and "photo" in r.get_json()["fields"]


def test_photo_exactly_200kb_ok(env):
    _, c, _ = env
    raw = b"\x89PNG\r\n\x1a\n" + b"\x00" * (200 * 1024 - 8)
    assert post(c, photo=data_url(raw, "image/png"), photo_location=LOC).status_code == 201


def test_request_size_cap(env):
    _, c, _ = env
    r = c.post("/api/listings", data=b"x" * (400 * 1024), content_type="application/json",
               headers={"X-User-Id": str(CANTEEN)})
    assert r.status_code == 413 and "error" in r.get_json()


def test_legacy_db_migrates_without_losing_rows(tmp_path):
    path = str(tmp_path / "old.db")
    conn = sqlite3.connect(path)
    conn.executescript(OLD_SCHEMA)
    conn.execute("INSERT INTO users (name, role, approved) VALUES ('C', 'canteen', 1)")
    conn.execute("INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
                 " pickup_deadline, location, status, created_at) VALUES (1,'Old','1','veg','[]',"
                 "'2099-01-01T00:00:00Z','2099-01-02T00:00:00Z','L','available','2098-12-31T00:00:00Z')")
    conn.commit()
    conn.close()
    for _ in range(2):  # migration is idempotent
        c = create_app(path, samples=False).test_client()
        row = c.get("/api/listings").get_json()[0]
        assert row["food_name"] == "Old" and row["category"] == "cooked"
        assert row["pickup_start"] == "2098-12-31T00:00:00Z" and row["expires_at"] == "2099-01-02T00:00:00Z"
        assert row["photo_url"] is None
