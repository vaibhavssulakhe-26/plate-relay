import json
import os
from datetime import datetime, timezone

from flask import Flask, g, jsonify, request, send_from_directory

import db
import rules
import seed as seed_mod


class ApiError(Exception):
    def __init__(self, status, message, fields=None):
        self.status, self.message, self.fields = status, message, fields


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


def create_app(db_path=None):
    app = Flask(__name__, static_folder="static", static_url_path="/static")
    path = db_path or os.environ.get("PLATERELAY_DB", "platerelay.db")
    db.init_db(path)
    seed_mod.seed(path)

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
        return jsonify(body), e.status

    @app.errorhandler(404)
    def not_found(_e):
        return jsonify(error="Not found"), 404

    @app.errorhandler(405)
    def bad_method(_e):
        return jsonify(error="Method not allowed"), 405

    def current_user():
        """Demo-only: identity comes from the X-User-Id header. NOT real authentication."""
        raw = request.headers.get("X-User-Id")
        if raw is None:
            raise ApiError(401, "Missing X-User-Id header")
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

    def user_json(u):
        return {"id": u["id"], "name": u["name"], "role": u["role"],
                "approved": bool(u["approved"]), "blocked": bool(u["blocked"])}

    def listing_json(r):
        return {
            "id": r["id"], "canteen_id": r["canteen_id"], "canteen_name": r["canteen_name"],
            "food_name": r["food_name"], "quantity": r["quantity"], "diet": r["diet"],
            "allergens": json.loads(r["allergens"]), "prepared_at": r["prepared_at"],
            "pickup_deadline": r["pickup_deadline"], "location": r["location"],
            "status": r["status"], "created_at": r["created_at"],
        }

    LISTING_SELECT = ("SELECT l.*, u.name AS canteen_name FROM listings l "
                      "JOIN users u ON u.id = l.canteen_id ")

    @app.get("/")
    def index():
        return send_from_directory(app.static_folder, "index.html")

    @app.get("/api/health")
    def health():
        return jsonify(status="ok")

    @app.get("/api/users")
    def users():
        rows = conn().execute("SELECT * FROM users ORDER BY id").fetchall()
        return jsonify([user_json(u) for u in rows])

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
        prepared = parse_time(data.get("prepared_at"))
        deadline = parse_time(data.get("pickup_deadline"))
        if prepared is None:
            errors["prepared_at"] = "must be ISO 8601 with a UTC offset"
        if deadline is None:
            errors["pickup_deadline"] = "must be ISO 8601 with a UTC offset"
        if prepared and deadline:
            if deadline <= prepared:
                errors["pickup_deadline"] = "must be after prepared_at"
            elif deadline <= db.utcnow():
                errors["pickup_deadline"] = "must be in the future"
        if errors:
            raise ApiError(400, "Validation failed", errors)

        c = conn()
        cur = c.execute(
            "INSERT INTO listings (canteen_id, food_name, quantity, diet, allergens, prepared_at,"
            " pickup_deadline, location, status, created_at) VALUES (?,?,?,?,?,?,?,?, 'available', ?)",
            (user["id"], data["food_name"].strip(), str(data["quantity"]).strip(), diet,
             json.dumps([a.strip() for a in allergens]), db.iso(prepared), db.iso(deadline),
             data["location"].strip(), db.iso(db.utcnow())),
        )
        db.log_event(c, "listing_created", listing_id=cur.lastrowid, actor_id=user["id"])
        c.commit()
        row = c.execute(LISTING_SELECT + "WHERE l.id = ?", (cur.lastrowid,)).fetchone()
        return jsonify(listing_json(row)), 201

    @app.get("/api/listings")
    def list_listings():
        c = conn()
        rules.expire_listings(c)
        rows = c.execute(
            LISTING_SELECT + "WHERE l.status = 'available' ORDER BY l.pickup_deadline ASC, l.id ASC"
        ).fetchall()
        return jsonify([listing_json(r) for r in rows])

    return app


if __name__ == "__main__":
    create_app().run(debug=True)
