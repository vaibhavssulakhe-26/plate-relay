"""Missed-pickup & no-show detection and recovery helpers for PlateRelay."""
from datetime import timedelta

import clock
import db

# Minimum remaining window buffer before hard expiry (expires_at) required to relist.
MIN_RECOVERY_BUFFER_MINUTES = 15
MAX_RELIST_COUNT = 3


def compute_buffer_minutes(expires_at_iso, now_dt):
    """Return remaining whole minutes before hard expiry (clamped at 0)."""
    expires_dt = clock.parse_utc(expires_at_iso)
    if expires_dt is None:
        return 0
    seconds = (expires_dt - now_dt).total_seconds()
    return max(0, int(seconds // 60))


def classify_recovery_eligibility(listing, now_dt):
    """Determine remaining buffer and whether a missed batch can be relisted as OPEN."""
    expires_iso = listing["expires_at"] or listing["pickup_deadline"]
    expires_dt = clock.parse_utc(expires_iso)
    remaining_seconds = (expires_dt - now_dt).total_seconds() if expires_dt else 0
    remaining_minutes = max(0, int(remaining_seconds // 60))
    relist_count = int(listing["relist_count"] or 0)
    buffer_ok = remaining_seconds >= MIN_RECOVERY_BUFFER_MINUTES * 60
    count_ok = relist_count < MAX_RELIST_COUNT
    can_relist = buffer_ok and count_ok
    if not buffer_ok:
        block_reason = (
            f"Insufficient window buffer before hard expiry "
            f"({remaining_minutes}m left; minimum {MIN_RECOVERY_BUFFER_MINUTES}m required)"
        )
    elif not count_ok:
        block_reason = f"Maximum relist count ({MAX_RELIST_COUNT}) reached"
    else:
        block_reason = None
    return {
        "expires_at": expires_iso,
        "expires_dt": expires_dt,
        "remaining_buffer_minutes": remaining_minutes,
        "relist_count": relist_count,
        "can_relist": can_relist,
        "block_reason": block_reason,
        "recommended_action": "relist" if can_relist else "expire",
    }


def _recovery_row_json(row, now_dt):
    info = classify_recovery_eligibility(row, now_dt)
    return {
        "listing_id": row["id"],
        "food_name": row["food_name"],
        "quantity": row["quantity"],
        "category": row["category"],
        "diet": row["diet"],
        "location": row["location"],
        "canteen_id": row["canteen_id"],
        "canteen_name": row["canteen_name"],
        "status": row["status"],
        "recovery_status": row["recovery_status"],
        "relist_count": info["relist_count"],
        "last_recovery_reason": row["last_recovery_reason"],
        "pickup_start": row["pickup_start"] or row["created_at"],
        "pickup_deadline": row["pickup_deadline"],
        "expires_at": info["expires_at"],
        "remaining_buffer_minutes": info["remaining_buffer_minutes"],
        "can_relist": info["can_relist"],
        "block_reason": info["block_reason"],
        "recommended_action": info["recommended_action"],
        "is_sample": bool(row["is_sample"]),
        "missed_claim": {
            "claim_id": row["claim_id"],
            "agency_id": row["agency_id"],
            "agency_name": row["agency_name"],
            "reason": row["claim_reason"],
            "claimed_at": row["claimed_at"],
        },
    }


def list_recovery_cases(conn, user):
    """Return pending and resolved no-show recovery cases scoped to canteen or admin."""
    now_dt = clock.now(conn)
    clock_state = clock.get_state(conn)

    where = "WHERE cl.status = 'missed'"
    args = []
    if user["role"] == "canteen":
        where += " AND l.canteen_id = ?"
        args.append(user["id"])

    rows = conn.execute(
        "SELECT l.*, u.name AS canteen_name, "
        "cl.id AS claim_id, cl.agency_id, ag.name AS agency_name, "
        "cl.reason AS claim_reason, cl.created_at AS claimed_at "
        "FROM listings l "
        "JOIN users u ON u.id = l.canteen_id "
        "JOIN claims cl ON cl.id = ("
        "  SELECT c2.id FROM claims c2 WHERE c2.listing_id = l.id AND c2.status = 'missed' "
        "  ORDER BY c2.id DESC LIMIT 1"
        ") "
        "JOIN users ag ON ag.id = cl.agency_id "
        f"{where} "
        "ORDER BY (l.recovery_status = 'pending_recovery') DESC, l.id DESC",
        args,
    ).fetchall()

    pending = []
    resolved = []
    for r in rows:
        item = _recovery_row_json(r, now_dt)
        if r["status"] == "expired" and r["recovery_status"] in ("pending_recovery", None):
            pending.append(item)
        else:
            resolved.append(item)

    return {
        "current_time": clock_state["current_time"],
        "simulation_mode": clock_state["simulation_mode"],
        "min_buffer_minutes": MIN_RECOVERY_BUFFER_MINUTES,
        "max_relist_count": MAX_RELIST_COUNT,
        "pending": pending,
        "resolved": resolved,
    }


def recover_listing(conn, listing, user, *, action, reason=None, new_deadline_dt=None):
    """Execute one of two recovery paths on a missed-pickup listing: 'relist' or 'expire'."""
    if action not in ("relist", "expire"):
        raise ValueError("action must be 'relist' or 'expire'")

    if listing["status"] != "expired":
        raise RuntimeError(
            "Only expired missed-pickup batches can be recovered (current status: %s)"
            % listing["status"]
        )

    missed_claim = conn.execute(
        "SELECT cl.*, ag.name AS agency_name FROM claims cl "
        "JOIN users ag ON ag.id = cl.agency_id "
        "WHERE cl.listing_id = ? AND cl.status = 'missed' ORDER BY cl.id DESC LIMIT 1",
        (listing["id"],),
    ).fetchone()
    if missed_claim is None:
        raise RuntimeError("No missed pickup claim to recover on this listing")

    if listing["recovery_status"] == "expired_final" and action == "expire":
        raise RuntimeError("Batch is already marked expired after missed pickup")

    now_dt = clock.now(conn)
    now_iso = db.iso(now_dt)
    info = classify_recovery_eligibility(listing, now_dt)
    clean_reason = reason.strip() if isinstance(reason, str) and reason.strip() else None

    if action == "relist":
        if not info["can_relist"]:
            raise RuntimeError(info["block_reason"])
        expires_dt = info["expires_dt"]
        if new_deadline_dt is not None:
            target_deadline = new_deadline_dt.astimezone(now_dt.tzinfo)
            if target_deadline <= now_dt:
                raise ValueError("new_pickup_deadline must be in the future")
            if target_deadline > expires_dt:
                raise ValueError("new_pickup_deadline must not exceed hard expiry (%s)" % info["expires_at"])
            if (target_deadline - now_dt).total_seconds() < MIN_RECOVERY_BUFFER_MINUTES * 60:
                raise ValueError(
                    "new_pickup_deadline must leave at least %d minutes" % MIN_RECOVERY_BUFFER_MINUTES
                )
        else:
            # Default reopened pickup window to remaining window up to hard expiry.
            target_deadline = expires_dt

        new_relist_count = info["relist_count"] + 1
        effective_reason = clean_reason or (
            f"No-show recovery by {missed_claim['agency_name']}; reopened with "
            f"{info['remaining_buffer_minutes']}m remaining before hard expiry"
        )
        new_pickup_start = listing["pickup_start"] or listing["created_at"]
        if new_pickup_start > now_iso:
            new_pickup_start = now_iso

        cur = conn.execute(
            "UPDATE listings SET status = 'available', lock_version = lock_version + 1, "
            "pickup_deadline = ?, pickup_start = ?, "
            "relist_count = ?, recovery_status = 'relisted', last_recovery_reason = ? "
            "WHERE id = ? AND status = 'expired'",
            (
                db.iso(target_deadline),
                new_pickup_start,
                new_relist_count,
                effective_reason,
                listing["id"],
            ),
        )
        if cur.rowcount != 1:
            conn.rollback()
            raise RuntimeError("Listing state changed concurrently")

        db.log_event(
            conn,
            "relisted",
            listing_id=listing["id"],
            actor_id=user["id"],
            detail=f"relist #{new_relist_count}",
            created_at=now_dt,
            previous_status="EXPIRED",
            new_status="OPEN",
            actor_role=user["role"],
            actor_name=user["name"],
            reason=f"Relist #{new_relist_count}: {effective_reason}",
        )
        conn.commit()
        return {
            "id": listing["id"],
            "action": "relist",
            "status": "available",
            "audit_status": "OPEN",
            "relist_count": new_relist_count,
            "recovery_status": "relisted",
            "pickup_deadline": db.iso(target_deadline),
            "remaining_buffer_minutes": info["remaining_buffer_minutes"],
            "reason": effective_reason,
        }

    # action == "expire"
    effective_reason = clean_reason or (
        info["block_reason"] or "Marked expired after missed pickup without collection"
    )
    cur = conn.execute(
        "UPDATE listings SET status = 'expired', lock_version = lock_version + 1, "
        "recovery_status = 'expired_final', "
        "last_recovery_reason = ? WHERE id = ? AND status = 'expired'",
        (effective_reason, listing["id"]),
    )
    if cur.rowcount != 1:
        conn.rollback()
        raise RuntimeError("Listing state changed concurrently")

    db.log_event(
        conn,
        "recovery_expired",
        listing_id=listing["id"],
        actor_id=user["id"],
        detail="recovery_finalized_expired",
        created_at=now_dt,
        previous_status="EXPIRED",
        new_status="EXPIRED",
        actor_role=user["role"],
        actor_name=user["name"],
        reason=effective_reason,
    )
    conn.commit()
    return {
        "id": listing["id"],
        "action": "expire",
        "status": "expired",
        "audit_status": "EXPIRED",
        "relist_count": info["relist_count"],
        "recovery_status": "expired_final",
        "remaining_buffer_minutes": info["remaining_buffer_minutes"],
        "reason": effective_reason,
    }
