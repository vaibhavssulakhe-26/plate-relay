# PlateRelay API

Base URL: `http://localhost:5000`. All `/api/*` responses are JSON.

**Demo auth only:** send `X-User-Id: <id>` to act as a user. This is role
switching for the demo, not real authentication. Get ids from `GET /api/users`.

Times: send ISO 8601 **with a UTC offset** (e.g. `2026-12-27T18:00:00+05:30`
or `...Z`). Responses always use UTC, e.g. `2026-12-27T12:30:00Z`.

Errors: `{"error": "message"}`, plus `"fields": {"field": "reason"}` for
validation (400). Codes: 400 invalid input, 401 missing/unknown user,
403 wrong role / unapproved / blocked / not owner, 404, 409 state conflict, 405.

## GET /api/health
`200 {"status": "ok"}`

## GET /api/users
No header needed.
```json
[
  {"id": 1, "name": "Admin", "role": "admin", "approved": true, "blocked": false},
  {"id": 2, "name": "Central Canteen", "role": "canteen", "approved": true, "blocked": false},
  {"id": 5, "name": "Helping Hands NGO", "role": "agency", "approved": true, "blocked": false}
]
```
Seeded demo ids: 1 admin, 2-3 approved canteens, 4 unapproved canteen, 5-6 agencies.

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
  "location": "Central Canteen, Gate 2"
}
```
- `diet`: `"veg"` or `"non-veg"`. `allergens`: list of strings (optional, default `[]`).
- `pickup_deadline` must be in the future and after `prepared_at`.

`201`:
```json
{
  "id": 1, "canteen_id": 2, "canteen_name": "Central Canteen",
  "food_name": "Vegetable biryani", "quantity": "20 plates", "diet": "veg",
  "allergens": ["nuts", "dairy"],
  "prepared_at": "2026-12-27T06:30:00Z", "pickup_deadline": "2026-12-27T09:30:00Z",
  "location": "Central Canteen, Gate 2", "status": "available",
  "created_at": "2026-12-27T05:00:00Z"
}
```
`400`:
```json
{"error": "Validation failed", "fields": {"diet": "must be 'veg' or 'non-veg'"}}
```
`403`: `{"error": "Only canteens can create listings"}` · `401`: `{"error": "Missing X-User-Id header"}`

## GET /api/listings
No header needed. Returns only `available` listings, earliest `pickup_deadline`
first. Listings past their deadline are marked `expired` first and so are not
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

## POST /api/listings/{id}/claim
Approved, unblocked agency only. Body: none.
`201`:
```json
{"claim_id": 7, "pickup_code": "4821", "listing": {"id": 1, "status": "claimed", "...": "..."}}
```
The `pickup_code` is returned only here and in the claiming agency's own
`/api/history` `claims`. `409` if not available, past deadline, already claimed
(including when two agencies race: exactly one gets 201), or this agency
previously missed the listing.

## POST /api/listings/{id}/pickup
Owning canteen only. Body: `{"code": "4821"}` -> `200 {"id": 1, "status": "collected"}`.
`400` if code is not 4 digits, `403` if wrong code or not the owner.

## POST /api/listings/{id}/missed
Owning canteen only, listing must be `claimed`. Body: none.
`200 {"id": 1, "status": "available"}` if before the deadline, else `"expired"`.
The claim is marked `missed` and that agency cannot reclaim this listing.

## POST /api/listings/{id}/release
The claiming agency only. Body: `{"reason": "Vehicle broke down"}` (required).
`200 {"id": 1, "status": "available"}` (or `"expired"` if past the deadline).
Releasing does not bar the agency from claiming again.

## POST /api/listings/{id}/cancel
Owning canteen only, listing must be `available` (`409` if claimed).
`200 {"id": 1, "status": "cancelled"}`.

## POST /api/users/{id}/approve  ·  POST /api/users/{id}/block
Admin only, no body. `200` returns the updated user. `404` for an unknown id.
Blocked users get `403` on every call that sends their `X-User-Id`.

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
