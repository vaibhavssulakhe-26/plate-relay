import json
import base64
import binascii
import getpass
import hmac
import logging
import math
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

import click
from flask import Flask, g, jsonify, render_template, request, send_from_directory

import audit
import auth
import clock
import db
import recovery
import rules
import zones
import seed as seed_mod


class ApiError(Exception):
    def __init__(self, status, message, fields=None, extra=None):
        self.status, self.message, self.fields, self.extra = status, message, fields, extra


def parse_time(value):
    """Parse ISO 8601 with an explicit offset; return aware UTC datetime or None."""
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.strip())
    except ValueError:
        return None
    if dt.tzinfo is None or dt.utcoffset() is None:
        return None
    return dt.astimezone(timezone.utc)


SAFETY_CHECKLIST = (
    {"id": "temperature", "label": "Safe storage temperature",
     "detail": "Held at or below 4 °C in a fridge, or at or above 63 °C while hot holding, until pickup."},
    {"id": "handling", "label": "Clean handling and packaging",
     "detail": "Packed in clean, covered containers with clean hands or gloves; no cross-contamination."},
    {"id": "allergens", "label": "Allergens listed",
     "detail": "All allergens are listed (or confirmed none), including cross-contact risks."},
    {"id": "times", "label": "Accurate prepared and pickup times",
     "detail": "prepared_at and pickup_deadline reflect reality and leave enough time to transport the food."},
    {"id": "transport", "label": "Safe transport plan",
     "detail": "A pickup plan keeps the food at a safe temperature before the deadline."},
)


MAX_PHOTO_BYTES = 200 * 1024
MAX_REQUEST_BYTES = 300 * 1024  # 200 KB photo as base64 (~273 KB) plus the other fields
PHOTO_TYPES = {"image/jpeg": b"\xff\xd8\xff", "image/png": b"\x89PNG\r\n\x1a\n"}


def parse_photo(value):
    """Return (mime, bytes) from a base64 JPEG/PNG data URL, or raise ValueError(reason)."""
    if not isinstance(value, str) or not value.startswith("data:") or ";base64," not in value:
        raise ValueError("must be a base64 data URL (data:image/jpeg;base64,... or image/png)")
    head, b64 = value[5:].split(";base64,", 1)
    mime = head.lower()
    if mime not in PHOTO_TYPES:
        raise ValueError("only JPEG and PNG are allowed")
    if len(b64) > (MAX_PHOTO_BYTES + 2) // 3 * 4:
        raise ValueError("photo is larger than 200 KB")
    try:
        raw = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("invalid base64")
    if not raw or len(raw) > MAX_PHOTO_BYTES:
        raise ValueError("photo must be between 1 byte and 200 KB")
    if not raw.startswith(PHOTO_TYPES[mime]):
        raise ValueError("file content does not match a %s image" % mime.split("/")[1].upper())
    return mime, raw


def _demo_auth_enabled():
    """Demo role-switching is opt-in and never available in production."""
    if os.environ.get("PLATERELAY_ENV", "development").strip().lower() == "production":
        if os.environ.get("PLATERELAY_DEMO_AUTH") == "1":
            logging.getLogger("platerelay").warning(
                "PLATERELAY_DEMO_AUTH=1 ignored when PLATERELAY_ENV=production; "
                "real session authentication is enforced."
            )
        return False
    return os.environ.get("PLATERELAY_DEMO_AUTH") == "1"


def _cookie_secure():
    explicit = os.environ.get("PLATERELAY_COOKIE_SECURE")
    if explicit is not None:
        return explicit == "1"
    return os.environ.get("PLATERELAY_ENV", "development").strip().lower() == "production"


def _finite_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def parse_photo_location(value):
    """Return (lat, lng, accuracy_m) for the device location sent with an in-app photo.

    Coordinates are rounded to 3 decimals (~110 m) before storage; the precise fix is not kept.
    The location is reported by the browser and cannot be verified by the server.
    """
    if not isinstance(value, dict):
        raise ValueError("required with a photo: {lat, lng, accuracy_m} from the device at capture time")
    lat, lng, acc = value.get("lat"), value.get("lng"), value.get("accuracy_m")
    if not _finite_number(lat) or not -90 <= lat <= 90:
        raise ValueError("lat must be a number between -90 and 90")
    if not _finite_number(lng) or not -180 <= lng <= 180:
        raise ValueError("lng must be a number between -180 and 180")
    if acc is not None and (not _finite_number(acc) or acc <= 0 or acc > 100000):
        raise ValueError("accuracy_m must be a positive number of metres (at most 100000)")
    return round(lat, 3), round(lng, 3), (round(float(acc), 1) if acc is not None else None)


INDIVIDUAL_MAX_PLATES = 10
_PLATES_RE = re.compile(r"(\d+)\s*(plates?|meals?|portions?|servings?)\b", re.IGNORECASE)


def plates_in_quantity(quantity):
    """Number of plates stated in a listing's quantity text, or None if it is not stated in plates."""
    m = _PLATES_RE.search(str(quantity or ""))
    return int(m.group(1)) if m else None


def individual_claim_eligible(r):
    """Donor opted in AND the batch is stated as 10 plates or fewer."""
    if "allow_individual_claims" not in r.keys() or not r["allow_individual_claims"]:
        return False
    plates = plates_in_quantity(r["quantity"])
    return plates is not None and plates <= INDIVIDUAL_MAX_PLATES


def photo_capture_json(r):
    """Public capture details: approximate (~1 km) location and the server's receive time."""
    keys = r.keys()
    if "photo_source" not in keys or not r["photo_source"] or not r["has_photo"]:
        return None
    return {
        "source": r["photo_source"],
        "label": "Captured in app",
        "captured_at": r["photo_captured_at"],
        "approx_lat": round(r["photo_lat"], 2) if r["photo_lat"] is not None else None,
        "approx_lng": round(r["photo_lng"], 2) if r["photo_lng"] is not None else None,
        "accuracy_m": r["photo_accuracy_m"],
        "note": "Location is reported by the device's browser; PlateRelay does not verify it.",
    }


def create_app(db_path=None, samples=None):
    app = Flask(__name__, static_folder="static", static_url_path="/static")
    app.config["MAX_CONTENT_LENGTH"] = MAX_REQUEST_BYTES
    app.config["DEMO_AUTH"] = _demo_auth_enabled()
    app.config["SESSION_COOKIE_SECURE"] = _cookie_secure()
    path = db_path or os.environ.get("PLATERELAY_DB", "platerelay.db")
    app.config["DB_PATH"] = path
    db.init_db(path)
    seed_mod.seed(path)
    if samples is None:
        samples = os.environ.get("PLATERELAY_SAMPLES", "1") == "1"
    if samples:
        seed_mod.seed_listings(path)

    def conn():
        if "conn" not in g:
            g.conn = db.connect(path)
        return g.conn

    @app.teardown_appcontext
    def close(_exc):
        c = g.pop("conn", None)
        if c is not None:
            c.close()

    @app.errorhandler(ApiError)
    def api_error(e):
        body = {"error": e.message}
        if e.fields:
            body["fields"] = e.fields
        if e.extra:
            body.update(e.extra)
        return jsonify(body), e.status

    @app.errorhandler(404)
    def not_found(_e):
        return jsonify(error="Not found"), 404

    @app.errorhandler(413)
    def too_large(_e):
        return jsonify(error="Request too large (max %d KB)" % (MAX_REQUEST_BYTES // 1024)), 413

    @app.errorhandler(405)
    def bad_method(_e):
        return jsonify(error="Method not allowed"), 405

    @app.errorhandler(500)
    def internal_error(e):
        # Log server-side for diagnosis. Never log request bodies, headers,
        # cookies, passwords or session tokens; the exception message/type and
        # path are sufficient to trace the failure.
        app.logger.error(
            "Unhandled server error on %s: %s",
            request.path, type(e).__name__,
            exc_info=True,
        )
        return jsonify(error="Internal server error"), 500

    def _demo_user_or_none():
        raw = request.headers.get("X-User-Id")
        if raw is not None:
            try:
                uid = int(raw)
            except ValueError:
                raise ApiError(401, "X-User-Id must be an integer")
            user = conn().execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
            if user is None:
                raise ApiError(401, "Unknown user")
            if user["blocked"]:
                raise ApiError(403, "User is blocked")
            return user
        return g.get("auth_user")

    def current_user(allow_demo_anon=False):
        """Resolve the authenticated user.

        Production (DEMO_AUTH off) is session-only and ignores X-User-Id.
        Explicit demo mode keeps the legacy header/session fallback so the
        existing demo flow still works, but never in production.
        """
        if app.config["DEMO_AUTH"]:
            user = _demo_user_or_none()
            if user is not None:
                return user
            if allow_demo_anon:
                return None
            raise ApiError(401, "Missing X-User-Id header")
        user = g.get("auth_user")
        if user is None:
            raise ApiError(401, "Authentication required")
        return user

    def optional_user():
        """Best-effort identity for read enrichment (never authorization)."""
        if app.config["DEMO_AUTH"]:
            return _demo_user_or_none()
        return g.get("auth_user")

    def user_json(u):
        return {"id": u["id"], "name": u["name"], "role": u["role"],
                "approved": bool(u["approved"]), "blocked": bool(u["blocked"]),
                "zone": u["zone"], "region": zones.region_of(u["zone"])}

    def account_json(u):
        return {**user_json(u), "email": u["email"]}

    def me_payload(user, csrf_token, demo_mode):
        profile = conn().execute("SELECT * FROM profiles WHERE user_id = ?",
                                (user["id"],)).fetchone()
        return {
            "user": account_json(user),
            "profile": profile_json(profile, user["approved"]) if profile is not None else None,
            "csrf_token": csrf_token,
            "demo_mode": bool(demo_mode),
        }

    def listing_json(r, now_dt=None):
        return {
            "id": r["id"], "canteen_id": r["canteen_id"], "canteen_name": r["canteen_name"],
            "food_name": r["food_name"], "quantity": r["quantity"], "diet": r["diet"],
            "allergens": json.loads(r["allergens"]), "prepared_at": r["prepared_at"],
            "pickup_deadline": r["pickup_deadline"], "location": r["location"],
            "status": r["status"], "created_at": r["created_at"],
            "checklist_accepted": bool(r["checklist_accepted"]),
            "category": r["category"],
            "pickup_start": r["pickup_start"] or r["created_at"],
            "zone": r["zone"], "region": zones.region_of(r["zone"]),
            "expires_at": r["expires_at"] or r["pickup_deadline"],
            "photo_url": "/api/listings/%d/photo" % r["id"] if r["has_photo"] else None,
            "photo_capture": photo_capture_json(r),
            "allow_individual_claims": bool(r["allow_individual_claims"]) if "allow_individual_claims" in r.keys() else False,
            "individual_claim_eligible": individual_claim_eligible(r),
            "is_sample": bool(r["is_sample"]),
            "relist_count": int(r["relist_count"] or 0),
            "recovery_status": r["recovery_status"],
            "last_recovery_reason": r["last_recovery_reason"],
            "flagged_unsafe": bool(r["flagged_unsafe"]) if "flagged_unsafe" in r.keys() else False,
            "unsafe_reason": r["unsafe_reason"] if "unsafe_reason" in r.keys() else None,
            "flagged_at": r["flagged_at"] if "flagged_at" in r.keys() else None,
            "lock_version": int(r["lock_version"] or 1) if "lock_version" in r.keys() else 1,
            **rules.window_fields(r, now_dt or db.utcnow()),
            **safety_fields(r),
        }

    # Selected into every listing query so the badge is computed at read time.
    DONOR_STATUS = "(SELECT p.status FROM profiles p WHERE p.user_id = l.canteen_id) AS donor_profile_status"

    def safety_fields(r):
        """A caution badge, never a safety claim: reviewing donor details is not a food inspection."""
        reasons = []
        status = r["donor_profile_status"]
        if status is None:
            reasons.append("donor_profile_missing")
        elif status != "verified":
            reasons.append("donor_profile_" + status)  # donor_profile_pending / donor_profile_rejected
        if not r["checklist_accepted"]:
            reasons.append("checklist_not_accepted")
        if "flagged_unsafe" in r.keys() and r["flagged_unsafe"]:
            reasons.append("flagged_unsafe")
        return {"safety_badge": "not_verified" if reasons else None, "safety_reasons": reasons,
                "donor_details_reviewed": status == "verified"}

    LISTING_SELECT = ("SELECT l.*, u.name AS canteen_name, " + DONOR_STATUS + " FROM listings l "
                      "JOIN users u ON u.id = l.canteen_id ")

    @app.before_request
    def expire_first():
        # Expiry runs before every listing read or action.
        if request.path.startswith("/api/") and request.path not in (
            "/api/health", "/api/clock/reset", "/api/demo/scenarios"
        ):
            rules.expire_listings(conn())

    def _check_origin():
        origin = request.headers.get("Origin") or request.headers.get("Referer")
        if not origin:
            return
        parsed = urlparse(origin)
        if parsed.netloc and parsed.netloc != request.host:
            raise ApiError(403, "Cross-origin request rejected")

    @app.before_request
    def load_auth_state():
        g.auth_user = None
        g.auth_session = None
        g.csrf_token = None
        token = request.cookies.get(auth.SESSION_COOKIE_NAME)
        if token:
            sess, user = auth.load_session(conn(), token)
            if sess is not None:
                g.auth_session = sess
                g.auth_user = user
                g.csrf_token = sess["csrf_token"]

    @app.before_request
    def protect_state_changes():
        if request.method in ("GET", "HEAD", "OPTIONS"):
            return
        if request.path in ("/api/login", "/api/register"):
            # Pre-authentication: no session/CSRF token exists yet. JSON-only
            # plus the Origin/Referer check limits cross-site form posts.
            _check_origin()
            return
        if request.path == "/api/logout":
            # Logout only revokes this browser's session; CSRF here is low impact.
            return
        if app.config["DEMO_AUTH"]:
            # Legacy demo mode preserves the explicit, opt-in role-switching.
            return
        if g.get("auth_user") is None:
            raise ApiError(401, "Authentication required")
        if not auth.constant_time_equals(request.headers.get("X-CSRF-Token"), g.get("csrf_token")):
            raise ApiError(403, "Invalid or missing CSRF token")

    def _serve_shell():
        return send_from_directory(app.static_folder, "index.html")

    @app.get("/")
    def index():
        return send_from_directory(app.static_folder, "home.html")

    @app.get("/app")
    def dashboard():
        return _serve_shell()

    @app.get("/map")
    def map_page():
        # The dashboard opens on the food list (/app); the map has its own route.
        return _serve_shell()

    @app.get("/batches")
    def batches_page():
        return _serve_shell()

    @app.get("/batches/<int:lid>")
    def batch_detail_page(lid):
        return _serve_shell()

    @app.get("/donor")
    def donor_page():
        return _serve_shell()

    @app.get("/receiver")
    def receiver_page():
        return _serve_shell()

    @app.get("/audit")
    def audit_page():
        return _serve_shell()

    @app.get("/story")
    def story():
        return send_from_directory(app.static_folder, "home.html")

    @app.get("/how-it-works")
    def how_it_works():
        return render_template("placeholder.html", title="How It Works")

    @app.get("/impact")
    def impact():
        return render_template("placeholder.html", title="Impact")

    @app.get("/about")
    def about():
        return render_template("placeholder.html", title="About")

    @app.get("/get-started")
    def get_started():
        # Sign up / sign in as a donor organisation, receiver organisation or individual.
        return send_from_directory(app.static_folder, "get-started.html")

    @app.get("/api/health")
    def health():
        return jsonify(status="ok")

    # ---- Authentication: registration, login, logout, session --------------
    @app.post("/api/register")
    def register():
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")
        name, email, password, role, errors = auth.validate_registration(
            data.get("name"), data.get("email"), data.get("password"), data.get("role")
        )
        if errors:
            raise ApiError(400, "Validation failed", errors)

        c = conn()
        if c.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone() is not None:
            raise ApiError(409, "An account with this email already exists")
        try:
            cur = c.execute(
                "INSERT INTO users (name, email, password_hash, role, approved, blocked, zone)"
                " VALUES (?,?,?,?,0,0,?)",
                (name, email, auth.hash_password(password), role, zones.DEFAULT_ZONE),
            )
        except sqlite3.IntegrityError:
            c.rollback()
            raise ApiError(409, "An account with this email already exists")
        user_id = cur.lastrowid
        c.commit()
        row = c.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        db.log_event(
            c, "auth.register", actor_id=user_id,
            detail="public registration pending admin approval",
            actor_role=role, actor_name=name,
            reason="Registration submitted",
        )
        c.commit()
        return jsonify(
            message="Registration submitted; pending admin approval.",
            user=account_json(row),
            requires_approval=True,
        ), 201

    @app.post("/api/login")
    def login():
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")
        email = data.get("email")
        password = data.get("password")
        if not isinstance(email, str) or not isinstance(password, str) or not email.strip() or not password:
            raise ApiError(400, "Validation failed", {
                "email": "required non-empty string",
                "password": "required non-empty string",
            })
        email = email.strip().lower()
        ip = request.remote_addr or "unknown"
        c = conn()
        email_key = f"login:email:{email}"
        ip_key = f"login:ip:{ip}"

        retry = max(auth.locked_until(c, email_key), auth.locked_until(c, ip_key))
        if retry > time.time():
            raise ApiError(429, "Too many failed sign-in attempts. Try again later.",
                           extra={"retry_after": int(retry - time.time())})

        row = c.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row is None:
            # Constant-ish work for unknown emails.
            ok = auth.verify_password(password, auth.DUMMY_HASH)
        else:
            ok = auth.verify_password(password, row["password_hash"])

        if not ok:
            auth.register_failure(c, email_key)
            auth.register_failure(c, ip_key)
            retry = max(auth.locked_until(c, email_key), auth.locked_until(c, ip_key))
            if retry > time.time():
                raise ApiError(429, "Too many failed sign-in attempts. Try again later.",
                               extra={"retry_after": int(retry - time.time())})
            raise ApiError(401, "Invalid email or password.")

        if row["blocked"]:
            raise ApiError(403, "Account is blocked.")

        auth.clear_throttles(c, email, ip)
        old_token = request.cookies.get(auth.SESSION_COOKIE_NAME)
        if old_token:
            auth.delete_session(c, old_token)  # rotate on every login (fixation)
        token, csrf = auth.create_session(c, row["id"], request.headers.get("User-Agent"))
        g.auth_user = row
        g.auth_session = {"csrf_token": csrf, "user_id": row["id"]}
        g.csrf_token = csrf
        db.log_event(
            c, "auth.login", actor_id=row["id"], detail="login",
            actor_role=row["role"], actor_name=row["name"], reason="Signed in",
        )
        c.commit()
        resp = jsonify(me_payload(row, csrf, demo_mode=False))
        resp.set_cookie(
            auth.SESSION_COOKIE_NAME, token,
            max_age=auth.SESSION_HOURS * 3600,
            httponly=True, secure=app.config["SESSION_COOKIE_SECURE"],
            samesite="Lax", path="/",
        )
        return resp, 200

    @app.post("/api/logout")
    def logout():
        token = request.cookies.get(auth.SESSION_COOKIE_NAME)
        c = conn()
        sess, user = auth.load_session(c, token) if token else (None, None)
        if sess is not None and user is not None:
            db.log_event(
                c, "auth.logout", actor_id=user["id"], detail="logout",
                actor_role=user["role"], actor_name=user["name"], reason="Signed out",
            )
            auth.delete_session(c, token)
        resp = jsonify(ok=True)
        resp.delete_cookie(auth.SESSION_COOKIE_NAME, path="/")
        return resp, 200

    @app.get("/api/me")
    def me():
        user = current_user()
        return jsonify(me_payload(user, g.csrf_token, demo_mode=app.config["DEMO_AUTH"]))

    @app.get("/api/auth/status")
    def auth_status():
        return jsonify(demo_mode=bool(app.config["DEMO_AUTH"]))

    # ---- judge clock simulator & synthetic demo presets ------------------
    @app.get("/api/clock")
    def get_clock():
        current_user(allow_demo_anon=True)
        return jsonify(clock.get_state(conn()))

    @app.post("/api/clock/advance")
    def advance_clock():
        current_user(allow_demo_anon=True)
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")
        units = {}
        for unit in ("hours", "minutes", "seconds"):
            val = data.get(unit, 0)
            if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val):
                raise ApiError(400, "Validation failed", {unit: "must be a finite number"})
            if val < 0:
                raise ApiError(400, "Validation failed", {unit: "must not be negative"})
            units[unit] = val
        c = conn()
        try:
            state = clock.advance(c, **units)
        except (ValueError, OverflowError) as exc:
            raise ApiError(400, str(exc))
        expired = rules.expire_listings(c)
        return jsonify(**state, expired_count=expired)

    @app.post("/api/clock/set")
    def set_clock():
        current_user(allow_demo_anon=True)
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")
        target = parse_time(data.get("time"))
        if target is None:
            raise ApiError(400, "Validation failed", {"time": "must be ISO 8601 with a UTC offset"})
        c = conn()
        state = clock.set_time(c, target)
        expired = rules.expire_listings(c)
        return jsonify(**state, expired_count=expired)

    @app.post("/api/clock/jump-to-expiry")
    def jump_to_expiry():
        current_user(allow_demo_anon=True)
        c = conn()
        target = clock.next_expiry_target(c)
        if target is None:
            raise ApiError(409, "No active listings with an upcoming deadline")
        state = clock.set_time(c, target["target_dt"])
        expired = rules.expire_listings(c)
        return jsonify(
            **state,
            expired_count=expired,
            jumped_to_listing_id=target["listing_id"],
            jumped_to_food_name=target["food_name"],
        )

    @app.post("/api/clock/reset")
    def reset_clock():
        current_user(allow_demo_anon=True)
        return jsonify(clock.reset(conn()))

    @app.get("/api/demo/scenarios")
    def list_demo_scenarios():
        current_user(allow_demo_anon=True)
        return jsonify(
            mock_data_notice=seed_mod.MOCK_DATA_NOTICE,
            presets=list(seed_mod.DEMO_PRESETS),
        )

    @app.post("/api/demo/scenarios")
    def load_demo_scenarios():
        current_user(allow_demo_anon=True)
        data = body_dict()
        preset = data.get("preset", "all")
        if not isinstance(preset, str) or preset not in seed_mod.DEMO_PRESET_IDS:
            raise ApiError(
                400,
                "Validation failed",
                {"preset": "must be one of: " + ", ".join(sorted(seed_mod.DEMO_PRESET_IDS))},
            )
        reset_clock = data.get("reset_clock", True)
        clear_all = data.get("clear_all", False)
        if not isinstance(reset_clock, bool):
            raise ApiError(400, "Validation failed", {"reset_clock": "must be a boolean"})
        if not isinstance(clear_all, bool):
            raise ApiError(400, "Validation failed", {"clear_all": "must be a boolean"})
        if clear_all and current_user()["role"] != "admin":
            raise ApiError(403, "Only admins can clear all data")
        result = seed_mod.seed_scenarios(
            conn(), preset=preset, reset_clock=reset_clock, clear_all=clear_all
        )
        return jsonify(result)

    def zone_filter(column):
        """Read ?zone=&scope= -> (where_sql, params, order_sql). No params -> no filter."""
        zone, scope = request.args.get("zone"), request.args.get("scope")
        if zone is None and scope is None:
            return "", (), ""
        if zone is None:
            raise ApiError(400, "Validation failed", {"zone": "required when scope is given"})
        if zone not in zones.ZONE_REGION:
            raise ApiError(400, "Validation failed", {"zone": "unknown zone; see GET /api/zones"})
        scope = scope or "local"
        if scope == "local":
            return f" AND {column} = ? ", (zone,), ""
        if scope == "region":
            members = zones.REGION_ZONES[zones.ZONE_REGION[zone]]
            marks = ",".join("?" * len(members))
            return f" AND {column} IN ({marks}) ", tuple(members), f"({column} = '{zone}') DESC, "
        raise ApiError(400, "Validation failed", {"scope": "must be 'local' or 'region'"})

    @app.get("/api/zones")
    def get_zones():
        return jsonify(mock_data=True, notice=zones.MOCK_NOTICE, regions=zones.REGIONS)

    NOTICE = ("PlateRelay does not certify food safety. Reviewing donor details is a manual check of "
              "typed registration details, not a food inspection. Canteens are responsible for safe "
              "storage and accurate allergen information; agencies should check food before "
              "distributing it.")

    @app.get("/api/notice")
    def notice():
        return jsonify(notice=NOTICE)

    @app.get("/api/safety-checklist")
    def safety_checklist():
        return jsonify(items=list(SAFETY_CHECKLIST), notice=NOTICE, required=True)

    @app.get("/api/stats")
    def stats():
        c = conn()
        counts = {s: 0 for s in ("available", "claimed", "collected", "expired", "cancelled")}
        for r in c.execute("SELECT status, COUNT(*) AS n FROM listings GROUP BY status"):
            counts[r["status"]] = r["n"]
        missed = c.execute("SELECT COUNT(*) FROM claims WHERE status = 'missed'").fetchone()[0]
        return jsonify(listings=counts, missed_claims=missed)

    @app.get("/api/directory-counts")
    def directory_counts():
        # Public aggregates only (no emails/names/ids) so the homepage can show
        # live counts while the full directory stays admin-only in real mode.
        c = conn()
        counts = {"canteen": 0, "agency": 0, "admin": 0, "individual": 0}
        for r in c.execute(
            "SELECT role, COUNT(*) AS n FROM users WHERE approved = 1 AND blocked = 0 GROUP BY role"
        ):
            if r["role"] in counts:
                counts[r["role"]] = r["n"]
        return jsonify(users=counts)

    @app.get("/api/users")
    def users():
        # Real deployments require an admin for the full directory (it exposes
        # email/approval state). Demo mode keeps the explicit legacy selector.
        if not app.config["DEMO_AUTH"]:
            require_admin()
        rows = conn().execute("SELECT * FROM users ORDER BY id").fetchall()
        return jsonify([account_json(u) for u in rows])

    @app.post("/api/listings")
    def create_listing():
        user = current_user()
        if user["role"] != "canteen":
            raise ApiError(403, "Only canteens can create listings")
        if not user["approved"]:
            raise ApiError(403, "Canteen is not approved")

        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")

        errors = {}
        for f in ("food_name", "quantity", "location"):
            v = data.get(f)
            if isinstance(v, (int, float)) and not isinstance(v, bool) and f == "quantity":
                v = str(v)
            if not isinstance(v, str) or not v.strip():
                errors[f] = "required non-empty string"
        diet = data.get("diet")
        if diet not in ("veg", "non-veg"):
            errors["diet"] = "must be 'veg' or 'non-veg'"
        allergens = data.get("allergens", [])
        if not isinstance(allergens, list) or not all(isinstance(a, str) and a.strip() for a in allergens):
            errors["allergens"] = "must be a list of non-empty strings"
        if data.get("checklist_accepted") is not True:
            errors["checklist_accepted"] = ("must be true: confirm the food was stored safely "
                                            "and allergens are listed")
        allow_individuals = data.get("allow_individual_claims", False)
        if not isinstance(allow_individuals, bool):
            errors["allow_individual_claims"] = "must be true or false"
        category = data.get("category", "cooked")
        if category not in ("cooked", "uncooked"):
            errors["category"] = "must be 'cooked' or 'uncooked'"
        now = db.utcnow()
        prepared = parse_time(data.get("prepared_at"))
        deadline = parse_time(data.get("pickup_deadline"))
        if prepared is None:
            errors["prepared_at"] = "must be ISO 8601 with a UTC offset"
        if deadline is None:
            errors["pickup_deadline"] = "must be ISO 8601 with a UTC offset"
        start, expires = now, deadline  # defaults: window opens now, hard expiry = window end
        if data.get("pickup_start") is not None:
            start = parse_time(data["pickup_start"])
            if start is None:
                errors["pickup_start"] = "must be ISO 8601 with a UTC offset"
        if data.get("expires_at") is not None:
            expires = parse_time(data["expires_at"])
            if expires is None:
                errors["expires_at"] = "must be ISO 8601 with a UTC offset"
        if prepared and deadline:
            if deadline <= prepared:
                errors["pickup_deadline"] = "must be after prepared_at"
            elif deadline <= now:
                errors["pickup_deadline"] = "must be in the future"
            if start and start >= deadline:
                errors["pickup_start"] = "must be before pickup_deadline"
            if expires and expires < deadline:
                errors["expires_at"] = "must not be before pickup_deadline"
        photo = None
        photo_loc = None
        if data.get("photo") is not None:
            try:
                photo = parse_photo(data["photo"])
            except ValueError as e:
                errors["photo"] = str(e)
            # Photos come only from in-app capture and must carry the device location.
            try:
                photo_loc = parse_photo_location(data.get("photo_location"))
            except ValueError as e:
                errors["photo_location"] = str(e)
        elif data.get("photo_location") is not None:
            errors["photo_location"] = "only allowed together with a photo"
        zone = data.get("zone", user["zone"])
        if zone is not None and zone not in zones.ZONE_REGION:
            errors["zone"] = "unknown zone; see GET /api/zones"
        if errors:
            raise ApiError(400, "Validation failed", errors)

        c = conn()
        cur = c.execute(
            "INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
            " pickup_deadline, location, checklist_accepted, status, created_at, category, pickup_start,"
            " expires_at, has_photo, zone, photo_source, photo_lat, photo_lng, photo_accuracy_m,"
            " photo_captured_at, allow_individual_claims)"
            " VALUES (?,?,?,?,?,?,?,?, 1, 'available', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (user["id"], data["food_name"].strip(), str(data["quantity"]).strip(), diet,
             json.dumps([a.strip() for a in allergens]), db.iso(prepared), db.iso(deadline),
             data["location"].strip(), db.iso(now), category, db.iso(start), db.iso(expires),
             1 if photo else 0, zone,
             "in_app_camera" if photo else None,
             photo_loc[0] if photo else None, photo_loc[1] if photo else None,
             photo_loc[2] if photo else None,
             db.iso(now) if photo else None,
             1 if allow_individuals else 0),
        )
        if photo:
            c.execute("INSERT INTO listing_photos (listing_id, mime, data) VALUES (?,?,?)",
                      (cur.lastrowid, photo[0], photo[1]))
        db.log_event(
            c,
            "listing_created",
            listing_id=cur.lastrowid,
            actor_id=user["id"],
            previous_status=None,
            new_status="OPEN",
            actor_role=user["role"],
            actor_name=user["name"],
            reason="Surplus batch posted with safety checklist confirmed",
        )
        c.commit()
        row = c.execute(LISTING_SELECT + "WHERE l.id = ?", (cur.lastrowid,)).fetchone()
        return jsonify(listing_json(row)), 201

    @app.get("/api/listings/<int:lid>/photo")
    def listing_photo(lid):
        # Public on purpose: <img> tags cannot send the X-User-Id header.
        row = conn().execute("SELECT mime, data FROM listing_photos WHERE listing_id = ?", (lid,)).fetchone()
        if row is None:
            raise ApiError(404, "No photo")
        resp = app.response_class(row["data"], mimetype=row["mime"])
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["Cache-Control"] = "public, max-age=3600"
        return resp

    def optional_user():
        """Return authenticated user if X-User-Id header is sent, else None."""
        if request.headers.get("X-User-Id") is None:
            return None
        return current_user()

    def enrich_batches(c, rows, user=None, now_dt=None):
        """Attach audit status, non-secret claim summary, and recovery metadata without leaking codes."""
        if not rows:
            return []
        now_dt = now_dt or db.utcnow(c)
        lids = [r["id"] for r in rows]
        marks = ",".join("?" * len(lids))
        claim_rows = c.execute(
            f"SELECT cl.*, ag.name AS agency_name FROM claims cl "
            f"JOIN users ag ON ag.id = cl.agency_id "
            f"WHERE cl.listing_id IN ({marks}) ORDER BY cl.id DESC",
            tuple(lids),
        ).fetchall()
        latest_claims = {}
        for cl in claim_rows:
            if cl["listing_id"] not in latest_claims:
                latest_claims[cl["listing_id"]] = cl

        enriched = []
        for r in rows:
            item = listing_json(r, now_dt=now_dt)
            item["audit_status"] = "REMOVED" if item["flagged_unsafe"] else audit.status_label(r["status"])
            cl = latest_claims.get(r["id"])
            if cl is not None:
                item["latest_claim"] = {
                    "claim_id": cl["id"],
                    "agency_id": cl["agency_id"],
                    "agency_name": cl["agency_name"],
                    "status": cl["status"],
                    "reason": cl["reason"],
                    "created_at": cl["created_at"],
                    "checklist_accepted_at": cl["checklist_accepted_at"],
                }
                if (
                    user is not None
                    and user["role"] in ("agency", "individual")
                    and cl["agency_id"] == user["id"]
                    and cl["status"] in ("active", "collected")
                ):
                    item["my_pickup_code"] = cl["pickup_code"]
                else:
                    item["my_pickup_code"] = None
            else:
                item["latest_claim"] = None
                item["my_pickup_code"] = None

            rec_info = recovery.classify_recovery_eligibility(r, now_dt)
            rec_info.pop("expires_dt", None)
            item["recovery"] = rec_info
            item["recovery_needed"] = bool(
                r["status"] == "expired"
                and r["recovery_status"] in ("pending_recovery", None)
                and cl is not None
                and cl["status"] == "missed"
            )
            enriched.append(item)
        return enriched

    @app.get("/api/listings")
    def list_listings():
        # Real mode: any authenticated user may view the public feed.
        # Demo mode: preserves the previous anonymous/demo read.
        current_user(allow_demo_anon=True)
        c = conn()
        rules.expire_listings(c)
        where, params, order = zone_filter("l.zone")  # zone is validated, safe to inline in order
        rows = c.execute(
            LISTING_SELECT + "WHERE l.status = 'available' AND COALESCE(l.flagged_unsafe, 0) = 0 "
            "AND u.blocked = 0 " + where + "ORDER BY " + order + "l.pickup_deadline ASC, l.id ASC",
            params,
        ).fetchall()
        return jsonify([listing_json(r) for r in rows])

    @app.get("/api/batches")
    def list_batches():
        current_user(allow_demo_anon=True)
        c = conn()
        rules.expire_listings(c)
        user = current_user(allow_demo_anon=True)
        where, params, order = zone_filter("l.zone")
        clauses = ["1=1"]
        q_params = []

        status_filter = (request.args.get("status") or "all").strip().lower()
        if status_filter == "all":
            clauses.append("(l.status != 'available' OR COALESCE(u.blocked, 0) = 0)")
        elif status_filter == "available":
            clauses.append("l.status = 'available' AND COALESCE(l.flagged_unsafe, 0) = 0 AND u.blocked = 0")
        elif status_filter in ("claimed", "collected", "expired", "cancelled"):
            clauses.append("l.status = ?")
            q_params.append(status_filter)
        elif status_filter == "removed":
            clauses.append("(l.status = 'cancelled' OR COALESCE(l.flagged_unsafe, 0) = 1)")
        elif status_filter == "recovery":
            clauses.append("l.status = 'expired' AND l.recovery_status IN ('pending_recovery')")

        category = (request.args.get("category") or "").strip().lower()
        if category in ("cooked", "uncooked"):
            clauses.append("l.category = ?")
            q_params.append(category)

        diet = (request.args.get("diet") or "").strip().lower()
        if diet in ("veg", "non-veg"):
            clauses.append("l.diet = ?")
            q_params.append(diet)

        q_params.extend(params)

        sql = (
            LISTING_SELECT + "WHERE " + " AND ".join(clauses) + where +
            " ORDER BY " + order +
            " CASE l.status WHEN 'available' THEN 0 WHEN 'claimed' THEN 1 WHEN 'expired' THEN 2 "
            "WHEN 'collected' THEN 3 ELSE 4 END, l.pickup_deadline ASC, l.id DESC"
        )
        rows = c.execute(sql, tuple(q_params)).fetchall()
        return jsonify(enrich_batches(c, rows, user=user, now_dt=db.utcnow(c)))

    @app.get("/api/listings/<int:lid>")
    def get_listing_detail(lid):
        current_user(allow_demo_anon=True)
        c = conn()
        rules.expire_listings(c)
        user = current_user(allow_demo_anon=True)
        row = c.execute(LISTING_SELECT + "WHERE l.id = ?", (lid,)).fetchone()
        if row is None:
            raise ApiError(404, "Listing not found")
        return jsonify(enrich_batches(c, [row], user=user, now_dt=db.utcnow(c))[0])

    # ---- claim lifecycle -------------------------------------------------
    def get_listing(lid):
        row = conn().execute("SELECT * FROM listings WHERE id = ?", (lid,)).fetchone()
        if row is None:
            raise ApiError(404, "Listing not found")
        return row

    def require_owner(user, listing):
        if user["role"] != "canteen":
            raise ApiError(403, "Only canteens can do this")
        if listing["canteen_id"] != user["id"]:
            raise ApiError(403, "Not your listing")

    def active_claim(lid):
        return conn().execute(
            "SELECT * FROM claims WHERE listing_id = ? AND status = 'active'", (lid,)
        ).fetchone()

    def body_dict():
        data = request.get_json(silent=True)
        return data if isinstance(data, dict) else {}

    def close_claim(c, listing, claim, claim_status, reason=None):
        """Claim ends; listing reopens if before deadline/hard expiry and not flagged, else expires."""
        now_iso = db.iso(db.utcnow(c))
        expires_ok = listing["expires_at"] is None or listing["expires_at"] > now_iso
        not_flagged = not bool(listing["flagged_unsafe"])
        new = "available" if (listing["pickup_deadline"] > now_iso and expires_ok and not_flagged) else "expired"
        cur = c.execute(
            "UPDATE listings SET status = ?, lock_version = lock_version + 1 WHERE id = ? AND status = 'claimed'",
            (new, listing["id"]),
        )
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Listing is no longer claimed")
        c.execute("UPDATE claims SET status = ?, reason = ? WHERE id = ? AND status = 'active'",
                  (claim_status, reason, claim["id"]))
        return new

    def find_alternative_listings(c, lid, agency_id, reference_zone, now_dt, limit=5):
        """Return available, unblocked, unflagged batches not missed by this agency, nearest zone first."""
        now_iso = db.iso(now_dt)
        ref_region = zones.region_of(reference_zone)
        rows = c.execute(
            LISTING_SELECT + "WHERE l.id != ? AND l.status = 'available' "
            "AND COALESCE(l.flagged_unsafe, 0) = 0 AND u.blocked = 0 "
            "AND l.pickup_deadline > ? AND (l.expires_at IS NULL OR l.expires_at > ?) "
            "AND NOT EXISTS (SELECT 1 FROM claims mc WHERE mc.listing_id = l.id "
            "AND mc.agency_id = ? AND mc.status = 'missed') "
            "ORDER BY l.pickup_deadline ASC, l.id ASC",
            (lid, now_iso, now_iso, agency_id),
        ).fetchall()
        items = []
        for r in rows:
            item = listing_json(r, now_dt=now_dt)
            same_zone = bool(reference_zone and item["zone"] == reference_zone)
            same_region = bool(ref_region and item["region"] == ref_region)
            item["same_zone"] = same_zone
            item["same_region"] = same_region
            items.append(item)
        items.sort(key=lambda x: (not x["same_zone"], not x["same_region"], x["pickup_deadline"], x["id"]))
        return items[:limit]

    def build_claim_conflict(c, existing, user, *, reason, expected_version=None):
        """Build structured conflict state for a rejected atomic claim (never exposes pickup_code)."""
        lock_ver = int(existing["lock_version"] or 1) if "lock_version" in existing.keys() else 1
        conflict = {
            "reason": reason,
            "listing_id": existing["id"],
            "food_name": existing["food_name"],
            "current_status": existing["status"],
            "audit_status": audit.status_label(existing["status"]),
            "lock_version": lock_ver,
            "expected_version": expected_version,
        }
        if existing["status"] == "claimed":
            act_cl = c.execute(
                "SELECT cl.id, cl.agency_id, cl.created_at, ag.name AS agency_name "
                "FROM claims cl JOIN users ag ON ag.id = cl.agency_id "
                "WHERE cl.listing_id = ? AND cl.status = 'active' LIMIT 1",
                (existing["id"],),
            ).fetchone()
            if act_cl is not None:
                conflict["claimed_by_agency_id"] = act_cl["agency_id"]
                conflict["claimed_by_agency"] = act_cl["agency_name"]
                conflict["claimed_at"] = act_cl["created_at"]
        return conflict

    def execute_atomic_claim(c, lid, user, *, expected_version=None, checklist_accepted=False):
        """Acquire atomic claim lock on a listing, or raise ApiError(409) with conflict + alternatives.

        Every claim path must pass checklist_accepted=True; its time is stored in the same transaction.
        """
        if checklist_accepted is not True:
            raise ApiError(400, "Validation failed", {"checklist_accepted": (
                "must be true: confirm you will check the food and keep it safely during transport")})
        code = f"{secrets.randbelow(10000):04d}"
        now_dt = db.utcnow(c)
        now = db.iso(now_dt)
        if expected_version is not None:
            cur = c.execute(
                "UPDATE listings SET status = 'claimed', lock_version = lock_version + 1 "
                "WHERE id = ? AND status = 'available' AND lock_version = ? "
                "AND COALESCE(flagged_unsafe, 0) = 0 "
                "AND pickup_deadline > ? AND (expires_at IS NULL OR expires_at > ?) "
                "AND canteen_id IN (SELECT id FROM users WHERE blocked = 0)",
                (lid, expected_version, now, now),
            )
        else:
            cur = c.execute(
                "UPDATE listings SET status = 'claimed', lock_version = lock_version + 1 "
                "WHERE id = ? AND status = 'available' "
                "AND COALESCE(flagged_unsafe, 0) = 0 "
                "AND pickup_deadline > ? AND (expires_at IS NULL OR expires_at > ?) "
                "AND canteen_id IN (SELECT id FROM users WHERE blocked = 0)",
                (lid, now, now),
            )

        if cur.rowcount != 1:
            c.rollback()
            existing = c.execute("SELECT * FROM listings WHERE id = ?", (lid,)).fetchone()
            if existing is None:
                raise ApiError(404, "Listing not found")

            ref_zone = existing["zone"] or user["zone"]
            alternatives = find_alternative_listings(c, lid, user["id"], ref_zone, now_dt)
            lock_ver = int(existing["lock_version"] or 1) if "lock_version" in existing.keys() else 1

            if existing["flagged_unsafe"]:
                conflict = build_claim_conflict(
                    c, existing, user, reason="flagged_unsafe", expected_version=expected_version
                )
                raise ApiError(
                    409,
                    "Listing was flagged unsafe/spoiled and removed",
                    extra={"conflict": conflict, "alternatives": alternatives},
                )
            if existing["status"] == "claimed":
                conflict = build_claim_conflict(
                    c, existing, user, reason="already_claimed", expected_version=expected_version
                )
                is_self = conflict.get("claimed_by_agency_id") == user["id"]
                if is_self:
                    conflict["reason"] = "already_claimed_by_you"
                msg = (
                    "Your agency already holds the active claim on this listing"
                    if is_self
                    else "Listing is already claimed by another agency"
                )
                db.log_event(
                    c,
                    "claim_conflict",
                    listing_id=lid,
                    actor_id=user["id"],
                    created_at=now_dt,
                    previous_status="CLAIMED",
                    new_status="CLAIMED",
                    actor_role=user["role"],
                    actor_name=user["name"],
                    reason=f"Atomic lock conflict ({conflict['reason']}) at lock v{lock_ver}",
                )
                c.commit()
                raise ApiError(409, msg, extra={"conflict": conflict, "alternatives": alternatives})
            if existing["status"] == "expired" or existing["pickup_deadline"] <= now or (
                existing["expires_at"] and existing["expires_at"] <= now
            ):
                conflict = build_claim_conflict(
                    c, existing, user, reason="expired", expected_version=expected_version
                )
                raise ApiError(
                    409,
                    "Listing has expired and claiming is locked",
                    extra={"conflict": conflict, "alternatives": alternatives},
                )
            if existing["status"] == "available" and expected_version is not None and lock_ver != expected_version:
                conflict = build_claim_conflict(
                    c, existing, user, reason="version_mismatch", expected_version=expected_version
                )
                db.log_event(
                    c,
                    "claim_conflict",
                    listing_id=lid,
                    actor_id=user["id"],
                    created_at=now_dt,
                    previous_status="OPEN",
                    new_status="OPEN",
                    actor_role=user["role"],
                    actor_name=user["name"],
                    reason=f"Stale lock_version {expected_version} != current v{lock_ver}",
                )
                c.commit()
                raise ApiError(
                    409,
                    "Listing changed since you loaded it (stale lock_version); refresh and retry",
                    extra={"conflict": conflict, "alternatives": alternatives},
                )

            conflict = build_claim_conflict(
                c, existing, user, reason=existing["status"], expected_version=expected_version
            )
            raise ApiError(
                409,
                "Listing is not available to claim",
                extra={"conflict": conflict, "alternatives": alternatives},
            )

        missed = c.execute(
            "SELECT 1 FROM claims WHERE listing_id = ? AND agency_id = ? AND status = 'missed'",
            (lid, user["id"]),
        ).fetchone()
        if missed:
            c.rollback()
            existing = c.execute("SELECT * FROM listings WHERE id = ?", (lid,)).fetchone()
            ref_zone = existing["zone"] or user["zone"]
            alternatives = find_alternative_listings(c, lid, user["id"], ref_zone, now_dt)
            conflict = build_claim_conflict(
                c, existing, user, reason="missed_pickup_barred", expected_version=expected_version
            )
            raise ApiError(
                409,
                "Your agency missed this pickup and cannot reclaim it",
                extra={"conflict": conflict, "alternatives": alternatives},
            )
        try:
            cl = c.execute(
                "INSERT INTO claims (listing_id, agency_id, status, pickup_code, created_at, "
                "checklist_accepted_at) VALUES (?,?, 'active', ?, ?, ?)",
                (lid, user["id"], code, now, now),
            )
        except sqlite3.IntegrityError:
            c.rollback()
            existing = c.execute("SELECT * FROM listings WHERE id = ?", (lid,)).fetchone()
            ref_zone = existing["zone"] or user["zone"]
            alternatives = find_alternative_listings(c, lid, user["id"], ref_zone, now_dt)
            conflict = build_claim_conflict(
                c, existing, user, reason="already_claimed", expected_version=expected_version
            )
            db.log_event(
                c,
                "claim_conflict",
                listing_id=lid,
                actor_id=user["id"],
                created_at=now_dt,
                previous_status="CLAIMED",
                new_status="CLAIMED",
                actor_role=user["role"],
                actor_name=user["name"],
                reason="Concurrent active-claim constraint triggered",
            )
            c.commit()
            raise ApiError(
                409,
                "Listing already has an active claim",
                extra={"conflict": conflict, "alternatives": alternatives},
            )

        row = c.execute(LISTING_SELECT + "WHERE l.id = ?", (lid,)).fetchone()
        new_version = int(row["lock_version"] or 1)
        db.log_event(
            c,
            "claimed",
            listing_id=lid,
            actor_id=user["id"],
            detail=f"lock v{new_version}",
            created_at=now_dt,
            previous_status="OPEN",
            new_status="CLAIMED",
            actor_role=user["role"],
            actor_name=user["name"],
            reason="Claimed by approved receiver agency",
        )
        c.commit()
        return cl.lastrowid, code, listing_json(row, now_dt=now_dt)

    # An agency may claim only if approved, not blocked, and its profile was verified by an admin.
    VERIFIED_AGENCY_SQL = (
        "SELECT u.* FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.role = 'agency' "
        "AND u.approved = 1 AND u.blocked = 0 AND p.status = 'verified' ")

    def agency_verified(uid):
        return conn().execute(VERIFIED_AGENCY_SQL + "AND u.id = ?", (uid,)).fetchone() is not None

    def claimant_in_good_standing(uid):
        """Agencies must stay verified; individuals must stay approved and unblocked."""
        u = conn().execute("SELECT role, approved, blocked FROM users WHERE id = ?", (uid,)).fetchone()
        if u is None:
            return False
        if u["role"] == "individual":
            return bool(u["approved"]) and not u["blocked"]
        return agency_verified(uid)

    @app.post("/api/listings/<int:lid>/claim")
    def claim_listing(lid):
        user = current_user()
        if user["role"] == "individual":
            row = conn().execute("SELECT * FROM listings WHERE id = ?", (lid,)).fetchone()
            if row is None:
                raise ApiError(404, "Listing not found")
            if not user["approved"]:
                raise ApiError(403, "Individual accounts must be approved by an admin before claiming")
            if not row["allow_individual_claims"]:
                raise ApiError(403, "The donor has not allowed individuals to claim this batch")
            plates = plates_in_quantity(row["quantity"])
            if plates is None or plates > INDIVIDUAL_MAX_PLATES:
                raise ApiError(403, "Individuals can claim only batches of %d plates or fewer" % INDIVIDUAL_MAX_PLATES)
        elif user["role"] != "agency" or not agency_verified(user["id"]):
            raise ApiError(403, "Only verified receiver organisations (or eligible individuals) can claim")
        data = body_dict()
        expected_version = data.get("expected_version")
        if expected_version is not None:
            if isinstance(expected_version, bool) or not isinstance(expected_version, int) or expected_version < 1:
                raise ApiError(400, "Validation failed", {"expected_version": "must be a positive integer"})
        c = conn()
        claim_id, code, listing = execute_atomic_claim(
            c, lid, user, expected_version=expected_version,
            checklist_accepted=data.get("checklist_accepted"),
        )
        accepted_at = c.execute("SELECT checklist_accepted_at FROM claims WHERE id = ?",
                                (claim_id,)).fetchone()[0]
        return jsonify(
            claim_id=claim_id,
            pickup_code=code,
            checklist_accepted_at=accepted_at,
            lock_version=listing["lock_version"],
            listing=listing,
        ), 201

    @app.post("/api/listings/<int:lid>/simulate-race")
    def simulate_competing_claim_race(lid):
        caller = current_user()
        if caller["role"] not in ("admin", "canteen", "agency"):
            raise ApiError(403, "Unauthorized role")
        if not app.config["DEMO_AUTH"] and caller["role"] != "admin":
            raise ApiError(403, "Admin only")
        c = conn()
        listing = get_listing(lid)
        if listing["flagged_unsafe"]:
            raise ApiError(409, "Listing was flagged unsafe/spoiled and removed")
        if listing["status"] != "available":
            raise ApiError(409, "Listing must be available to simulate a competing claim race")

        # Same eligibility as a real claim: approved, unblocked, verified profile, not barred by a miss.
        agencies = c.execute(
            VERIFIED_AGENCY_SQL +
            "AND u.id NOT IN (SELECT agency_id FROM claims WHERE listing_id = ? AND status = 'missed') "
            "ORDER BY u.id ASC",
            (lid,),
        ).fetchall()
        if len(agencies) < 2:
            raise ApiError(409, "At least two eligible verified, unblocked agencies are required to simulate a race")

        ag_a, ag_b = agencies[0], agencies[1]
        initial_version = int(listing["lock_version"] or 1)
        barrier = threading.Barrier(2)
        outcomes = []
        outcomes_lock = threading.Lock()

        def worker(ag_row):
            wc = db.connect(path)
            try:
                barrier.wait(timeout=5)
                # Simulated agencies accept the claim checklist, exactly like a real claim must.
                claim_id, _code, updated_listing = execute_atomic_claim(
                    wc, lid, ag_row, expected_version=initial_version, checklist_accepted=True
                )
                entry = {
                    "agency_id": ag_row["id"],
                    "agency_name": ag_row["name"],
                    "status_code": 201,
                    "claim_id": claim_id,
                    "lock_version": updated_listing["lock_version"],
                    "listing_status": updated_listing["status"],
                }
            except ApiError as exc:
                entry = {
                    "agency_id": ag_row["id"],
                    "agency_name": ag_row["name"],
                    "status_code": exc.status,
                    "error": exc.message,
                    **(exc.extra or {}),
                }
            finally:
                wc.close()
            with outcomes_lock:
                outcomes.append(entry)

        threads = [threading.Thread(target=worker, args=(ag,)) for ag in (ag_a, ag_b)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        winner = next((o for o in outcomes if o["status_code"] == 201), None)
        loser = next((o for o in outcomes if o["status_code"] != 201), None)
        if winner is None or loser is None:
            raise ApiError(409, "Competing race did not produce expected winner/conflict outcome")

        return jsonify(
            listing_id=lid,
            initial_lock_version=initial_version,
            winner=winner,
            loser=loser,
            audit_logged=True,
        )

    @app.post("/api/listings/<int:lid>/pickup")
    def pickup(lid):
        user = current_user()
        listing = get_listing(lid)
        require_owner(user, listing)
        code = body_dict().get("code")
        if not isinstance(code, str) or len(code) != 4 or not code.isdigit():
            raise ApiError(400, "Validation failed", {"code": "must be a 4-digit string"})
        claim = active_claim(lid)
        if listing["flagged_unsafe"]:
            raise ApiError(409, "Listing was flagged unsafe/spoiled and cannot be picked up")
        if listing["status"] != "claimed" or claim is None:
            raise ApiError(409, "Listing is not claimed")
        if listing["pickup_start"] and db.iso(db.utcnow()) < listing["pickup_start"]:
            raise ApiError(409, "Pickup window has not opened yet (opens %s)" % listing["pickup_start"])
        if not claimant_in_good_standing(claim["agency_id"]):
            raise ApiError(409, "The claimant is no longer verified/approved or is blocked; pickup cannot be confirmed")
        if not hmac.compare_digest(code, claim["pickup_code"]):
            raise ApiError(403, "Wrong pickup code")
        c = conn()
        cur = c.execute(
            "UPDATE listings SET status = 'collected', lock_version = lock_version + 1 "
            "WHERE id = ? AND status = 'claimed'",
            (lid,),
        )
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Listing is no longer claimed")
        c.execute("UPDATE claims SET status = 'collected' WHERE id = ? AND status = 'active'", (claim["id"],))
        db.log_event(
            c,
            "collected",
            listing_id=lid,
            actor_id=user["id"],
            previous_status="CLAIMED",
            new_status="PICKED_UP",
            actor_role=user["role"],
            actor_name=user["name"],
            reason=f"Handover confirmed (claim #{claim['id']})",
        )
        c.commit()
        return jsonify(id=lid, status="collected")

    @app.post("/api/listings/<int:lid>/missed")
    def missed(lid):
        user = current_user()
        listing = get_listing(lid)
        require_owner(user, listing)
        claim = active_claim(lid)
        if listing["flagged_unsafe"]:
            raise ApiError(409, "Listing was flagged unsafe/spoiled and cannot be picked up")
        if listing["status"] != "claimed" or claim is None:
            raise ApiError(409, "Listing is not claimed")
        if listing["pickup_start"] and db.iso(db.utcnow()) < listing["pickup_start"]:
            raise ApiError(409, "Pickup window has not opened yet (opens %s)" % listing["pickup_start"])
        raw_reason = body_dict().get("reason")
        if raw_reason is not None and (not isinstance(raw_reason, str) or not raw_reason.strip()):
            raise ApiError(400, "Validation failed", {"reason": "must be a non-empty string when provided"})
        reason_text = raw_reason.strip() if isinstance(raw_reason, str) else None
        c = conn()
        new = close_claim(c, listing, claim, "missed", reason_text)
        now_dt = db.utcnow(c)
        now_iso = db.iso(now_dt)
        if new == "available":
            relist_reason = reason_text or "Pickup marked missed by donor; batch reopened for claim"
            c.execute(
                "UPDATE listings SET relist_count = relist_count + 1, recovery_status = 'relisted', "
                "last_recovery_reason = ? WHERE id = ?",
                (relist_reason, lid),
            )
            audit_reason = relist_reason
        else:
            expires_iso = listing["expires_at"] or listing["pickup_deadline"]
            rec_status = "pending_recovery" if expires_iso > now_iso else "expired_final"
            audit_reason = reason_text or "Pickup marked missed past deadline; batch expired"
            c.execute(
                "UPDATE listings SET recovery_status = ?, last_recovery_reason = ? WHERE id = ?",
                (rec_status, audit_reason, lid),
            )
        db.log_event(
            c,
            "missed",
            listing_id=lid,
            actor_id=user["id"],
            detail="listing " + new,
            previous_status="CLAIMED",
            new_status="RELISTED" if new == "available" else "EXPIRED",
            actor_role=user["role"],
            actor_name=user["name"],
            reason=audit_reason,
        )
        c.commit()
        updated = c.execute("SELECT relist_count, recovery_status FROM listings WHERE id = ?", (lid,)).fetchone()
        return jsonify(
            id=lid,
            status=new,
            relist_count=int(updated["relist_count"] or 0),
            recovery_status=updated["recovery_status"],
        )

    # ---- missed-pickup & no-show recovery flow -------------------------
    @app.get("/api/recovery")
    def get_recovery_queue():
        user = current_user()
        if user["role"] not in ("canteen", "admin"):
            raise ApiError(403, "Only canteens and admins can access no-show recovery")
        c = conn()
        rules.expire_listings(c)
        return jsonify(recovery.list_recovery_cases(c, user))

    @app.post("/api/listings/<int:lid>/recover")
    def recover_missed_listing(lid):
        user = current_user()
        if user["role"] not in ("canteen", "admin"):
            raise ApiError(403, "Only canteens and admins can recover missed listings")
        listing = get_listing(lid)
        if user["role"] == "canteen" and listing["canteen_id"] != user["id"]:
            raise ApiError(403, "Not your listing")
        data = body_dict()
        action = data.get("action")
        if action not in ("relist", "expire"):
            raise ApiError(400, "Validation failed", {"action": "must be 'relist' or 'expire'"})
        reason = data.get("reason")
        if reason is not None and (not isinstance(reason, str) or not reason.strip()):
            raise ApiError(400, "Validation failed", {"reason": "must be a non-empty string"})
        new_deadline_dt = None
        if data.get("new_pickup_deadline") is not None:
            new_deadline_dt = parse_time(data["new_pickup_deadline"])
            if new_deadline_dt is None:
                raise ApiError(400, "Validation failed", {"new_pickup_deadline": "must be ISO 8601 with a UTC offset"})
        c = conn()
        try:
            result = recovery.recover_listing(
                c,
                listing,
                user,
                action=action,
                reason=reason,
                new_deadline_dt=new_deadline_dt,
            )
        except ValueError as exc:
            raise ApiError(400, str(exc))
        except RuntimeError as exc:
            raise ApiError(409, str(exc))
        return jsonify(result)

    # ---- expiry & safe-window enforcement -------------------------------
    @app.post("/api/listings/<int:lid>/flag-unsafe")
    def flag_listing_unsafe(lid):
        user = current_user()
        if user["role"] not in ("canteen", "admin"):
            raise ApiError(403, "Only canteens and admins can flag unsafe batches")
        listing = get_listing(lid)
        if user["role"] == "canteen" and listing["canteen_id"] != user["id"]:
            raise ApiError(403, "Not your listing")
        reason = body_dict().get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise ApiError(400, "Validation failed", {"reason": "required non-empty string"})
        clean_reason = reason.strip()
        if listing["flagged_unsafe"]:
            raise ApiError(409, "Listing is already flagged unsafe and removed")
        if listing["status"] in ("collected", "cancelled"):
            raise ApiError(409, f"Cannot flag listing in '{listing['status']}' status")

        c = conn()
        now_dt = db.utcnow(c)
        now_iso = db.iso(now_dt)
        prev_status = listing["status"]
        cur = c.execute(
            "UPDATE listings SET status = 'cancelled', lock_version = lock_version + 1, "
            "flagged_unsafe = 1, unsafe_reason = ?, "
            "flagged_at = ?, flagged_by = ?, recovery_status = 'removed_unsafe' "
            "WHERE id = ? AND status = ? AND COALESCE(flagged_unsafe, 0) = 0",
            (clean_reason, now_iso, user["id"], lid, prev_status),
        )
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Listing state changed concurrently")
        c.execute(
            "UPDATE claims SET status = 'cancelled', reason = ? WHERE listing_id = ? AND status = 'active'",
            (f"Batch removed as unsafe/spoiled: {clean_reason}", lid),
        )
        prev_audit_map = {
            "available": "OPEN",
            "claimed": "CLAIMED",
            "expired": "EXPIRED",
        }
        db.log_event(
            c,
            "flagged_unsafe",
            listing_id=lid,
            actor_id=user["id"],
            detail=clean_reason,
            created_at=now_dt,
            previous_status=prev_audit_map.get(prev_status, prev_status.upper()),
            new_status="REMOVED",
            actor_role=user["role"],
            actor_name=user["name"],
            reason=f"Flagged unsafe/spoiled and removed: {clean_reason}",
        )
        c.commit()
        return jsonify(
            id=lid,
            status="cancelled",
            audit_status="REMOVED",
            flagged_unsafe=True,
            unsafe_reason=clean_reason,
            flagged_at=now_iso,
        )

    @app.get("/api/enforcement")
    def get_enforcement_summary():
        user = current_user()
        c = conn()
        expired_now = rules.expire_listings(c)
        clock_state = clock.get_state(c)

        where = "1=1"
        args = []
        if user["role"] == "canteen":
            where = "l.canteen_id = ?"
            args.append(user["id"])
        elif user["role"] == "agency":
            where = "(l.status = 'available' OR EXISTS (SELECT 1 FROM claims cl WHERE cl.listing_id = l.id AND cl.agency_id = ?))"
            args.append(user["id"])
        elif user["role"] == "individual":
            # Individuals browse open listings only; they never see other parties' claims.
            where = "l.status = 'available'"

        rows = c.execute(
            LISTING_SELECT + f"WHERE {where} ORDER BY l.pickup_deadline ASC, l.id ASC", args
        ).fetchall()
        items = [listing_json(r) for r in rows]
        urgent = [
            x for x in items
            if x["status"] in ("available", "claimed") and x["urgency_level"] in ("critical", "warning")
        ]
        upcoming = [
            x for x in items
            if x["status"] in ("available", "claimed") and x["urgency_level"] == "upcoming"
        ]
        flagged = [x for x in items if x["flagged_unsafe"]]
        expired = [x for x in items if x["status"] == "expired"]
        return jsonify(
            current_time=clock_state["current_time"],
            simulation_mode=clock_state["simulation_mode"],
            auto_expired_on_scan=expired_now,
            thresholds={
                "closing_soon_minutes": rules.CLOSING_SOON_MINUTES,
                "critical_minutes": rules.CRITICAL_WINDOW_MINUTES,
                "cooked_holding_caution_minutes": rules.COOKED_HOLDING_CAUTION_MINUTES,
            },
            counts={
                "urgent": len(urgent),
                "upcoming": len(upcoming),
                "flagged_unsafe": len(flagged),
                "expired": len(expired),
            },
            urgent_batches=urgent,
            flagged_batches=flagged,
        )

    @app.post("/api/listings/<int:lid>/release")
    def release(lid):
        user = current_user()
        if user["role"] not in ("agency", "individual"):
            raise ApiError(403, "Only the claimant can release a claim")
        listing = get_listing(lid)
        claim = active_claim(lid)
        if claim is None or claim["agency_id"] != user["id"]:
            raise ApiError(403, "You do not hold an active claim on this listing")
        reason = body_dict().get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise ApiError(400, "Validation failed", {"reason": "required non-empty string"})
        c = conn()
        new = close_claim(c, listing, claim, "cancelled", reason.strip())
        db.log_event(
            c,
            "released",
            listing_id=lid,
            actor_id=user["id"],
            detail=reason.strip(),
            previous_status="CLAIMED",
            new_status="RELISTED" if new == "available" else "EXPIRED",
            actor_role=user["role"],
            actor_name=user["name"],
            reason=reason.strip(),
        )
        c.commit()
        return jsonify(id=lid, status=new)

    @app.post("/api/listings/<int:lid>/cancel")
    def cancel(lid):
        user = current_user()
        listing = get_listing(lid)
        require_owner(user, listing)
        raw_reason = body_dict().get("reason")
        reason_text = raw_reason.strip() if isinstance(raw_reason, str) and raw_reason.strip() else "Cancelled by donor canteen"
        c = conn()
        cur = c.execute(
            "UPDATE listings SET status = 'cancelled', lock_version = lock_version + 1 "
            "WHERE id = ? AND status = 'available'",
            (lid,),
        )
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Only unclaimed available listings can be cancelled")
        db.log_event(
            c,
            "cancelled",
            listing_id=lid,
            actor_id=user["id"],
            detail=reason_text if isinstance(raw_reason, str) and raw_reason.strip() else None,
            previous_status="OPEN",
            new_status="REMOVED",
            actor_role=user["role"],
            actor_name=user["name"],
            reason=reason_text,
        )
        c.commit()
        return jsonify(id=lid, status="cancelled")

    # ---- admin & history -------------------------------------------------
    def admin_set(uid, column, value, event):
        user = current_user()
        if user["role"] != "admin":
            raise ApiError(403, "Admin only")
        if column == "blocked" and value == 1 and uid == user["id"]:
            raise ApiError(403, "Admins cannot block themselves")
        c = conn()
        cur = c.execute(f"UPDATE users SET {column} = ? WHERE id = ?", (value, uid))  # column is a literal below
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(404, "User not found")
        trans = {
            "user_approved": ("PENDING", "APPROVED"),
            "user_blocked": ("ACTIVE", "BLOCKED"),
            "user_unblocked": ("BLOCKED", "ACTIVE"),
        }.get(event, (None, None))
        db.log_event(
            c,
            event,
            actor_id=user["id"],
            detail=f"user {uid}",
            previous_status=trans[0],
            new_status=trans[1],
            actor_role=user["role"],
            actor_name=user["name"],
            reason=f"User #{uid} {event.replace('user_', '')} by admin",
        )
        c.commit()
        return jsonify(user_json(c.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()))

    @app.post("/api/users/<int:uid>/approve")
    def approve_user(uid):
        return admin_set(uid, "approved", 1, "user_approved")

    @app.post("/api/users/<int:uid>/block")
    def block_user(uid):
        return admin_set(uid, "blocked", 1, "user_blocked")

    @app.post("/api/users/<int:uid>/unblock")
    def unblock_user(uid):
        return admin_set(uid, "blocked", 0, "user_unblocked")

    @app.get("/api/my/listings")
    def my_listings():
        user = current_user()
        c = conn()
        if user["role"] in ("agency", "individual"):
            rows = c.execute(
                "SELECT l.*, u.name AS canteen_name, " + DONOR_STATUS + ", cl.id AS claim_id, cl.status AS claim_status, "
                "cl.pickup_code AS pickup_code FROM claims cl JOIN listings l ON l.id = cl.listing_id "
                "JOIN users u ON u.id = l.canteen_id WHERE cl.agency_id = ? ORDER BY cl.id DESC",
                (user["id"],)).fetchall()
            return jsonify([dict(listing_json(r), claim_id=r["claim_id"], claim_status=r["claim_status"],
                                 pickup_code=r["pickup_code"]) for r in rows])
        if user["role"] not in ("canteen", "admin"):
            return jsonify([])  # visitors/other roles: nothing of their own (claimants are handled above)
        where, args = ("WHERE l.canteen_id = ? ", (user["id"],)) if user["role"] == "canteen" else ("", ())
        rows = c.execute(
            "SELECT l.*, u.name AS canteen_name, " + DONOR_STATUS + ", ag.name AS claimed_by_name FROM listings l "
            "JOIN users u ON u.id = l.canteen_id "
            "LEFT JOIN claims cl ON cl.listing_id = l.id AND cl.status IN ('active','collected') "
            "LEFT JOIN users ag ON ag.id = cl.agency_id " + where + "ORDER BY l.id DESC", args).fetchall()
        return jsonify([dict(listing_json(r), claimed_by_name=r["claimed_by_name"]) for r in rows])

    # ---- verification profiles -------------------------------------------
    # Verification is a manual admin review of typed details, not a government check.
    PROFILE_FIELDS = ("org_name", "registration_number", "contact_person", "address")

    def profile_json(p, approved):
        return {"user_id": p["user_id"], "org_name": p["org_name"],
                "registration_type": p["registration_type"],
                "registration_number": p["registration_number"],
                "contact_person": p["contact_person"], "address": p["address"],
                "status": p["status"], "rejection_reason": p["rejection_reason"],
                "updated_at": p["updated_at"], "approved": bool(approved)}

    def own_profile_user():
        user = current_user()
        if user["role"] not in ("canteen", "agency"):
            raise ApiError(403, "Only canteens and agencies have profiles")
        return user

    @app.get("/api/profile")
    def get_profile():
        user = own_profile_user()
        p = conn().execute("SELECT * FROM profiles WHERE user_id = ?", (user["id"],)).fetchone()
        if p is None:
            raise ApiError(404, "No profile yet")
        return jsonify(profile_json(p, user["approved"]))

    @app.put("/api/profile")
    def put_profile():
        user = own_profile_user()
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")
        errors, vals = {}, {}
        for f in PROFILE_FIELDS:
            v = data.get(f)
            if not isinstance(v, str) or not v.strip() or len(v.strip()) > 200:
                errors[f] = "required non-empty string, at most 200 characters"
            else:
                vals[f] = v.strip()
        if errors:
            raise ApiError(400, "Validation failed", errors)
        kind = "FSSAI" if user["role"] == "canteen" else "NGO registration"
        c = conn()
        old = c.execute("SELECT * FROM profiles WHERE user_id = ?", (user["id"],)).fetchone()
        if old is not None and all(old[f] == vals[f] for f in PROFILE_FIELDS):
            return jsonify(profile_json(old, user["approved"]))  # nothing changed: keep status/approval
        now = db.iso(db.utcnow())
        c.execute(
            "INSERT INTO profiles (user_id, org_name, registration_type, registration_number, contact_person,"
            " address, status, rejection_reason, updated_at) VALUES (?,?,?,?,?,?, 'pending', NULL, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET org_name=excluded.org_name, "
            "registration_number=excluded.registration_number, contact_person=excluded.contact_person, "
            "address=excluded.address, status='pending', rejection_reason=NULL, updated_at=excluded.updated_at",
            (user["id"], vals["org_name"], kind, vals["registration_number"], vals["contact_person"],
             vals["address"], now))
        c.execute("UPDATE users SET approved = 0 WHERE id = ?", (user["id"],))
        db.log_event(
            c,
            "profile_submitted",
            actor_id=user["id"],
            previous_status=old["status"].upper() if old else None,
            new_status="PENDING",
            actor_role=user["role"],
            actor_name=user["name"],
            reason="Profile details submitted for admin review",
        )
        c.commit()
        p = c.execute("SELECT * FROM profiles WHERE user_id = ?", (user["id"],)).fetchone()
        return jsonify(profile_json(p, False))

    def require_admin():
        user = current_user()
        if user["role"] != "admin":
            raise ApiError(403, "Admin only")
        return user

    @app.get("/api/admin/profiles")
    def admin_profiles():
        require_admin()
        status = request.args.get("status")
        if status is not None and status not in ("pending", "verified", "rejected"):
            raise ApiError(400, "status must be pending, verified or rejected")
        rows = conn().execute(
            "SELECT p.*, u.name AS user_name, u.role, u.approved, u.blocked FROM profiles p "
            "JOIN users u ON u.id = p.user_id WHERE (? IS NULL OR p.status = ?) "
            "ORDER BY (p.status = 'pending') DESC, p.updated_at DESC, p.user_id", (status, status)).fetchall()
        return jsonify([dict(profile_json(r, r["approved"]), user_name=r["user_name"], role=r["role"],
                             blocked=bool(r["blocked"])) for r in rows])

    def review_profile(uid, status, reason=None):
        admin = require_admin()
        c = conn()
        cur = c.execute("UPDATE profiles SET status = ?, rejection_reason = ?, updated_at = ? WHERE user_id = ?",
                        (status, reason, db.iso(db.utcnow()), uid))
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(404, "Profile not found")
        c.execute("UPDATE users SET approved = ? WHERE id = ?", (1 if status == "verified" else 0, uid))
        db.log_event(
            c,
            "profile_" + status,
            actor_id=admin["id"],
            detail=f"user {uid}",
            previous_status="PENDING",
            new_status=status.upper(),
            actor_role=admin["role"],
            actor_name=admin["name"],
            reason=reason or f"Profile #{uid} {status} by admin",
        )
        c.commit()
        p = c.execute("SELECT * FROM profiles WHERE user_id = ?", (uid,)).fetchone()
        approved = c.execute("SELECT approved FROM users WHERE id = ?", (uid,)).fetchone()[0]
        return jsonify(profile_json(p, approved))

    @app.post("/api/admin/profiles/<int:uid>/verify")
    def verify_profile(uid):
        require_admin()
        return review_profile(uid, "verified")

    @app.post("/api/admin/profiles/<int:uid>/reject")
    def reject_profile(uid):
        require_admin()
        reason = body_dict().get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise ApiError(400, "Validation failed", {"reason": "required non-empty string"})
        return review_profile(uid, "rejected", reason.strip())

    # ---- demand tags (no auto-matching) ------------------------------------
    def demand_json(r):
        return {"id": r["id"], "agency_id": r["agency_id"], "agency_name": r["agency_name"],
                "quantity": r["quantity"], "unit": r["unit"], "diet": r["diet"], "zone": r["zone"],
                "region": zones.region_of(r["zone"]), "needed_by": r["needed_by"], "status": r["status"],
                "created_at": r["created_at"], "closed_at": r["closed_at"],
                "requester_role": r["requester_role"]}

    # Food requests ("booking"): posted by receivers, i.e. approved agencies or individuals.
    # agency_id holds the requester's user id for both (kept for compatibility).
    DEMAND_SELECT = ("SELECT d.*, u.name AS agency_name, u.role AS requester_role FROM demand_requests d "
                     "JOIN users u ON u.id = d.agency_id ")

    def approved_agency():
        user = current_user()
        if user["role"] not in ("agency", "individual") or not user["approved"]:
            raise ApiError(403, "Only approved receivers (agencies or individuals) can manage food requests")
        return user

    @app.post("/api/demand")
    def create_demand():
        user = approved_agency()
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")
        errors = {}
        qty = data.get("quantity")
        if isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0 or qty > 1_000_000:
            errors["quantity"] = "must be a positive integer"
        unit = data.get("unit")
        if not isinstance(unit, str) or not unit.strip() or len(unit.strip()) > 40:
            errors["unit"] = "required non-empty string, at most 40 characters"
        diet = data.get("diet")
        if diet not in ("veg", "non-veg", "any"):
            errors["diet"] = "must be 'veg', 'non-veg' or 'any'"
        zone = data.get("zone", user["zone"])
        if zone not in zones.ZONE_REGION:
            errors["zone"] = "unknown zone; see GET /api/zones"
        now = db.utcnow()
        needed_by = parse_time(data.get("needed_by"))
        if needed_by is None:
            errors["needed_by"] = "must be ISO 8601 with a UTC offset"
        elif needed_by <= now:
            errors["needed_by"] = "must be in the future"
        if errors:
            raise ApiError(400, "Validation failed", errors)
        c = conn()
        cur = c.execute(
            "INSERT INTO demand_requests (agency_id, quantity, unit, diet, zone, needed_by, status, created_at)"
            " VALUES (?,?,?,?,?,?, 'open', ?)",
            (user["id"], qty, unit.strip(), diet, zone, db.iso(needed_by), db.iso(now)))
        db.log_event(c, "demand_created", actor_id=user["id"], detail=f"demand {cur.lastrowid}")
        c.commit()
        return jsonify(demand_json(c.execute(DEMAND_SELECT + "WHERE d.id = ?", (cur.lastrowid,)).fetchone())), 201

    @app.post("/api/demand/<int:did>/close")
    def close_demand(did):
        user = approved_agency()
        c = conn()
        row = c.execute("SELECT * FROM demand_requests WHERE id = ?", (did,)).fetchone()
        if row is None:
            raise ApiError(404, "Demand request not found")
        if row["agency_id"] != user["id"]:
            raise ApiError(403, "Not your demand request")
        cur = c.execute("UPDATE demand_requests SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'open'",
                        (db.iso(db.utcnow()), did))
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Demand request is already closed")
        db.log_event(c, "demand_closed", actor_id=user["id"], detail=f"demand {did}")
        c.commit()
        return jsonify(demand_json(c.execute(DEMAND_SELECT + "WHERE d.id = ?", (did,)).fetchone()))

    @app.get("/api/demand")
    def list_demand():
        user = current_user()
        if user["role"] not in ("canteen", "agency", "admin", "individual"):
            raise ApiError(403, "Not allowed")
        where, params, order = zone_filter("d.zone")
        rows = conn().execute(
            DEMAND_SELECT + "WHERE d.status = 'open' AND d.needed_by > ? " + where +
            "ORDER BY " + order + "d.needed_by ASC, d.id ASC", (db.iso(db.utcnow()),) + params).fetchall()
        return jsonify([demand_json(r) for r in rows])

    # ---- volunteer offers (interest only; no matching or dispatch) ----------
    def volunteer_json(r):
        return {"id": r["id"], "user_id": r["user_id"], "user_name": r["user_name"],
                "user_role": r["user_role"], "listing_id": r["listing_id"], "note": r["note"],
                "status": r["status"], "created_at": r["created_at"], "withdrawn_at": r["withdrawn_at"]}

    VOLUNTEER_SELECT = ("SELECT v.*, u.name AS user_name, u.role AS user_role FROM volunteer_offers v "
                        "JOIN users u ON u.id = v.user_id ")

    @app.post("/api/volunteer")
    def offer_help():
        user = current_user()
        if user["role"] not in ("canteen", "agency", "individual") or not user["approved"]:
            raise ApiError(403, "Only approved accounts can offer help")
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ApiError(400, "Body must be a JSON object")
        errors = {}
        note = data.get("note")
        if not isinstance(note, str) or not note.strip() or len(note.strip()) > 280:
            errors["note"] = "required non-empty string, at most 280 characters"
        listing_id = data.get("listing_id")
        c = conn()
        if listing_id is not None:
            if isinstance(listing_id, bool) or not isinstance(listing_id, int):
                errors["listing_id"] = "must be an integer listing id or null"
            else:
                row = c.execute("SELECT status FROM listings WHERE id = ?", (listing_id,)).fetchone()
                if row is None:
                    errors["listing_id"] = "unknown listing"
                elif row["status"] not in ("available", "claimed"):
                    errors["listing_id"] = "listing is no longer open"
        if errors:
            raise ApiError(400, "Validation failed", errors)
        if listing_id is not None and c.execute(
                "SELECT 1 FROM volunteer_offers WHERE user_id = ? AND listing_id = ? AND status = 'open'",
                (user["id"], listing_id)).fetchone():
            raise ApiError(409, "You already offered help for this listing")
        cur = c.execute(
            "INSERT INTO volunteer_offers (user_id, listing_id, note, status, created_at) VALUES (?,?,?, 'open', ?)",
            (user["id"], listing_id, note.strip(), db.iso(db.utcnow())))
        db.log_event(c, "volunteer_offered", listing_id=listing_id, actor_id=user["id"],
                     detail=f"volunteer offer {cur.lastrowid}", actor_role=user["role"],
                     actor_name=user["name"], reason="Offered to help")
        c.commit()
        return jsonify(volunteer_json(c.execute(VOLUNTEER_SELECT + "WHERE v.id = ?", (cur.lastrowid,)).fetchone())), 201

    @app.get("/api/volunteer")
    def list_volunteer_offers():
        """Admins see all offers; canteens also see open offers on their listings; others see their own."""
        user = current_user()
        c = conn()
        if user["role"] == "admin":
            rows = c.execute(VOLUNTEER_SELECT + "ORDER BY v.id DESC").fetchall()
        elif user["role"] == "canteen":
            rows = c.execute(
                VOLUNTEER_SELECT + "WHERE v.user_id = ? OR (v.status = 'open' AND v.listing_id IN "
                "(SELECT id FROM listings WHERE canteen_id = ?)) ORDER BY v.id DESC",
                (user["id"], user["id"])).fetchall()
        else:
            rows = c.execute(VOLUNTEER_SELECT + "WHERE v.user_id = ? ORDER BY v.id DESC", (user["id"],)).fetchall()
        return jsonify([volunteer_json(r) for r in rows])

    @app.post("/api/volunteer/<int:vid>/withdraw")
    def withdraw_volunteer_offer(vid):
        user = current_user()
        c = conn()
        row = c.execute("SELECT * FROM volunteer_offers WHERE id = ?", (vid,)).fetchone()
        if row is None:
            raise ApiError(404, "Volunteer offer not found")
        if row["user_id"] != user["id"]:
            raise ApiError(403, "Not your volunteer offer")
        cur = c.execute("UPDATE volunteer_offers SET status = 'withdrawn', withdrawn_at = ? "
                        "WHERE id = ? AND status = 'open'", (db.iso(db.utcnow()), vid))
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Volunteer offer is already withdrawn")
        db.log_event(c, "volunteer_withdrawn", listing_id=row["listing_id"], actor_id=user["id"],
                     detail=f"volunteer offer {vid}", actor_role=user["role"], actor_name=user["name"],
                     reason="Withdrew offer to help")
        c.commit()
        return jsonify(volunteer_json(c.execute(VOLUNTEER_SELECT + "WHERE v.id = ?", (vid,)).fetchone()))

    @app.get("/api/history")
    def history():
        user = current_user()
        c = conn()
        cols = ("e.id, e.seq, e.listing_id, e.actor_id, e.actor_role, e.actor_name, "
                "e.type, e.previous_status, e.new_status, e.reason, e.detail, e.created_at, "
                "e.prev_hash, e.entry_hash")
        ccols = "cl.id, cl.listing_id, cl.agency_id, cl.status, cl.reason, cl.created_at"
        if user["role"] == "admin":
            events = c.execute(f"SELECT {cols} FROM events e ORDER BY e.id DESC").fetchall()
            claims = c.execute(f"SELECT {ccols} FROM claims cl ORDER BY cl.id DESC").fetchall()
            claims = [dict(r) for r in claims]
        elif user["role"] == "canteen":
            events = c.execute(
                f"SELECT {cols} FROM events e WHERE e.listing_id IN "
                "(SELECT id FROM listings WHERE canteen_id = ?) OR e.actor_id = ? ORDER BY e.id DESC",
                (user["id"], user["id"])).fetchall()
            claims = [dict(r) for r in c.execute(
                f"SELECT {ccols} FROM claims cl WHERE cl.listing_id IN "
                "(SELECT id FROM listings WHERE canteen_id = ?) ORDER BY cl.id DESC", (user["id"],))]
        else:
            events = c.execute(
                f"SELECT {cols} FROM events e LEFT JOIN users a ON a.id = e.actor_id "
                "WHERE e.actor_id = ? OR (e.listing_id IN (SELECT listing_id FROM claims WHERE agency_id = ?) "
                "AND (a.role IS NULL OR a.role != 'agency')) ORDER BY e.id DESC",
                (user["id"], user["id"])).fetchall()
            # Only the claiming agency ever sees its pickup code.
            claims = [dict(r) for r in c.execute(
                f"SELECT {ccols}, cl.pickup_code FROM claims cl WHERE cl.agency_id = ? ORDER BY cl.id DESC",
                (user["id"],))]
        return jsonify(events=[dict(r) for r in events], claims=claims)

    # ---- append-only audit trail & handover receipts ---------------------
    def _audit_filters():
        raw_lid = request.args.get("listing_id")
        listing_id = None
        if raw_lid is not None and raw_lid.strip() != "":
            try:
                listing_id = int(raw_lid)
            except ValueError:
                raise ApiError(400, "Validation failed", {"listing_id": "must be an integer"})
        event_type = (request.args.get("type") or "").strip() or None
        new_status = (request.args.get("status") or "").strip() or None
        return listing_id, event_type, new_status

    @app.get("/api/audit")
    def get_audit_trail():
        user = current_user()
        listing_id, event_type, new_status = _audit_filters()
        data = audit.query_audit_trail(
            conn(),
            user,
            listing_id=listing_id,
            event_type=event_type,
            new_status=new_status,
        )
        return jsonify(data)

    @app.get("/api/audit/integrity")
    def get_audit_integrity():
        current_user()
        return jsonify(audit.verify_integrity(conn()))

    @app.get("/api/audit/export")
    def export_audit_evidence():
        user = current_user()
        listing_id, event_type, new_status = _audit_filters()
        c = conn()
        trail = audit.query_audit_trail(
            c,
            user,
            listing_id=listing_id,
            event_type=event_type,
            new_status=new_status,
        )
        receipts = audit.list_receipts_for_user(c, user)
        if listing_id is not None:
            receipts = [r for r in receipts if r["batch"]["listing_id"] == listing_id]
        clock_state = clock.get_state(c)
        bundle = {
            "exported_at": clock_state["current_time"],
            "simulation_mode": clock_state["simulation_mode"],
            "exported_by": {"id": user["id"], "name": user["name"], "role": user["role"]},
            "non_certification_notice": audit.NON_CERTIFICATION_RECEIPT_NOTICE,
            "integrity": trail["integrity"],
            "filters": {
                "listing_id": listing_id,
                "type": event_type,
                "status": new_status,
            },
            "events": trail["events"],
            "handover_receipts": receipts,
        }
        resp = app.response_class(
            json.dumps(bundle, indent=2),
            mimetype="application/json",
        )
        if request.args.get("download") == "1":
            resp.headers["Content-Disposition"] = 'attachment; filename="platerelay-audit-evidence.json"'
        return resp

    @app.get("/api/receipts")
    def list_receipts():
        user = current_user()
        return jsonify(audit.list_receipts_for_user(conn(), user))

    @app.get("/api/listings/<int:lid>/receipt")
    def get_listing_receipt(lid):
        user = current_user()
        try:
            receipt = audit.build_receipt(conn(), lid, user)
        except LookupError as exc:
            raise ApiError(404, str(exc))
        except PermissionError as exc:
            raise ApiError(403, str(exc))
        except ValueError as exc:
            raise ApiError(409, str(exc))

        fmt = (request.args.get("format") or "json").lower()
        if fmt not in ("json", "text"):
            raise ApiError(400, "Validation failed", {"format": "must be 'json' or 'text'"})

        download = request.args.get("download") == "1"
        if fmt == "text":
            resp = app.response_class(
                audit.format_receipt_text(receipt),
                mimetype="text/plain; charset=utf-8",
            )
            if download:
                resp.headers["Content-Disposition"] = (
                    f'attachment; filename="platerelay-receipt-{lid}.txt"'
                )
            return resp

        resp = app.response_class(
            json.dumps(receipt, indent=2),
            mimetype="application/json",
        )
        if download:
            resp.headers["Content-Disposition"] = (
                f'attachment; filename="platerelay-receipt-{lid}.json"'
            )
        return resp

    @app.cli.command("create-admin")
    @click.option("--email", required=False, help="Admin email (prompted if omitted).")
    @click.option("--name", default="Administrator", show_default=True,
                  help="Display name for a new admin account.")
    def create_admin_command(email, name):
        """Create/update an admin account from the server/CLI (never via public API)."""
        email = (email or os.environ.get("PLATERELAY_ADMIN_EMAIL") or click.prompt("Admin email"))
        email = email.strip().lower()
        if not auth.EMAIL_RE.match(email) or len(email) > 254:
            raise click.ClickException("Invalid email address.")
        password = os.environ.get("PLATERELAY_ADMIN_PASSWORD") or getpass.getpass("Admin password: ")
        if not isinstance(password, str) or not 8 <= len(password) <= 128:
            raise click.ClickException("Password must be 8-128 characters.")
        c = db.connect(path)
        try:
            existing = c.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
            if existing is not None:
                uid = existing["id"]
                c.execute(
                    "UPDATE users SET password_hash=?, role='admin', approved=1, blocked=0 WHERE id=?",
                    (auth.hash_password(password), uid),
                )
            else:
                cur = c.execute(
                    "INSERT INTO users (name,email,password_hash,role,approved,blocked,zone)"
                    " VALUES (?,?,?,'admin',1,0,?)",
                    ((name or "Administrator").strip() or "Administrator", email,
                     auth.hash_password(password), zones.DEFAULT_ZONE),
                )
                uid = cur.lastrowid
            c.commit()
        finally:
            c.close()
        click.echo(f"Admin ready: id={uid} email={email}")

    @app.after_request
    def security_headers(resp):
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        resp.headers.setdefault("Referrer-Policy", "same-origin")
        if app.config["SESSION_COOKIE_SECURE"]:
            resp.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        return resp

    return app


if __name__ == "__main__":
    # Local development only. Production must use Gunicorn (see README) with
    # debug disabled; PLATERELAY_DEBUG is off by default.
    create_app().run(debug=os.environ.get("PLATERELAY_DEBUG") == "1")
