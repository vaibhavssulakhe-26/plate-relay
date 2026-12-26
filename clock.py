"""Shared simulated clock for PlateRelay.

When simulation mode is disabled (default), ``now()`` returns real UTC wall-clock
time. When enabled, a single shared UTC timestamp stored in SQLite's ``sim_clock``
table is returned across all requests and modules so Features 2-9 can read
simulated time consistently via ``clock.now()`` or ``db.utcnow()``.
"""
from datetime import datetime, timedelta, timezone
import sqlite3

from flask import current_app, g, has_app_context


def real_utcnow():
    """Return current real wall-clock UTC datetime."""
    return datetime.now(timezone.utc)


def iso(dt):
    """Format an aware datetime as a UTC ISO 8601 string with Z suffix."""
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_utc(value):
    """Parse an ISO 8601 UTC string into an aware UTC datetime."""
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None or dt.utcoffset() is None:
        return None
    return dt.astimezone(timezone.utc)


def _read_sim_row(conn):
    try:
        return conn.execute("SELECT enabled, sim_time FROM sim_clock WHERE id = 1").fetchone()
    except sqlite3.OperationalError:
        return None


def _resolve_conn(conn=None):
    if conn is not None:
        return conn, False
    if has_app_context():
        if "conn" in g:
            return g.conn, False
        db_path = current_app.config.get("DB_PATH")
        if db_path:
            c = sqlite3.connect(db_path, timeout=10)
            c.row_factory = sqlite3.Row
            return c, True
    return None, False


def now(conn=None):
    """Return the active shared timestamp (simulated if enabled, else real UTC)."""
    target_conn, should_close = _resolve_conn(conn)
    if target_conn is None:
        return real_utcnow()
    try:
        row = _read_sim_row(target_conn)
        if row and row["enabled"] and row["sim_time"]:
            parsed = parse_utc(row["sim_time"])
            if parsed is not None:
                return parsed
        return real_utcnow()
    finally:
        if should_close:
            target_conn.close()


def now_iso(conn=None):
    """Return the active shared timestamp formatted as UTC ISO 8601."""
    return iso(now(conn))


def ensure_row(conn):
    """Ensure the singleton sim_clock row exists."""
    conn.execute(
        "INSERT OR IGNORE INTO sim_clock (id, enabled, sim_time, updated_at) VALUES (1, 0, NULL, NULL)"
    )


def get_state(conn):
    """Return serialized clock state for API responses and frontend sync."""
    real_dt = real_utcnow()
    row = _read_sim_row(conn)
    enabled = bool(row and row["enabled"] and row["sim_time"])
    sim_dt = parse_utc(row["sim_time"]) if enabled else None
    if sim_dt is None:
        enabled = False
    effective_dt = sim_dt if enabled else real_dt
    offset_seconds = round((effective_dt - real_dt).total_seconds()) if enabled else 0
    return {
        "simulation_mode": enabled,
        "current_time": iso(effective_dt),
        "real_time": iso(real_dt),
        "simulated_time": iso(sim_dt) if enabled else None,
        "offset_seconds": offset_seconds,
    }


def set_time(conn, target_dt):
    """Enable simulation mode at an explicit aware datetime."""
    ensure_row(conn)
    target_utc = target_dt.astimezone(timezone.utc)
    conn.execute(
        "UPDATE sim_clock SET enabled = 1, sim_time = ?, updated_at = ? WHERE id = 1",
        (iso(target_utc), iso(real_utcnow())),
    )
    conn.commit()
    return get_state(conn)


def advance(conn, *, hours=0, minutes=0, seconds=0):
    """Advance the shared clock by a positive duration, enabling simulation mode."""
    delta = timedelta(hours=hours, minutes=minutes, seconds=seconds)
    if delta.total_seconds() <= 0:
        raise ValueError("Advance duration must be greater than zero")
    base = now(conn).replace(microsecond=0)
    target = base + delta
    return set_time(conn, target)


def next_expiry_target(conn):
    """Return (listing_id, target_dt) just past the earliest active listing deadline or expires_at."""
    row = conn.execute(
        "SELECT id, food_name, pickup_deadline, expires_at, "
        "CASE WHEN expires_at IS NOT NULL AND expires_at < pickup_deadline "
        "THEN expires_at ELSE pickup_deadline END AS effective_expiry "
        "FROM listings "
        "WHERE status IN ('available', 'claimed') AND COALESCE(flagged_unsafe, 0) = 0 "
        "ORDER BY effective_expiry ASC, id ASC LIMIT 1"
    ).fetchone()
    if row is None:
        return None
    deadline = parse_utc(row["effective_expiry"])
    if deadline is None:
        return None
    return {
        "listing_id": row["id"],
        "food_name": row["food_name"],
        "deadline": row["effective_expiry"],
        "target_dt": deadline + timedelta(seconds=1),
    }


def reset(conn):
    """Disable simulation mode and return to live wall-clock time."""
    ensure_row(conn)
    conn.execute(
        "UPDATE sim_clock SET enabled = 0, sim_time = NULL, updated_at = ? WHERE id = 1",
        (iso(real_utcnow()),),
    )
    conn.commit()
    return get_state(conn)
