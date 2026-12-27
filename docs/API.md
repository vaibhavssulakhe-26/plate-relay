# PlateRelay API

Base URL: `http://localhost:5000`. All `/api/*` responses are JSON.

**Real auth is the default.** Send the session cookie automatically; state-changing requests need `X-CSRF-Token` from `GET /api/me` or login. `POST /api/register`, `POST /api/login`, `POST /api/logout` and `GET /api/me` implement accounts. Demo mode (`PLATERELAY_DEMO_AUTH=1`) additionally accepts `X-User-Id: <id>` for legacy role switching; production ignores it. Get ids from `GET /api/users` (admin only in real mode).

Times: send ISO 8601 **with a UTC offset** (e.g. `2026-12-27T18:00:00+05:30`
or `...Z`). Responses always use UTC, e.g. `2026-12-27T12:30:00Z`.

Errors: `{"error": "message"}`, plus `"fields": {"field": "reason"}` for
validation (400). Codes: 400 invalid input, 401 missing/unknown user,
403 wrong role / unapproved / blocked / not owner, 404, 409 state conflict, 405.

## Authentication

- `POST /api/register` `{name,email,password,role: canteen|agency|individual}` → `201` pending admin approval; `admin` → `400`; duplicate email (case-insensitive) → `409`.
  - **Account types:** `canteen` = donor organisation (posts surplus), `agency` = receiver organisation
    (claims listings), `individual` = a person who can browse listings, post food requests and offer to volunteer.
    Individuals cannot post or claim listings (`403`). The Get Started page (`/get-started`) maps
    "Organization → Donor / Receiver" and "Individual" onto these roles.
- `POST /api/login` `{email,password}` → `200 {user, profile, csrf_token, demo_mode}` plus session cookie; `401` bad credentials, `403` blocked/unapproved-for-operation, `429` lockout.
- `POST /api/logout` → `200`, revokes the server-side session.
- `GET /api/me` → `{user, profile, csrf_token, demo_mode}` (`401` anonymous).
- `GET /api/auth/status` → `{demo_mode}`.
- `GET /api/users` → admin only in real mode (`403` for canteen/agency); in demo mode it is the legacy directory.
- Admin: `POST /api/users/<id>/approve|block|unblock`, `POST /api/admin/profiles/<id>/verify|reject`.
- All state-changing requests require `X-CSRF-Token` (from `GET /api/me` or login). Sessions are HttpOnly/Secure/SameSite=Lax cookies; tokens are stored hashed. Login is rate-limited per email/IP with temporary lockout.

## GET /api/health
`200 {"status": "ok"}`

## GET /api/stats
No header needed. Plain counts only (no weight or meal estimates). Every status is
always present, with `0` if none. Expiry runs first, so `expired` is current.
```json
{"listings": {"available": 3, "claimed": 1, "collected": 4, "expired": 2, "cancelled": 1},
 "missed_claims": 2}
```
`missed_claims` counts claims marked `missed` (canteen "missed" action or expiry while claimed).

## GET /api/users
No header needed.
```json
[
  {"id": 1, "name": "Admin", "role": "admin", "approved": true, "blocked": false, "zone": null, "region": null},
  {"id": 2, "name": "Central Canteen", "role": "canteen", "approved": true, "blocked": false,
   "zone": "market-road", "region": "central"},
  {"id": 5, "name": "Helping Hands NGO", "role": "agency", "approved": true, "blocked": false,
   "zone": "admin-block", "region": "central"}
]
```
Seeded demo ids: 1 admin, 2-3 approved canteens, 4 unapproved canteen, 5-6 agencies.
Seeded zones: Central Canteen `market-road`, North Hostel Canteen `hostel-block`,
Unapproved Canteen `south-gate`, Helping Hands NGO `admin-block`, City Food Bank `north-gate`.
Other canteens/agencies (including ones in an older database) get `main-campus`.

## GET /api/zones
No header needed. **Mock data**: made-up localities grouped into regions. No GPS or maps.
```json
{"mock_data": true,
 "notice": "Mock localities for demonstration only. Not real geography; no GPS or maps are used.",
 "regions": [
   {"id": "north", "name": "North (mock)", "zones": [{"id": "hostel-block", "name": "Hostel Block"},
     {"id": "north-gate", "name": "North Gate"}, {"id": "library-square", "name": "Library Square"}]},
   {"id": "central", "name": "Central (mock)", "zones": [{"id": "market-road", "name": "Market Road"},
     {"id": "admin-block", "name": "Admin Block"}, {"id": "main-campus", "name": "Main Campus"}]},
   {"id": "south", "name": "South (mock)", "zones": [{"id": "south-gate", "name": "South Gate"},
     {"id": "sports-complex", "name": "Sports Complex"}, {"id": "staff-quarters", "name": "Staff Quarters"}]}
 ]}
```
Use the zone `id` values in `zone` fields and filters.

## GET /api/notice
No header needed. Show this on every screen.
```json
{"notice": "PlateRelay does not certify food safety. Reviewing donor details is a manual check of typed registration details, not a food inspection. Canteens are responsible for safe storage and accurate allergen information; agencies should check food before distributing it."}
```

## Safety badge (on every listing)
Every listing object in every response (`GET /api/listings`, `POST /api/listings`,
`GET /api/my/listings`, and `listing` inside the claim response) includes:
```json
{"safety_badge": "not_verified", "safety_reasons": ["donor_profile_pending"], "donor_details_reviewed": false}
```
- `safety_badge` is `"not_verified"` when there is at least one reason, otherwise `null`.
  `null` means only "no caution reasons", **never** that the food is safe. The API never
  returns a "safe" or "safety verified" status.
- `safety_reasons` (computed at read time, in this order):
  `donor_profile_missing` (canteen has no profile), `donor_profile_pending` or
  `donor_profile_rejected` (profile not verified), `checklist_not_accepted`
  (listing has no accepted checklist, e.g. rows created before the checklist existed).
- `donor_details_reviewed` is `true` only when an admin has verified the canteen's typed
  profile details. That is not a food inspection.
Because it is computed per request, editing or re-verifying a profile changes the badge
on that canteen's existing listings immediately.

## GET /api/safety-checklist
No header needed. Returns the checklist a canteen must confirm before posting, plus the
same notice. The form requires every item; `POST /api/listings` still requires
`checklist_accepted: true`, and every listing returns that boolean.
```json
{
  "required": true,
  "items": [
    {"id": "temperature", "label": "Safe storage temperature", "detail": "Held at or below 4 °C in a fridge, or at or above 63 °C while hot holding, until pickup."},
    {"id": "handling", "label": "Clean handling and packaging", "detail": "Packed in clean, covered containers with clean hands or gloves; no cross-contamination."},
    {"id": "allergens", "label": "Allergens listed", "detail": "All allergens are listed (or confirmed none), including cross-contact risks."},
    {"id": "times", "label": "Accurate prepared and pickup times", "detail": "prepared_at and pickup_deadline reflect reality and leave enough time to transport the food."},
    {"id": "transport", "label": "Safe transport plan", "detail": "A pickup plan keeps the food at a safe temperature before the deadline."}
  ],
  "notice": "PlateRelay does not certify food safety. ..."
}
```
See [docs/SAFETY_CHECKLIST.md](docs/SAFETY_CHECKLIST.md) for the full checklist and
what each item means.

## POST /api/listings
Canteen only (approved, not blocked). Header `X-User-Id: 2`.

Request:
```json
{
  "food_name": "Vegetable biryani",
  "quantity": "20 plates",
  "diet": "veg",
  "allergens": ["nuts", "dairy"],
  "prepared_at": "2026-12-27T12:00:00+05:30",
  "pickup_deadline": "2026-12-27T15:00:00+05:30",
  "location": "Central Canteen, Gate 2",
  "checklist_accepted": true
}
```
- `diet`: `"veg"` or `"non-veg"`. `allergens`: list of strings (optional, default `[]`).
- `checklist_accepted` must be exactly `true`: the canteen confirms the food was stored safely and allergens are listed. It is stored and returned on every listing.
- Optional `zone`: a zone id from `GET /api/zones`; defaults to the canteen's zone (`400` if unknown).
  Every listing in responses carries `zone` and `region`.
- `pickup_deadline` is the **end of the pickup window**. It must be in the future and after `prepared_at`.
- Optional time-window fields (all ISO 8601 with offset, returned in UTC):
  - `category`: `"cooked"` (default) or `"uncooked"`.
  - `pickup_start`: when pickup opens; default now. Must be before `pickup_deadline`.
  - `expires_at`: hard expiry; default `pickup_deadline`. Must not be before `pickup_deadline`.
  Listings still expire at `pickup_deadline` (which is never after `expires_at`), so nothing is offered after the window or the hard expiry. Requests without these fields work as before.
- Optional `photo`: a base64 data URL, `data:image/jpeg;base64,...` or `data:image/png;base64,...`.
  JPEG/PNG only; the file's signature must match the type; at most 200 KB decoded.
  The whole request body is capped at 300 KB (`413 {"error": ...}` above that).
  Bad photos give `400` with `fields.photo`.
- `photo_location` (**required whenever `photo` is sent**): the device location at the moment the
  photo was taken in the app, `{"lat": 12.9716, "lng": 77.5946, "accuracy_m": 25}` (`accuracy_m`
  optional, positive metres). Missing or invalid → `400` with `fields.photo_location`; sending it
  without a photo is also `400`. The server rounds it to 3 decimals (~110 m) before storing and
  ignores any time the client sends: it records its own clock time as `photo_captured_at`.
  The web app only offers in-app camera capture (no gallery upload) and asks for location
  permission at capture; if either is refused, the listing is posted without a photo.
  The location is reported by the browser and **is not verified** by PlateRelay.

`201`:
```json
{
  "id": 1, "canteen_id": 2, "canteen_name": "Central Canteen",
  "food_name": "Vegetable biryani", "quantity": "20 plates", "diet": "veg",
  "allergens": ["nuts", "dairy"],
  "prepared_at": "2026-12-27T06:30:00Z", "pickup_deadline": "2026-12-27T09:30:00Z",
  "location": "Central Canteen, Gate 2", "status": "available",
  "created_at": "2026-12-27T05:00:00Z", "checklist_accepted": true,
  "category": "cooked", "pickup_start": "2026-12-27T05:00:00Z",
  "expires_at": "2026-12-27T09:30:00Z", "photo_url": "/api/listings/1/photo",
  "photo_capture": {
    "source": "in_app_camera", "label": "Captured in app",
    "captured_at": "2026-12-27T05:00:00Z", "approx_lat": 12.97, "approx_lng": 77.59,
    "accuracy_m": 25.0,
    "note": "Location is reported by the device's browser; PlateRelay does not verify it."
  },
  "is_sample": false
}
```
`photo_capture` is `null` when there is no photo. Listing reads expose only an approximate
location (2 decimals, about 1 km).
`400`:
```json
{"error": "Validation failed", "fields": {"diet": "must be 'veg' or 'non-veg'"}}
```
`403`: `{"error": "Only canteens can create listings"}` · `401`: `{"error": "Missing X-User-Id header"}`

## GET /api/listings/{id}/photo
Public (no header, so it works in an `<img src>`). Returns the stored image bytes with
`Content-Type: image/jpeg` or `image/png`; `404` if the listing has no photo.
Listing JSON only ever carries `photo_url` (this path, or `null`), never the image data.

## GET /api/listings
No header needed. Returns only `available` listings from canteens that are not
blocked, earliest `pickup_deadline` first.

Optional zone filter: `?zone=<zone id>&scope=local|region`.
- No params: all zones (unchanged behaviour).
- `scope=local` (the default when only `zone` is given): listings in that zone only.
- `scope=region`: every zone in that zone's region, **same zone first**, then earliest deadline.
- `400` for an unknown zone, an unknown scope, or `scope` without `zone`. Listings past their deadline are marked `expired` first and so are not
returned. Each item has the same shape as the POST response.
```json
[ { "id": 1, "food_name": "Vegetable biryani", "status": "available", "...": "..." } ]
```

## Listing lifecycle
`available -> claimed -> collected`. A claimed listing returns to `available`
on missed pickup or release (or goes to `expired` if the deadline has passed).
Past-deadline `available` or `claimed` listings become `expired` (an active claim
becomes `missed`) before every `/api/*` request. `cancelled` is reachable only
from `available`. All actions below return `409` if the listing is in the wrong
state, `404` if it does not exist.

## Who can claim (server-enforced)
- **Receiver organisations** (`agency`, approved, profile verified): any quantity.
- **Individuals** (`individual`): only when (1) their account is approved, (2) the donor set
  `allow_individual_claims: true` on the listing (default `false`), and (3) the listing's quantity
  states **10 plates or fewer** (e.g. `"8 plates"`, `"10 meals"`; anything not stated in plates is
  refused). They use the same acceptance checklist, single-claim lock and 4-digit pickup code, can
  release their own claim, and see their claims in `GET /api/my/listings`. Otherwise `403`.
- `POST /api/listings` accepts optional boolean `allow_individual_claims`; listing JSON includes
  `allow_individual_claims` and `individual_claim_eligible`.
- Donors (`canteen`) post and manage only their own listings; individuals never post (`403`).

## POST /api/listings/{id}/claim
**Verified, unblocked agency only**: role `agency`, `approved`, not blocked, and its profile
`status` is `verified`. Otherwise `403`.

Body: `{"checklist_accepted": true, "expected_version": 1}`.
- `checklist_accepted` is **required** and must be JSON `true`. The agency confirms it will check
  the food and keep it safe in transport. Anything else (missing, `false`, `"true"`, `1`) gives `400`
  with `fields.checklist_accepted`, and nothing is claimed.
- `expected_version` is optional (optimistic lock check against `listing.lock_version`).

`201`:
```json
{"claim_id": 7, "pickup_code": "4821", "checklist_accepted_at": "2026-12-27T05:10:00Z",
 "lock_version": 2, "listing": {"id": 1, "status": "claimed", "lock_version": 2, "...": "..."}}
```
`checklist_accepted_at` (UTC, shared clock) is written on the claim row **in the same transaction
as the claim**. It equals the claim's `created_at`, and no claim can be created without it.
The `pickup_code` is returned only here and in the claiming agency's own
`/api/history` `claims` (and completed handover receipts). Every state change increments
`lock_version`. On `409` conflict (already claimed, stale `expected_version`, expired,
flagged unsafe, or previously missed), the response includes structured `"conflict"` state
(without `pickup_code`) and `"alternatives"` (available claimable batches ranked by
same zone -> same region -> earliest deadline), and logs `"claim_conflict"` to Feature 9's
audit trail.

## POST /api/listings/{id}/simulate-race
Authenticated demo users, no body needed. Fires two concurrent agency claim attempts against an
`available` listing, synchronized with a thread barrier, to show atomic lock enforcement. Returns
`200` with `winner`, `loser` (`409` + `conflict` + `alternatives`) and `audit_logged: true`
(never exposes `pickup_code`).

It follows the **same rules as a real claim**. Only verified, unblocked agencies (approved, not
blocked, profile `verified`) that have not missed this listing are picked. Each simulated claim
goes through the same checklist gate with the checklist accepted, so the winning claim stores
`checklist_accepted_at` like a real one. `409` if fewer than two such agencies exist.

## POST /api/listings/{id}/pickup
Owning canteen only. Body: `{"code": "4821"}`. The canteen enters the claiming agency's code.
`200 {"id": 1, "status": "collected"}`.
`400` if code is not 4 digits, `403` if wrong code or not the owner. `409` if the listing is not
claimed, the pickup window has not opened (`now < pickup_start`), or **the claiming agency is no
longer verified or is blocked** (the listing stays `claimed`).

## POST /api/listings/{id}/missed
Owning canteen only, listing must be `claimed`. Body: none. `409` before
`pickup_start` (the window has not opened, so it cannot have been missed).
`200 {"id": 1, "status": "available"}` if before the deadline, else `"expired"`.
The claim is marked `missed` and that agency cannot reclaim this listing.

## POST /api/listings/{id}/release
The claiming agency only. Body: `{"reason": "Vehicle broke down"}` (required).
`200 {"id": 1, "status": "available"}` (or `"expired"` if past the deadline).
Releasing does not bar the agency from claiming again.

## POST /api/listings/{id}/cancel
Owning canteen only, listing must be `available` (`409` if claimed).
`200 {"id": 1, "status": "cancelled"}`.

## POST /api/users/{id}/approve  ·  /block  ·  /unblock
Admin only, no body. `200` returns the updated user. `404` for an unknown id.
Blocked users get `403` on every call that sends their `X-User-Id`.
An admin cannot block themselves (`403`). `unblock` reverses `block`.

## GET /api/my/listings
Requires `X-User-Id`. Never includes another user's pickup code.
- **Canteen:** all its own listings, any status, newest first, each with `claimed_by_name`
  (the agency holding or that collected it, else `null`). No pickup code.
- **Agency:** one entry per claim it made, with full listing details plus
  `claim_id`, `claim_status` (`active`, `collected`, `missed`, `cancelled`) and its own `pickup_code`.
- **Admin:** all listings with `claimed_by_name`; no codes.
- **Individual:** always `[]` (individuals neither post nor claim).
```json
[
  {"id": 1, "food_name": "Vegetable biryani", "status": "claimed",
   "claimed_by_name": "Helping Hands NGO", "...": "..."}
]
```
Agency item: `{"id": 1, "...": "...", "claim_id": 7, "claim_status": "active", "pickup_code": "4821"}`

## GET /api/history
Requires `X-User-Id`. Canteen: events for its own listings. Agency: its own
actions plus canteen/system events on listings it claimed. Admin: everything.
```json
{
  "events": [
    {"id": 5, "listing_id": 1, "actor_id": 5, "type": "claimed", "detail": null,
     "created_at": "2026-12-27T05:10:00Z"}
  ],
  "claims": [
    {"id": 7, "listing_id": 1, "agency_id": 5, "status": "active", "reason": null,
     "created_at": "2026-12-27T05:10:00Z", "pickup_code": "4821"}
  ]
}
```
Event types: `listing_created`, `claimed`, `collected`, `missed`, `released`,
`cancelled`, `listing_expired`, `user_approved`, `user_blocked`.
`pickup_code` appears in `claims` only for the claiming agency.

## Demand tags (food requests)
Receivers post what they need: approved agencies **and approved individuals**. **No auto-matching**:
canteens read them and decide. Canteens cannot post requests.

### POST /api/demand
Approved, unblocked agency or individual only (`403` otherwise). `agency_id` holds the
requester's user id for both, and responses include `requester_role` (`agency` or `individual`).
```json
{"quantity": 40, "unit": "plates", "diet": "veg", "zone": "admin-block",
 "needed_by": "2026-12-27T19:00:00+05:30"}
```
- `quantity`: positive integer (a string or decimal is rejected). `unit`: non-empty, max 40 chars.
- `diet`: `veg`, `non-veg` or `any`. `zone`: optional, defaults to the agency's zone.
- `needed_by`: ISO 8601 with offset, in the future.

`201`:
```json
{"id": 3, "agency_id": 5, "agency_name": "Helping Hands NGO", "quantity": 40, "unit": "plates",
 "diet": "veg", "zone": "admin-block", "region": "central", "needed_by": "2026-12-27T13:30:00Z",
 "status": "open", "created_at": "2026-12-27T05:00:00Z", "closed_at": null}
```

### POST /api/demand/{id}/close
The approved agency or individual that created it. `200` returns it with `status: "closed"`.
`403` not yours, `404` unknown, `409` already closed.

### GET /api/demand
Canteens, agencies, individuals and admins (signed in). Returns **open** requests whose
`needed_by` is still in the future (expired ones are hidden), earliest `needed_by` first.
Accepts the same `?zone=&scope=local|region` filter as `GET /api/listings`.

## Volunteer offers
Any approved canteen, agency or individual can offer to help (pickup, sorting, delivery).
This **records interest only**: there is no automatic matching, dispatch or notification yet.
Monetary donations are **not supported** by PlateRelay.

### POST /api/volunteer
`{"note": "Can help carry trays at 7 pm", "listing_id": 12}` (`listing_id` optional; the listing must be
`available` or `claimed`). `201` returns the offer. `400` bad note (1-280 chars) or listing,
`403` not approved, `409` an open offer for that listing already exists. Logged as `volunteer_offered`.

### GET /api/volunteer
Admin: all offers. Canteen: its own offers plus open offers on its listings. Others: their own offers.
Each offer: `{id, user_id, user_name, user_role, listing_id, note, status: open|withdrawn, created_at, withdrawn_at}`.

### POST /api/volunteer/{id}/withdraw
Owner only (`403` otherwise); `409` if already withdrawn.

## Verification profiles
Canteens (donors) and agencies (receivers) each have one profile. Verification
is a **manual admin review of typed details, not a government check**. No file
uploads and no phone numbers. Registration details are never returned by any
listing, history, user or stats endpoint, only by the endpoints below.
Posting and claiming stay gated on `approved`, so details are never resent.

### GET /api/profile
Own profile (canteen or agency; admin gets `403`). `404` if none yet.
```json
{"user_id": 4, "org_name": "Unapproved Canteen", "registration_type": "FSSAI",
 "registration_number": "FSSAI-123", "contact_person": "A. Person",
 "address": "12 Lane, Town", "status": "pending", "rejection_reason": null,
 "updated_at": "2026-12-27T05:00:00Z", "approved": false}
```
`registration_type` is set by role (`FSSAI` for canteens, `NGO registration` for agencies).
`status` is `pending`, `verified` or `rejected`.

### PUT /api/profile
Body: `org_name`, `registration_number`, `contact_person`, `address` (non-empty
strings, max 200 chars each). Creates or updates the caller's own profile.
If anything changed (or it is new) the profile becomes `pending`, the reason is
cleared and **`approved` is set to 0**, so posting/claiming is blocked until an admin
verifies it. Re-saving identical details changes nothing. `400` with `fields` on bad input.

### GET /api/admin/profiles
Admin only. Optional `?status=pending|verified|rejected`. Pending first. Each item is
a profile plus `user_name`, `role`, `blocked`.

### POST /api/admin/profiles/{user_id}/verify
Admin only. Sets status `verified` and `approved = 1`. Returns the profile. `404` if none.

### POST /api/admin/profiles/{user_id}/reject
Admin only. Body: `{"reason": "Number unreadable"}` (required, else `400`). Sets
status `rejected`, stores the reason (shown to the user in `GET /api/profile`) and `approved = 0`.

Demo data: approved demo users get fake verified profiles with `DEMO-` registration
numbers (added on startup, also to an existing database). The unapproved demo
canteen (id 4) has none, so you can show the submit-then-verify flow.

## Judge Clock Simulator & Synthetic Demo Scenarios

When Simulation Mode is off (default), all modules read real UTC wall-clock time via
`clock.now()` / `db.utcnow()`. When enabled, a single shared simulated UTC timestamp
stored in SQLite (`sim_clock`) is used across all requests and modules.

### GET /api/clock
Returns the shared clock state:
```json
{
  "simulation_mode": false,
  "current_time": "2026-12-26T20:30:00Z",
  "real_time": "2026-12-26T20:30:00Z",
  "simulated_time": null,
  "offset_seconds": 0
}
```

### POST /api/clock/advance
Body: `{"minutes": 15}` or `{"hours": 1}` (positive finite numbers). Enables simulation
mode if off, advances the shared clock, runs expiry, and returns the updated clock state
plus `expired_count`. `400` on invalid or non-positive durations.

### POST /api/clock/set
Body: `{"time": "2026-12-27T12:00:00+05:30"}` (ISO 8601 with UTC offset). Sets the
shared simulated clock explicitly, runs expiry, and returns the updated clock state plus
`expired_count`.

### POST /api/clock/jump-to-expiry
Advances the simulated clock to 1 second past the earliest `available` or `claimed`
listing's `pickup_deadline`, runs expiry, and returns the updated clock state plus
`expired_count`, `jumped_to_listing_id`, and `jumped_to_food_name`. Returns `409` if
there are no active listings.

### POST /api/clock/reset
Disables simulation mode and returns to live wall-clock time.

### GET /api/demo/scenarios
Lists available synthetic demo preset IDs (`all`, `active_surplus`, `competing_claims`,
`missed_pickup`, `expired_batch`) and `mock_data_notice`.

### POST /api/demo/scenarios
Optional body: `{"preset": "all", "reset_clock": true, "clear_all": false}`.
`clear_all: true` deletes **all** listings, claims, events, photos and demand requests and
**requires an admin** `X-User-Id` (`401` without a user, `403` for non-admins). Loading
presets without `clear_all` needs no header, as before.
Replaces previously tagged sample listings (`is_sample = 1`) while preserving custom
user-created listings (unless `clear_all: true`), and seeds clearly labeled `[SAMPLE]`
synthetic presets relative to the clock without exposing pickup codes or making food-safety
certification claims.

## Append-only Audit Trail & Handover Receipts

Every listing, claim, and profile transition appends an immutable row to `events` with
`seq`, `listing_id`, `previous_status`, `new_status` (`OPEN`, `CLAIMED`, `PICKED_UP`,
`RELISTED`, `EXPIRED`, `REMOVED`), `actor_role`, `actor_name`, `reason`, simulated/effective
`created_at`, and a SHA-256 chain hash (`prev_hash` -> `entry_hash`). SQLite triggers
prohibit `UPDATE` and `DELETE` on `events` (except resetting `is_sample = 1` presets), and
there are no edit/delete endpoints.

### GET /api/audit
Requires `X-User-Id` (same role scoping as `/api/history`). Optional filters:
`?listing_id=<int>&type=<event_type>&status=<new_status>`. Returns `events`, `integrity`,
`available_types`, and `available_statuses`.

### GET /api/audit/integrity
Requires `X-User-Id`. Returns `{ "append_only": true, "integrity_ok": true, "total_events": ..., "hashed_events": ..., "legacy_unhashed": ..., "sequence_monotonic": true, "chain_breaks": 0, "tampered_event_ids": [] }`.

### GET /api/audit/export
Requires `X-User-Id`. Accepts the same optional filters as `/api/audit` plus `?download=1`.
Returns an evidence bundle containing `integrity`, filtered `events`, accessible
`handover_receipts`, `simulation_mode`, and the non-certification notice.

### GET /api/receipts
Requires `X-User-Id`. Lists completed handover receipts (`collected` pickups) visible to
the caller's role (owning canteen, collecting agency, or admin).

### GET /api/listings/{id}/receipt
Requires `X-User-Id`. Accessible only to the owning canteen, collecting agency, or admin
(`403` otherwise; `409` if the pickup is not completed). Optional `?format=text` returns a
printable plain-text receipt; `?download=1` adds `Content-Disposition: attachment`.
Receipts always include `non_certification_notice` ("not a food-safety certificate") and
label synthetic sample records (`is_sample`, `sample_notice`).

## Missed-Pickup & No-Show Recovery

Claims past `pickup_deadline` (`pickup_window_end`) without collection are detected
automatically against the active clock (`db.utcnow()` / simulated clock), marked
`missed`, and staged for recovery (`recovery_status = "pending_recovery"` when time
remains before `expires_at`, else `"expired_final"`).

### GET /api/recovery
Canteen (own listings) or admin (all listings); agencies get `403`. Runs overdue claim
detection first and returns `pending` and `resolved` missed-pickup cases with
`remaining_buffer_minutes`, `min_buffer_minutes` (`15`), `relist_count`, `max_relist_count`
(`3`), `can_relist`, and `recommended_action` (`"relist"` or `"expire"`).

### POST /api/listings/{id}/recover
Owning canteen or admin (`403` otherwise; `409` if not an expired missed-pickup batch).
Body: `{"action": "relist" | "expire", "reason": "...", "new_pickup_deadline": "..."}`.
- `action: "relist"`: Reopens the listing as `available` (`OPEN` in the audit log) if at
  least `15` minutes remain before `expires_at` and `relist_count < 3`, incrementing
  `relist_count` and storing `last_recovery_reason` while keeping the no-show agency blocked.
- `action: "expire"`: Finalizes the batch as `expired` (`EXPIRED` in the audit log) with
  `recovery_status: "expired_final"`.
Both paths append immutable transitions to Feature 9's audit log.

## Expiry & Safe-Window Enforcement

Every listing response computes time-window metrics against the active clock (`db.utcnow()`):
`remaining_window_seconds`, `remaining_expiry_seconds`, `holding_age_minutes`,
`window_phase` (`upcoming`, `active`, `closing_soon`, `expired`, `removed_unsafe`,
`collected`, `cancelled`), `urgency_level` (`normal`, `warning` <=30m, `critical` <=15m,
`upcoming`, `expired`, `removed`, `completed`), `claiming_locked`, and `window_caution`
(when a cooked batch has been held >= 4h since `prepared_at`, advisory only).
Claims are locked and batches are auto-expired as soon as `now >= pickup_deadline` or
`now >= expires_at`.

### POST /api/listings/{id}/flag-unsafe
Owning canteen or admin (`403` otherwise; `409` if already collected, cancelled, or flagged).
Body: `{"reason": "Temperature holding breached"}` (required non-empty string). Marks
`flagged_unsafe = true`, removes the batch (`status = "cancelled"`), cancels any active claim,
adds `"flagged_unsafe"` to `safety_reasons`, and appends a `flagged_unsafe` (`REMOVED`)
transition to Feature 9's audit log.

### GET /api/enforcement
Requires `X-User-Id`. Runs expiry scan against the active clock and returns role-scoped
urgency thresholds, counts (`urgent`, `upcoming`, `flagged_unsafe`, `expired`),
`urgent_batches`, and `flagged_batches`.

### GET /api/batches
Read-only batch board endpoint powering `/batches` and `/` map pin counts. Supports
optional `?status=all|available|claimed|collected|expired|removed|recovery`, `?zone=&scope=`,
`?category=cooked|uncooked`, and `?diet=veg|non-veg`. Never exposes private registration
numbers or handover pickup codes (only returns `my_pickup_code` when `X-User-Id` is the
agency owning an active/collected claim).

### GET /api/listings/{id}
Read-only batch inspector endpoint powering `/batches/{id}`. Runs expiry enforcement first,
returns `404` if missing, and attaches `audit_status`, non-secret `latest_claim` summary,
recovery buffer eligibility (`recovery`, `recovery_needed`), and `my_pickup_code` (strictly
when `X-User-Id` belongs to the claiming agency).
