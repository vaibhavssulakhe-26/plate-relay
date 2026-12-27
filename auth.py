"""Authentication primitives for Plate Relay.

Design notes
------------
* Passwords are hashed with Werkzeug's default KDF (scrypt on current
  Werkzeug). Plaintext passwords are never stored or logged.
* Browser sessions are opaque random tokens. Only SHA-256 hashes of the
  tokens are stored in SQLite, so a database leak does not hand out live
  sessions. The cookie is HttpOnly; Secure/SameSite are set by the app.
* Sessions live server-side, which gives immediate revocation on logout,
  account blocking and password/identity changes.
* CSRF uses a per-session synchronizer token returned by /api/me and login.
* Login throttling uses the real wall clock (never the demo clock) and is
  keyed by both normalized email and client IP.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import time
from datetime import datetime, timedelta, timezone

from werkzeug.security import check_password_hash, generate_password_hash

SESSION_COOKIE_NAME = "platerelay_session"
SESSION_HOURS = int(os.environ.get("PLATERELAY_SESSION_HOURS", "168"))
MAX_LOGIN_FAILURES = int(os.environ.get("PLATERELAY_MAX_LOGIN_FAILURES", "5"))
LOGIN_LOCK_SECONDS = int(os.environ.get("PLATERELAY_LOGIN_LOCK_SECONDS", "900"))
LAST_SEEN_UPDATE_SECONDS = 300

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

# A real hash used for passwordless email lookups so timing does not reveal
# whether an account exists.
DUMMY_HASH = generate_password_hash("platerelay-dummy-password-never-used")


def utcnow():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(value):
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def new_token():
    return secrets.token_urlsafe(32)


def token_hash(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_password(password):
    return generate_password_hash(password)


def verify_password(password, stored):
    if not isinstance(password, str) or not isinstance(stored, str) or not stored:
        return False
    try:
        return check_password_hash(stored, password)
    except (ValueError, TypeError):
        return False


def constant_time_equals(left, right):
    return hmac.compare_digest(left or "", right or "")


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------

def create_session(conn, user_id, user_agent=None):
    """Create a new server-side session. Returns (raw_token, csrf_token)."""
    token = new_token()
    csrf = new_token()
    now = utcnow()
    expires = now + timedelta(hours=SESSION_HOURS)
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, last_seen_at,"
        " expires_at, user_agent) VALUES (?,?,?,?,?,?,?)",
        (token_hash(token), user_id, csrf, iso(now), iso(now), iso(expires),
         (user_agent or "")[:255]),
    )
    conn.commit()
    return token, csrf


def load_session(conn, token):
    """Return (joined_row, None) for a valid session, else (None, None).

    The joined row contains both session columns (csrf_token, expires_at) and
    user columns (id, name, email, role, approved, blocked, zone).
    """
    if not token:
        return None, None
    th = token_hash(token)
    row = conn.execute(
        "SELECT s.token_hash, s.csrf_token, s.created_at, s.last_seen_at, s.expires_at,"
        " s.user_agent, u.id, u.name, u.email, u.role, u.approved, u.blocked, u.zone"
        " FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
        (th,),
    ).fetchone()
    if row is None:
        return None, None
    now = utcnow()
    expires = parse_iso(row["expires_at"])
    if expires is None or expires <= now:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (th,))
        conn.commit()
        return None, None
    if row["blocked"]:
        # Revoke immediately when an account is blocked.
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (th,))
        conn.commit()
        return None, None
    last = parse_iso(row["last_seen_at"])
    if last is None or (now - last).total_seconds() > LAST_SEEN_UPDATE_SECONDS:
        conn.execute("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?",
                     (iso(now), th))
        conn.commit()
    return row, row


def delete_session(conn, token):
    if not token:
        return False
    cur = conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))
    conn.commit()
    return cur.rowcount == 1


def delete_user_sessions(conn, user_id):
    conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    conn.commit()


# ---------------------------------------------------------------------------
# Login throttling / lockout (real wall clock)
# ---------------------------------------------------------------------------

def locked_until(conn, key):
    row = conn.execute("SELECT locked_until FROM auth_throttles WHERE key = ?", (key,)).fetchone()
    if row is None:
        return 0.0
    return float(row["locked_until"] or 0)


def register_failure(conn, key):
    now = time.time()
    row = conn.execute("SELECT failures FROM auth_throttles WHERE key = ?", (key,)).fetchone()
    failures = int(row["failures"] or 0) + 1 if row is not None else 1
    locked = 0.0
    if failures >= MAX_LOGIN_FAILURES:
        locked = now + LOGIN_LOCK_SECONDS
        failures = 0
    conn.execute(
        "INSERT INTO auth_throttles (key, failures, locked_until, updated_at) VALUES (?,?,?,?)"
        " ON CONFLICT(key) DO UPDATE SET failures=excluded.failures,"
        " locked_until=excluded.locked_until, updated_at=excluded.updated_at",
        (key, failures, locked, iso(utcnow())),
    )
    conn.commit()
    return locked


def clear_throttle(conn, key):
    conn.execute("DELETE FROM auth_throttles WHERE key = ?", (key,))
    conn.commit()


def clear_throttles(conn, email, ip):
    clear_throttle(conn, f"login:email:{email}")
    clear_throttle(conn, f"login:ip:{ip}")


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def validate_registration(name, email, password, role):
    """Return (name, email, password, role, errors). Never mutates raw input."""
    errors = {}
    clean_name = name.strip() if isinstance(name, str) else ""
    if not clean_name:
        errors["name"] = "required non-empty string"
    elif len(clean_name) > 100:
        errors["name"] = "at most 100 characters"

    clean_email = email.strip().lower() if isinstance(email, str) else ""
    if not clean_email:
        errors["email"] = "required non-empty string"
    elif len(clean_email) > 254 or not EMAIL_RE.match(clean_email):
        errors["email"] = "valid email address required"

    if not isinstance(password, str):
        errors["password"] = "required string"
    else:
        if len(password) < 8:
            errors["password"] = "at least 8 characters"
        elif len(password) > 128:
            errors["password"] = "at most 128 characters"
        if password.strip() == "":
            errors["password"] = "must not be blank"

    if role not in ("canteen", "agency", "individual"):
        # Public registration must never be able to create an admin.
        errors["role"] = ("must be 'canteen' (donor organisation), 'agency' (receiver organisation) or "
                          "'individual' (admin accounts are provisioned separately)")

    return clean_name, clean_email, password, role, errors
