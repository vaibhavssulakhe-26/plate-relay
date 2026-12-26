# PlateRelay API

Base URL: `http://localhost:5000`. All `/api/*` responses are JSON.

**Demo auth only:** send `X-User-Id: <id>` to act as a user. This is role
switching for the demo, not real authentication. Get ids from `GET /api/users`.

Times: send ISO 8601 **with a UTC offset** (e.g. `2026-12-27T18:00:00+05:30`
or `...Z`). Responses always use UTC, e.g. `2026-12-27T12:30:00Z`.

Errors: `{"error": "message"}`, plus `"fields": {"field": "reason"}` for
validation (400). Codes: 400 invalid input, 401 missing/unknown user,
403 wrong role / unapproved / blocked, 404, 405.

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
