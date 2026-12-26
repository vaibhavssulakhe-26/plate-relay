"""Append-only audit trail with SHA-256 hash chaining and handover receipts."""
import hashlib
import json

import clock

NON_CERTIFICATION_RECEIPT_NOTICE = (
    "PlateRelay does not certify food safety. This handover receipt records transfer details and "
    "the donor's self-reported safety checklist confirmation only; it is not a food-safety "
    "certificate or regulatory inspection."
)

SAMPLE_DATA_NOTICE = "SYNTHETIC SAMPLE / MOCK DATA — generated for hackathon demonstration only."

STATUS_LABELS = {
    "available": "OPEN",
    "claimed": "CLAIMED",
    "collected": "PICKED_UP",
    "expired": "EXPIRED",
    "cancelled": "REMOVED",
}

DEFAULT_EVENT_META = {
    "listing_created": (None, "OPEN", "Surplus batch listed with safety checklist confirmed"),
    "claimed": ("OPEN", "CLAIMED", "Claimed by approved receiver agency"),
    "claim_conflict": ("CLAIMED", "CLAIMED", "Competing claim blocked by atomic lock"),
    "collected": ("CLAIMED", "PICKED_UP", "Handover confirmed using 4-digit code"),
    "missed": ("CLAIMED", "RELISTED", "Pickup missed"),
    "relisted": ("EXPIRED", "OPEN", "Batch relisted after missed pickup"),
    "recovery_expired": ("EXPIRED", "EXPIRED", "Batch marked expired after missed pickup"),
    "released": ("CLAIMED", "RELISTED", "Claim released by agency"),
    "cancelled": ("OPEN", "REMOVED", "Listing removed by donor canteen"),
    "flagged_unsafe": ("OPEN", "REMOVED", "Batch flagged as unsafe/spoiled and removed"),
    "listing_expired": ("OPEN", "EXPIRED", "Pickup deadline reached"),
    "user_approved": ("PENDING", "APPROVED", "User approved by admin"),
    "user_blocked": ("ACTIVE", "BLOCKED", "User blocked by admin"),
    "user_unblocked": ("BLOCKED", "ACTIVE", "User unblocked by admin"),
    "profile_submitted": ("PENDING", "PENDING", "Profile submitted for manual review"),
    "profile_verified": ("PENDING", "VERIFIED", "Profile verified by admin"),
    "profile_rejected": ("PENDING", "REJECTED", "Profile rejected by admin"),
}


def status_label(db_status):
    """Map an internal listing status string to its canonical audit label."""
    return STATUS_LABELS.get(db_status, db_status)


def _compute_entry_hash(
    *,
    seq,
    listing_id,
    actor_id,
    event_type,
    previous_status,
    new_status,
    actor_role,
    actor_name,
    reason,
    detail,
    created_at,
    prev_hash,
):
    payload = json.dumps(
        [
            seq,
            listing_id,
            actor_id,
            event_type,
            previous_status,
            new_status,
            actor_role,
            actor_name,
            reason,
            detail,
            created_at,
            prev_hash,
        ],
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _resolve_actor(conn, actor_id, actor_role, actor_name):
    if actor_id is not None and (actor_role is None or actor_name is None):
        row = conn.execute("SELECT name, role FROM users WHERE id = ?", (actor_id,)).fetchone()
        if row is not None:
            return actor_role or row["role"], actor_name or row["name"]
    return actor_role or "system", actor_name or "System"


def append_event(
    conn,
    event_type,
    *,
    listing_id=None,
    actor_id=None,
    detail=None,
    created_at=None,
    previous_status=None,
    new_status=None,
    actor_role=None,
    actor_name=None,
    reason=None,
):
    """Append an immutable event row with sequence number and SHA-256 chain hash."""
    default_prev, default_new, default_reason = DEFAULT_EVENT_META.get(
        event_type, (None, None, None)
    )
    prev_status = previous_status if previous_status is not None else default_prev
    curr_status = new_status if new_status is not None else default_new
    resolved_role, resolved_name = _resolve_actor(conn, actor_id, actor_role, actor_name)
    effective_reason = reason if reason is not None else (detail or default_reason)
    ts = clock.iso(created_at) if created_at is not None else clock.now_iso(conn)

    latest = conn.execute(
        "SELECT COALESCE(MAX(seq), MAX(id), 0) AS max_seq FROM events"
    ).fetchone()
    next_seq = (latest["max_seq"] or 0) + 1

    prev_row = conn.execute(
        "SELECT entry_hash FROM events ORDER BY id DESC LIMIT 1"
    ).fetchone()
    prev_hash = prev_row["entry_hash"] if (prev_row and prev_row["entry_hash"]) else "GENESIS"

    entry_hash = _compute_entry_hash(
        seq=next_seq,
        listing_id=listing_id,
        actor_id=actor_id,
        event_type=event_type,
        previous_status=prev_status,
        new_status=curr_status,
        actor_role=resolved_role,
        actor_name=resolved_name,
        reason=effective_reason,
        detail=detail,
        created_at=ts,
        prev_hash=prev_hash,
    )

    cur = conn.execute(
        "INSERT INTO events (listing_id, actor_id, type, detail, created_at, "
        "previous_status, new_status, actor_role, actor_name, reason, seq, prev_hash, entry_hash) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            listing_id,
            actor_id,
            event_type,
            detail,
            ts,
            prev_status,
            curr_status,
            resolved_role,
            resolved_name,
            effective_reason,
            next_seq,
            prev_hash,
            entry_hash,
        ),
    )
    return cur.lastrowid


def verify_integrity(conn):
    """Verify monotonic sequence and SHA-256 hash chain across audit events."""
    rows = conn.execute("SELECT * FROM events ORDER BY id ASC").fetchall()
    tampered = []
    chain_breaks = 0
    legacy_unhashed = 0
    hashed_events = 0
    prev_seq = 0
    expected_prev_hash = "GENESIS"
    sequence_monotonic = True

    for r in rows:
        if r["entry_hash"] is None:
            legacy_unhashed += 1
            if r["seq"] is not None:
                if r["seq"] <= prev_seq:
                    sequence_monotonic = False
                prev_seq = r["seq"]
            continue

        hashed_events += 1
        seq = r["seq"] if r["seq"] is not None else r["id"]
        if seq <= prev_seq:
            sequence_monotonic = False
        prev_seq = seq

        if r["prev_hash"] != expected_prev_hash:
            # First hashed row after legacy rows may also start from GENESIS.
            if not (hashed_events == 1 and r["prev_hash"] == "GENESIS"):
                chain_breaks += 1

        recomputed = _compute_entry_hash(
            seq=seq,
            listing_id=r["listing_id"],
            actor_id=r["actor_id"],
            event_type=r["type"],
            previous_status=r["previous_status"],
            new_status=r["new_status"],
            actor_role=r["actor_role"],
            actor_name=r["actor_name"],
            reason=r["reason"],
            detail=r["detail"],
            created_at=r["created_at"],
            prev_hash=r["prev_hash"],
        )
        if recomputed != r["entry_hash"]:
            tampered.append(r["id"])
        expected_prev_hash = r["entry_hash"]

    integrity_ok = sequence_monotonic and chain_breaks == 0 and len(tampered) == 0
    return {
        "append_only": True,
        "integrity_ok": integrity_ok,
        "total_events": len(rows),
        "hashed_events": hashed_events,
        "legacy_unhashed": legacy_unhashed,
        "sequence_monotonic": sequence_monotonic,
        "chain_breaks": chain_breaks,
        "tampered_event_ids": tampered,
    }


def _scope_where(user):
    if user["role"] == "admin":
        return "1=1", ()
    if user["role"] == "canteen":
        return (
            "(e.listing_id IN (SELECT id FROM listings WHERE canteen_id = ?) OR e.actor_id = ?)",
            (user["id"], user["id"]),
        )
    return (
        "(e.actor_id = ? OR (e.listing_id IN (SELECT listing_id FROM claims WHERE agency_id = ?) "
        "AND (u.role IS NULL OR u.role != 'agency')))",
        (user["id"], user["id"]),
    )


def serialize_event(r):
    """Serialize an audit log row into JSON-safe dict without leaking codes or registration data."""
    return {
        "id": r["id"],
        "seq": r["seq"] if r["seq"] is not None else r["id"],
        "listing_id": r["listing_id"],
        "food_name": r["food_name"] if "food_name" in r.keys() else None,
        "listing_status": r["listing_status"] if "listing_status" in r.keys() else None,
        "is_sample": bool(r["is_sample"]) if ("is_sample" in r.keys() and r["is_sample"] is not None) else False,
        "actor_id": r["actor_id"],
        "actor_role": r["actor_role"] or (r["joined_actor_role"] if "joined_actor_role" in r.keys() and r["joined_actor_role"] else "system"),
        "actor_name": r["actor_name"] or (r["joined_actor_name"] if "joined_actor_name" in r.keys() and r["joined_actor_name"] else "System"),
        "type": r["type"],
        "previous_status": r["previous_status"],
        "new_status": r["new_status"],
        "reason": r["reason"] if r["reason"] is not None else r["detail"],
        "detail": r["detail"],
        "created_at": r["created_at"],
        "prev_hash": r["prev_hash"],
        "entry_hash": r["entry_hash"],
    }


def query_audit_trail(conn, user, *, listing_id=None, event_type=None, new_status=None):
    """Return role-scoped audit events matching optional filters."""
    scope_sql, scope_args = _scope_where(user)
    clauses = [scope_sql]
    args = list(scope_args)
    if listing_id is not None:
        clauses.append("e.listing_id = ?")
        args.append(listing_id)
    if event_type:
        clauses.append("e.type = ?")
        args.append(event_type)
    if new_status:
        clauses.append("e.new_status = ?")
        args.append(new_status)

    where_sql = " AND ".join(clauses)
    rows = conn.execute(
        "SELECT e.*, u.role AS joined_actor_role, u.name AS joined_actor_name, "
        "l.food_name AS food_name, l.status AS listing_status, l.is_sample AS is_sample "
        "FROM events e "
        "LEFT JOIN users u ON u.id = e.actor_id "
        "LEFT JOIN listings l ON l.id = e.listing_id "
        f"WHERE {where_sql} "
        "ORDER BY e.id DESC",
        args,
    ).fetchall()

    events = [serialize_event(r) for r in rows]

    # Collect filter metadata from all events visible to this user.
    meta_rows = conn.execute(
        "SELECT DISTINCT e.type, e.new_status FROM events e "
        "LEFT JOIN users u ON u.id = e.actor_id "
        f"WHERE {scope_sql}",
        scope_args,
    ).fetchall()
    types = sorted({r["type"] for r in meta_rows if r["type"]})
    statuses = sorted({r["new_status"] for r in meta_rows if r["new_status"]})

    return {
        "events": events,
        "integrity": verify_integrity(conn),
        "available_types": types,
        "available_statuses": statuses,
    }


def build_receipt(conn, listing_id, user):
    """Build a structured handover receipt for a completed pickup (collected listing).

    Raises LookupError if missing, PermissionError if unauthorized, ValueError if not collected.
    """
    listing = conn.execute(
        "SELECT l.*, u.name AS canteen_name, u.role AS canteen_role, "
        "(SELECT p.status FROM profiles p WHERE p.user_id = l.canteen_id) AS donor_profile_status "
        "FROM listings l JOIN users u ON u.id = l.canteen_id WHERE l.id = ?",
        (listing_id,),
    ).fetchone()
    if listing is None:
        raise LookupError("Listing not found")

    claim = conn.execute(
        "SELECT cl.*, ag.name AS agency_name, ag.role AS agency_role, ag.approved AS agency_approved "
        "FROM claims cl JOIN users ag ON ag.id = cl.agency_id "
        "WHERE cl.listing_id = ? AND cl.status = 'collected' ORDER BY cl.id DESC LIMIT 1",
        (listing_id,),
    ).fetchone()

    if listing["status"] != "collected" or claim is None:
        raise ValueError("Handover receipt is only available for completed pickups")

    allowed = (
        user["role"] == "admin"
        or (user["role"] == "canteen" and listing["canteen_id"] == user["id"])
        or (user["role"] == "agency" and claim["agency_id"] == user["id"])
    )
    if not allowed:
        raise PermissionError("You do not have access to this handover receipt")

    collected_ev = conn.execute(
        "SELECT created_at FROM events WHERE listing_id = ? AND type = 'collected' "
        "ORDER BY id DESC LIMIT 1",
        (listing_id,),
    ).fetchone()
    collected_at = collected_ev["created_at"] if collected_ev else None

    trail_rows = conn.execute(
        "SELECT e.*, u.role AS joined_actor_role, u.name AS joined_actor_name, "
        "l.food_name AS food_name, l.status AS listing_status, l.is_sample AS is_sample "
        "FROM events e "
        "LEFT JOIN users u ON u.id = e.actor_id "
        "LEFT JOIN listings l ON l.id = e.listing_id "
        "WHERE e.listing_id = ? ORDER BY e.id ASC",
        (listing_id,),
    ).fetchall()

    is_sample = bool(listing["is_sample"])
    clock_state = clock.get_state(conn)

    return {
        "receipt_id": f"PR-RCPT-{listing['id']:05d}-{claim['id']:04d}",
        "is_sample": is_sample,
        "sample_notice": SAMPLE_DATA_NOTICE if is_sample else None,
        "non_certification_notice": NON_CERTIFICATION_RECEIPT_NOTICE,
        "generated_at": clock_state["current_time"],
        "simulation_mode": clock_state["simulation_mode"],
        "batch": {
            "listing_id": listing["id"],
            "food_name": listing["food_name"],
            "category": listing["category"],
            "diet": listing["diet"],
            "quantity": listing["quantity"],
            "allergens": json.loads(listing["allergens"]),
            "location": listing["location"],
            "prepared_at": listing["prepared_at"],
            "pickup_start": listing["pickup_start"] or listing["created_at"],
            "pickup_deadline": listing["pickup_deadline"],
            "expires_at": listing["expires_at"] or listing["pickup_deadline"],
            "created_at": listing["created_at"],
        },
        "donor": {
            "user_id": listing["canteen_id"],
            "label": listing["canteen_name"],
            "role": listing["canteen_role"],
            "details_reviewed": listing["donor_profile_status"] == "verified",
        },
        "receiver": {
            "user_id": claim["agency_id"],
            "label": claim["agency_name"],
            "role": claim["agency_role"],
            "approved": bool(claim["agency_approved"]),
        },
        "safety_checklist": {
            "checklist_accepted": bool(listing["checklist_accepted"]),
            "status_label": (
                "Donor self-checklist confirmed (not a food-safety inspection)"
                if listing["checklist_accepted"]
                else "Donor self-checklist NOT confirmed"
            ),
        },
        "handover": {
            "claim_id": claim["id"],
            "status": "PICKED_UP",
            "handover_code": claim["pickup_code"],
            "claimed_at": claim["created_at"],
            "collected_at": collected_at,
        },
        "audit_events": [serialize_event(r) for r in trail_rows],
    }


def list_receipts_for_user(conn, user):
    """List completed handover receipts accessible to the current user."""
    if user["role"] == "admin":
        where, args = "l.status = 'collected'", ()
    elif user["role"] == "canteen":
        where, args = "l.status = 'collected' AND l.canteen_id = ?", (user["id"],)
    else:
        where, args = (
            "l.status = 'collected' AND EXISTS ("
            "SELECT 1 FROM claims cl WHERE cl.listing_id = l.id "
            "AND cl.status = 'collected' AND cl.agency_id = ?)",
            (user["id"],),
        )
    rows = conn.execute(
        f"SELECT l.id FROM listings l WHERE {where} ORDER BY l.id DESC", args
    ).fetchall()
    receipts = []
    for r in rows:
        try:
            receipts.append(build_receipt(conn, r["id"], user))
        except (LookupError, PermissionError, ValueError):
            continue
    return receipts


def format_receipt_text(receipt):
    """Render a plain-text printable handover receipt."""
    b = receipt["batch"]
    d = receipt["donor"]
    r = receipt["receiver"]
    h = receipt["handover"]
    sc = receipt["safety_checklist"]
    allergens = ", ".join(b["allergens"]) if b["allergens"] else "None listed"
    lines = [
        "================================================================",
        "PLATERELAY — SURPLUS HANDOVER RECEIPT",
        f"Receipt ID       : {receipt['receipt_id']}",
        f"Generated At     : {receipt['generated_at']}"
        + (" [SIMULATED CLOCK]" if receipt["simulation_mode"] else ""),
    ]
    if receipt["is_sample"]:
        lines.append(f"Data Label       : {receipt['sample_notice']}")
    lines.extend(
        [
            "----------------------------------------------------------------",
            f"Batch ID         : #{b['listing_id']}",
            f"Food Item        : {b['food_name']} ({b['category']}, {b['diet']})",
            f"Quantity         : {b['quantity']}",
            f"Allergens        : {allergens}",
            f"Pickup Location  : {b['location']}",
            f"Prepared At      : {b['prepared_at']}",
            f"Pickup Window    : {b['pickup_start']} -> {b['pickup_deadline']}",
            f"Hard Expiry      : {b['expires_at']}",
            "----------------------------------------------------------------",
            f"Donor            : {d['label']} (User #{d['user_id']}, details reviewed: "
            f"{'Yes' if d['details_reviewed'] else 'No'})",
            f"Receiver         : {r['label']} (User #{r['user_id']}, approved: "
            f"{'Yes' if r['approved'] else 'No'})",
            f"Safety Checklist : {sc['status_label']}",
            "----------------------------------------------------------------",
            f"Handover Status  : {h['status']} (Claim #{h['claim_id']})",
            f"Handover Code    : {h['handover_code']}",
            f"Claimed At       : {h['claimed_at']}",
            f"Collected At     : {h['collected_at'] or 'Recorded in audit log'}",
            "----------------------------------------------------------------",
            "IMPORTANT NOTICE :",
            receipt["non_certification_notice"],
            "================================================================",
        ]
    )
    return "\n".join(lines) + "\n"
