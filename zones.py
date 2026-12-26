"""Mock localities grouped into regions. Hackathon demo data only: no GPS, no maps."""

MOCK_NOTICE = "Mock localities for demonstration only. Not real geography; no GPS or maps are used."

REGIONS = [
    {"id": "north", "name": "North (mock)", "zones": [
        {"id": "hostel-block", "name": "Hostel Block"},
        {"id": "north-gate", "name": "North Gate"},
        {"id": "library-square", "name": "Library Square"},
    ]},
    {"id": "central", "name": "Central (mock)", "zones": [
        {"id": "market-road", "name": "Market Road"},
        {"id": "admin-block", "name": "Admin Block"},
        {"id": "main-campus", "name": "Main Campus"},
    ]},
    {"id": "south", "name": "South (mock)", "zones": [
        {"id": "south-gate", "name": "South Gate"},
        {"id": "sports-complex", "name": "Sports Complex"},
        {"id": "staff-quarters", "name": "Staff Quarters"},
    ]},
]

ZONE_REGION = {z["id"]: r["id"] for r in REGIONS for z in r["zones"]}
REGION_ZONES = {r["id"]: [z["id"] for z in r["zones"]] for r in REGIONS}
DEFAULT_ZONE = "main-campus"

# Zones for the seeded demo users (by name); other canteens/agencies get DEFAULT_ZONE.
DEMO_USER_ZONES = {
    "Central Canteen": "market-road",
    "North Hostel Canteen": "hostel-block",
    "Unapproved Canteen": "south-gate",
    "Helping Hands NGO": "admin-block",
    "City Food Bank": "north-gate",
}


def region_of(zone):
    return ZONE_REGION.get(zone)
