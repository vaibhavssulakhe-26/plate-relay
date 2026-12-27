CREATE TABLE IF NOT EXISTS users (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    -- canteen = donor organisation, agency = receiver organisation,
    -- individual = person who can request food and volunteer (cannot post or claim).
    role     TEXT NOT NULL CHECK (role IN ('canteen','agency','admin','individual')),
    approved INTEGER NOT NULL DEFAULT 0,
    blocked  INTEGER NOT NULL DEFAULT 0,
    zone     TEXT,                      -- mock locality id (zones.py)
    email    TEXT,                      -- unique, case-insensitive; NULL for legacy/demo users
    password_hash TEXT                  -- Werkzeug hash; never plaintext
);

CREATE TABLE IF NOT EXISTS listings (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    canteen_id      INTEGER NOT NULL REFERENCES users(id),
    food_name       TEXT NOT NULL,
    quantity        TEXT NOT NULL,
    diet            TEXT NOT NULL CHECK (diet IN ('veg','non-veg')),
    allergens       TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
    prepared_at     TEXT NOT NULL,                -- UTC ISO 8601
    pickup_deadline TEXT NOT NULL,                -- UTC ISO 8601
    location        TEXT NOT NULL,
    category        TEXT NOT NULL DEFAULT 'cooked' CHECK (category IN ('cooked','uncooked')),
    pickup_start    TEXT,                           -- UTC; start of the pickup window
    expires_at      TEXT,                           -- UTC hard expiry, >= pickup_deadline
    has_photo       INTEGER NOT NULL DEFAULT 0,
    is_sample       INTEGER NOT NULL DEFAULT 0,
    relist_count    INTEGER NOT NULL DEFAULT 0,
    recovery_status TEXT,
    last_recovery_reason TEXT,
    zone            TEXT,                           -- mock locality; defaults to the canteen's zone
    flagged_unsafe  INTEGER NOT NULL DEFAULT 0,
    unsafe_reason   TEXT,
    flagged_at      TEXT,
    flagged_by      INTEGER REFERENCES users(id),
    lock_version    INTEGER NOT NULL DEFAULT 1,
    -- In-app photo capture: device location at capture (rounded to ~110 m) and the server's own time.
    photo_source       TEXT,   -- 'in_app_camera' when a photo was sent with a capture location
    photo_lat          REAL,
    photo_lng          REAL,
    photo_accuracy_m   REAL,
    photo_captured_at  TEXT,   -- server clock when the photo was received, never the client's time
    allow_individual_claims INTEGER NOT NULL DEFAULT 0,  -- donor opt-in; individuals may claim <= 10 plates
    checklist_accepted INTEGER NOT NULL DEFAULT 0,  -- canteen confirmed safe storage + allergens listed
    status          TEXT NOT NULL DEFAULT 'available'
        CHECK (status IN ('available','claimed','collected','expired','cancelled')),
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_listings_status_deadline ON listings(status, pickup_deadline);

CREATE TABLE IF NOT EXISTS claims (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL REFERENCES listings(id),
    agency_id  INTEGER NOT NULL REFERENCES users(id),
    status     TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','collected','missed','cancelled')),
    pickup_code TEXT NOT NULL,
    checklist_accepted_at TEXT,          -- UTC; when the agency accepted the claim checklist
    reason     TEXT,
    created_at TEXT NOT NULL
);
-- At most one active claim per listing, enforced by the database.
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_claim ON claims(listing_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id      INTEGER,
    actor_id        INTEGER REFERENCES users(id),
    type            TEXT NOT NULL,
    detail          TEXT,
    created_at      TEXT NOT NULL,
    previous_status TEXT,
    new_status      TEXT,
    actor_role      TEXT,
    actor_name      TEXT,
    reason          TEXT,
    seq             INTEGER,
    prev_hash       TEXT,
    entry_hash      TEXT
);

-- Enforce append-only semantics on the audit log (sample-preset resets excluded).
CREATE TRIGGER IF NOT EXISTS trg_events_no_update
BEFORE UPDATE ON events
BEGIN
    SELECT RAISE(ABORT, 'Audit log is append-only: updates are prohibited');
END;

CREATE TRIGGER IF NOT EXISTS trg_events_no_delete
BEFORE DELETE ON events
WHEN COALESCE((SELECT is_sample FROM listings WHERE id = OLD.listing_id), 0) = 0
BEGIN
    SELECT RAISE(ABORT, 'Audit log is append-only: deletions are prohibited');
END;

-- One verification profile per canteen/agency. Verification is a manual admin review of typed details.
CREATE TABLE IF NOT EXISTS profiles (
    user_id             INTEGER PRIMARY KEY REFERENCES users(id),
    org_name            TEXT NOT NULL,
    registration_type   TEXT NOT NULL CHECK (registration_type IN ('FSSAI','NGO registration')),
    registration_number TEXT NOT NULL,
    contact_person      TEXT NOT NULL,
    address             TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
    rejection_reason    TEXT,
    updated_at          TEXT NOT NULL
);

-- Optional listing photo (JPEG/PNG, validated, max 200 KB) kept out of the listings row.
CREATE TABLE IF NOT EXISTS listing_photos (
    listing_id INTEGER PRIMARY KEY REFERENCES listings(id),
    mime       TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png')),
    data       BLOB NOT NULL
);

-- Single shared simulation clock state (disabled by default; row id = 1).
CREATE TABLE IF NOT EXISTS sim_clock (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    enabled    INTEGER NOT NULL DEFAULT 0,
    sim_time   TEXT,
    updated_at TEXT
);

-- Demand tags: an approved agency says what it needs. No auto-matching.
CREATE TABLE IF NOT EXISTS demand_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    agency_id  INTEGER NOT NULL REFERENCES users(id),
    quantity   INTEGER NOT NULL CHECK (quantity > 0),
    unit       TEXT NOT NULL,
    diet       TEXT NOT NULL CHECK (diet IN ('veg','non-veg','any')),
    zone       TEXT NOT NULL,
    needed_by  TEXT NOT NULL,          -- UTC ISO 8601
    status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    created_at TEXT NOT NULL,
    closed_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_demand_open ON demand_requests(status, needed_by);

-- Offers to help (pickup, sorting, delivery) from any approved account. This records
-- interest only: there is no automatic matching or dispatch.
CREATE TABLE IF NOT EXISTS volunteer_offers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id),
    listing_id  INTEGER REFERENCES listings(id),
    note        TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','withdrawn')),
    created_at  TEXT NOT NULL,
    withdrawn_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_volunteer_user ON volunteer_offers(user_id, status);
CREATE INDEX IF NOT EXISTS idx_volunteer_listing ON volunteer_offers(listing_id, status);
-- Server-side auth sessions. The cookie carries an opaque token; only its
-- SHA-256 hash is stored here, plus a per-session CSRF token.
CREATE TABLE IF NOT EXISTS sessions (
    token_hash   TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token   TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT,
    expires_at   TEXT NOT NULL,
    user_agent   TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- Login throttling / temporary lockout counters (real wall-clock epoch seconds).
CREATE TABLE IF NOT EXISTS auth_throttles (
    key           TEXT PRIMARY KEY,
    failures      INTEGER NOT NULL DEFAULT 0,
    locked_until  REAL NOT NULL DEFAULT 0,
    updated_at    TEXT
);

-- Supporting indexes for the hot paths: agency claim lookups, audit queries
-- by listing, and per-canteen listing lists.
CREATE INDEX IF NOT EXISTS idx_claims_agency_status ON claims(agency_id, status);
CREATE INDEX IF NOT EXISTS idx_events_listing ON events(listing_id, id);
CREATE INDEX IF NOT EXISTS idx_listings_canteen_status ON listings(canteen_id, status);
