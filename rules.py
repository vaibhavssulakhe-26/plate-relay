import db


def expire_listings(conn, now=None):
    """Expire available/claimed listings past their deadline; their active claim becomes missed.

    Every UPDATE re-checks the old status so a concurrent change is never overwritten.
    """
    now_dt = now or db.utcnow(conn)
    now_iso = db.iso(now_dt)
    rows = conn.execute(
        "SELECT id, status FROM listings WHERE status IN ('available','claimed') AND pickup_deadline <= ?",
        (now_iso,),
    ).fetchall()
    n = 0
    for r in rows:
        cur = conn.execute(
            "UPDATE listings SET status = 'expired' WHERE id = ? AND status = ? AND pickup_deadline <= ?",
            (r["id"], r["status"], now_iso),
        )
        if cur.rowcount != 1:
            continue
        n += 1
        if r["status"] == "claimed":
            conn.execute(
                "UPDATE claims SET status = 'missed' WHERE listing_id = ? AND status = 'active'", (r["id"],)
            )
            reason = "Active claim marked missed at pickup deadline"
            prev_status = "CLAIMED"
        else:
            reason = "Pickup deadline reached without collection"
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
    conn.commit()
    return n
