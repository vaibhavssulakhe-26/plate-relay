import json
import hmac
import os
import secrets
import sqlite3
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

    @app.before_request
    def expire_first():
        # Expiry runs before every listing read or action.
        if request.path.startswith("/api/") and request.path != "/api/health":
            rules.expire_listings(conn())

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
        """Claim ends; listing reopens if the deadline is still ahead, else expires."""
        new = "available" if listing["pickup_deadline"] > db.iso(db.utcnow()) else "expired"
        cur = c.execute("UPDATE listings SET status = ? WHERE id = ? AND status = 'claimed'",
                        (new, listing["id"]))
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Listing is no longer claimed")
        c.execute("UPDATE claims SET status = ?, reason = ? WHERE id = ? AND status = 'active'",
                  (claim_status, reason, claim["id"]))
        return new

    @app.post("/api/listings/<int:lid>/claim")
    def claim_listing(lid):
        user = current_user()
        if user["role"] != "agency" or not user["approved"]:
            raise ApiError(403, "Only approved agencies can claim")
        c = conn()
        code = f"{secrets.randbelow(10000):04d}"
        now = db.iso(db.utcnow())
        cur = c.execute(
            "UPDATE listings SET status = 'claimed' WHERE id = ? AND status = 'available' AND pickup_deadline > ?",
            (lid, now),
        )
        if cur.rowcount != 1:
            c.rollback()
            get_listing(lid)  # 404 if it does not exist
            raise ApiError(409, "Listing is not available to claim")
        missed = c.execute("SELECT 1 FROM claims WHERE listing_id = ? AND agency_id = ? AND status = 'missed'",
                           (lid, user["id"])).fetchone()
        if missed:
            c.rollback()
            raise ApiError(409, "Your agency missed this pickup and cannot reclaim it")
        try:
            cl = c.execute("INSERT INTO claims (listing_id, agency_id, status, pickup_code, created_at) "
                           "VALUES (?,?, 'active', ?, ?)", (lid, user["id"], code, now))
        except sqlite3.IntegrityError:
            c.rollback()
            raise ApiError(409, "Listing already has an active claim")
        db.log_event(c, "claimed", listing_id=lid, actor_id=user["id"])
        c.commit()
        row = c.execute(LISTING_SELECT + "WHERE l.id = ?", (lid,)).fetchone()
        return jsonify(claim_id=cl.lastrowid, pickup_code=code, listing=listing_json(row)), 201

    @app.post("/api/listings/<int:lid>/pickup")
    def pickup(lid):
        user = current_user()
        listing = get_listing(lid)
        require_owner(user, listing)
        code = body_dict().get("code")
        if not isinstance(code, str) or len(code) != 4 or not code.isdigit():
            raise ApiError(400, "Validation failed", {"code": "must be a 4-digit string"})
        claim = active_claim(lid)
        if listing["status"] != "claimed" or claim is None:
            raise ApiError(409, "Listing is not claimed")
        if not hmac.compare_digest(code, claim["pickup_code"]):
            raise ApiError(403, "Wrong pickup code")
        c = conn()
        cur = c.execute("UPDATE listings SET status = 'collected' WHERE id = ? AND status = 'claimed'", (lid,))
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Listing is no longer claimed")
        c.execute("UPDATE claims SET status = 'collected' WHERE id = ? AND status = 'active'", (claim["id"],))
        db.log_event(c, "collected", listing_id=lid, actor_id=user["id"])
        c.commit()
        return jsonify(id=lid, status="collected")

    @app.post("/api/listings/<int:lid>/missed")
    def missed(lid):
        user = current_user()
        listing = get_listing(lid)
        require_owner(user, listing)
        claim = active_claim(lid)
        if listing["status"] != "claimed" or claim is None:
            raise ApiError(409, "Listing is not claimed")
        c = conn()
        new = close_claim(c, listing, claim, "missed")
        db.log_event(c, "missed", listing_id=lid, actor_id=user["id"], detail="listing " + new)
        c.commit()
        return jsonify(id=lid, status=new)

    @app.post("/api/listings/<int:lid>/release")
    def release(lid):
        user = current_user()
        if user["role"] != "agency":
            raise ApiError(403, "Only agencies can release a claim")
        listing = get_listing(lid)
        claim = active_claim(lid)
        if claim is None or claim["agency_id"] != user["id"]:
            raise ApiError(403, "You do not hold an active claim on this listing")
        reason = body_dict().get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise ApiError(400, "Validation failed", {"reason": "required non-empty string"})
        c = conn()
        new = close_claim(c, listing, claim, "cancelled", reason.strip())
        db.log_event(c, "released", listing_id=lid, actor_id=user["id"], detail=reason.strip())
        c.commit()
        return jsonify(id=lid, status=new)

    @app.post("/api/listings/<int:lid>/cancel")
    def cancel(lid):
        user = current_user()
        listing = get_listing(lid)
        require_owner(user, listing)
        c = conn()
        cur = c.execute("UPDATE listings SET status = 'cancelled' WHERE id = ? AND status = 'available'", (lid,))
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(409, "Only unclaimed available listings can be cancelled")
        db.log_event(c, "cancelled", listing_id=lid, actor_id=user["id"])
        c.commit()
        return jsonify(id=lid, status="cancelled")

    # ---- admin & history -------------------------------------------------
    def admin_set(uid, column, event):
        user = current_user()
        if user["role"] != "admin":
            raise ApiError(403, "Admin only")
        c = conn()
        cur = c.execute(f"UPDATE users SET {column} = 1 WHERE id = ?", (uid,))  # column is a literal below
        if cur.rowcount != 1:
            c.rollback()
            raise ApiError(404, "User not found")
        db.log_event(c, event, actor_id=user["id"], detail=f"user {uid}")
        c.commit()
        return jsonify(user_json(c.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()))

    @app.post("/api/users/<int:uid>/approve")
    def approve_user(uid):
        return admin_set(uid, "approved", "user_approved")

    @app.post("/api/users/<int:uid>/block")
    def block_user(uid):
        return admin_set(uid, "blocked", "user_blocked")

    @app.get("/api/history")
    def history():
        user = current_user()
        c = conn()
        cols = "e.id, e.listing_id, e.actor_id, e.type, e.detail, e.created_at"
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

    return app


if __name__ == "__main__":
    create_app().run(debug=True)
