import clock
import db

CLOSING_SOON_MINUTES = 30
CRITICAL_WINDOW_MINUTES = 15
COOKED_HOLDING_CAUTION_MINUTES = 240


def expire_listings(conn, now=None):
    """Expire available/claimed listings past pickup_deadline or expires_at; active claim becomes missed.

    Every UPDATE re-checks the old status so a concurrent change is never overwritten.
    """
    now_dt = now or db.utcnow(conn)
    now_iso = db.iso(now_dt)
    rows = conn.execute(
        "SELECT id, status, expires_at, pickup_deadline FROM listings "
        "WHERE status IN ('available','claimed') "
        "AND (pickup_deadline <= ? OR (expires_at IS NOT NULL AND expires_at <= ?))",
        (now_iso, now_iso),
    ).fetchall()
    n = 0
    for r in rows:
        if r["status"] == "claimed":
            expires_iso = r["expires_at"] or r["pickup_deadline"]
            next_rec_status = "pending_recovery" if expires_iso > now_iso else "expired_final"
            cur = conn.execute(
                "UPDATE listings SET status = 'expired', lock_version = lock_version + 1, "
                "recovery_status = ? WHERE id = ? AND status = ? "
                "AND (pickup_deadline <= ? OR (expires_at IS NOT NULL AND expires_at <= ?))",
                (next_rec_status, r["id"], r["status"], now_iso, now_iso),
            )
        else:
            cur = conn.execute(
                "UPDATE listings SET status = 'expired', lock_version = lock_version + 1 "
                "WHERE id = ? AND status = ? "
                "AND (pickup_deadline <= ? OR (expires_at IS NOT NULL AND expires_at <= ?))",
                (r["id"], r["status"], now_iso, now_iso),
            )
        if cur.rowcount != 1:
            continue
        n += 1
        hard_expired = bool(r["expires_at"] and r["expires_at"] <= now_iso)
        if r["status"] == "claimed":
            conn.execute(
                "UPDATE claims SET status = 'missed', "
                "reason = COALESCE(reason, 'No-show past pickup_window_end') "
                "WHERE listing_id = ? AND status = 'active'",
                (r["id"],),
            )
            reason = (
                "Active claim marked missed at hard expiry (expires_at)"
                if hard_expired
                else "Active claim marked missed at pickup deadline"
            )
            prev_status = "CLAIMED"
        else:
            reason = (
                "Hard expiry (expires_at) reached without collection"
                if hard_expired
                else "Pickup deadline reached without collection"
            )
            prev_status = "OPEN"
        db.log_event(
            conn,
            "listing_expired",
            listing_id=r["id"],
            detail="was " + r["status"],
            created_at=now_dt,
            previous_status=prev_status,
            new_status="EXPIRED",
            actor_role="system",
            actor_name="Expiry Engine",
            reason=reason,
        )
    # Only commit when something actually expired. This runs before every API
    # request, so an unconditional commit would turn a read path into a write
    # lock on a healthy database.
    if n:
        conn.commit()
    return n


def window_fields(row, now_dt=None):
    """Compute remaining window, urgency level, and lock status using the shared simulated clock."""
    now_dt = now_dt or clock.now()
    prepared_dt = clock.parse_utc(row["prepared_at"])
    start_dt = clock.parse_utc(row["pickup_start"] or row["created_at"])
    deadline_dt = clock.parse_utc(row["pickup_deadline"])
    expires_dt = clock.parse_utc(row["expires_at"] or row["pickup_deadline"])

    remaining_window_seconds = (
        max(0, int((deadline_dt - now_dt).total_seconds())) if deadline_dt else 0
    )
    remaining_expiry_seconds = (
        max(0, int((expires_dt - now_dt).total_seconds())) if expires_dt else 0
    )
    holding_age_minutes = (
        max(0, int((now_dt - prepared_dt).total_seconds() // 60)) if prepared_dt else 0
    )

    flagged = bool(row["flagged_unsafe"]) if "flagged_unsafe" in row.keys() else False
    status = row["status"]
    past_deadline = remaining_window_seconds <= 0 or remaining_expiry_seconds <= 0
    not_started = bool(start_dt and now_dt < start_dt)

    if flagged:
        window_phase = "removed_unsafe"
        urgency_level = "removed"
    elif status == "cancelled":
        window_phase = "cancelled"
        urgency_level = "removed"
    elif status == "collected":
        window_phase = "collected"
        urgency_level = "completed"
    elif status == "expired" or past_deadline:
        window_phase = "expired"
        urgency_level = "expired"
    elif not_started:
        window_phase = "upcoming"
        urgency_level = "upcoming"
    elif remaining_window_seconds <= CRITICAL_WINDOW_MINUTES * 60:
        window_phase = "closing_soon"
        urgency_level = "critical"
    elif remaining_window_seconds <= CLOSING_SOON_MINUTES * 60:
        window_phase = "closing_soon"
        urgency_level = "warning"
    else:
        window_phase = "active"
        urgency_level = "normal"

    claiming_locked = bool(status != "available" or flagged or past_deadline)
    window_caution = None
    if (
        row["category"] == "cooked"
        and holding_age_minutes >= COOKED_HOLDING_CAUTION_MINUTES
        and status in ("available", "claimed")
        and not flagged
    ):
        window_caution = (
            f"Cooked batch held {holding_age_minutes // 60}h+ since preparation — "
            "verify holding temperature and condition before handover (not a food-safety inspection)."
        )

    return {
        "remaining_window_seconds": remaining_window_seconds,
        "remaining_expiry_seconds": remaining_expiry_seconds,
        "holding_age_minutes": holding_age_minutes,
        "window_phase": window_phase,
        "urgency_level": urgency_level,
        "claiming_locked": claiming_locked,
        "window_caution": window_caution,
    }
