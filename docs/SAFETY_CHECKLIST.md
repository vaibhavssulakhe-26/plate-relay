# Safety checklist

A canteen must confirm every item before it can list surplus food. The dashboard's
"Post a listing" form renders this checklist and disables posting until all boxes are
ticked; it sends `checklist_accepted: true` with the listing.

The API exposes the same list at `GET /api/safety-checklist`. The backend stores the
confirmation as the boolean `listings.checklist_accepted` and returns it on every
listing, so a listing that was never confirmed cannot be created through the API.

| ID | Item | What it means |
| --- | --- | --- |
| `temperature` | Safe storage temperature | Held at or below 4 °C in a fridge, or at or above 63 °C while hot holding, until pickup. |
| `handling` | Clean handling and packaging | Packed in clean, covered containers with clean hands or gloves; no cross-contamination. |
| `allergens` | Allergens listed | All allergens are listed (or confirmed none), including cross-contact risks. |
| `times` | Accurate prepared and pickup times | `prepared_at` and `pickup_deadline` reflect reality and leave enough time to transport the food. |
| `transport` | Safe transport plan | A pickup plan keeps the food at a safe temperature before the deadline. |

## Important limitation

PlateRelay does not certify food safety. The checklist is a canteen's own
confirmation, not an inspection or a guarantee. Canteens remain responsible for safe
storage and accurate allergen information; agencies should check food before
distributing it. The app only records that the canteen accepted the checklist.

`/api/notice` returns the same notice for display next to listings.