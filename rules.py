import db


def expire_listings(conn, now=None):
    """Mark available listings past their pickup deadline as expired."""
    now = db.iso(now or db.utcnow())
    rows = conn.execute(
        "SELECT id FROM listings WHERE status = 'available' AND pickup_deadline <= ?", (now,)
    ).fetchall()
    for r in rows:
        conn.execute("UPDATE listings SET status = 'expired' WHERE id = ?", (r["id"],))
        db.log_event(conn, "listing_expired", listing_id=r["id"])
    conn.commit()
    return len(rows)
