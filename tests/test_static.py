import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402


@pytest.fixture
def client(tmp_path):
    return create_app(str(tmp_path / "s.db")).test_client()


def test_home_serves_animated_intro_page(client):
    response = client.get("/")
    assert response.status_code == 200
    text = response.get_data(as_text=True)
    assert "Surplus to plates, <em>not bins</em>." in text
    assert "nourishment" not in text.lower() and "unbound" not in text.lower()
    assert "PlateRelay does not certify food safety." in text
    assert "Open App" not in text
    assert '<a class="pill-btn primary" id="nav-get-started" href="/get-started">Get Started</a>' in text


def test_multipage_dashboard_routes_serve_shell(client):
    for path in ("/app", "/batches", "/batches/1", "/donor", "/receiver", "/audit"):
        response = client.get(path)
        assert response.status_code == 200, f"{path} failed"
        text = response.get_data(as_text=True)
        assert "safety-banner" not in text
        assert 'href="/"' in text
        assert 'id="homePageBtn"' in text
        for marker in (
            "Plate Relay",
            "Plus+Jakarta+Sans",
            "JetBrains+Mono",
            "Simulation Mode",
            "Jump to Expiry",
            "Reset Clock",
            "Load Sample Demo Scenarios",
            "Sample/Mock",
            "does not certify food safety",
            "maplibre-gl",
            "Globe",
            "Map",
            "3D",
            "Donors",
            "Receivers",
            "Skip Intro",
            "Replay Intro",
            "Surplus Batches",
            "Batch Inspector",
            "Donor Verification",
            "Receiver Verification",
            "Audit Trail",
            "Export Demo Evidence",
            "Handover Receipt",
            "Claim Conflict",
            "data-tip",
            "/static/styles.css",
            "/static/map.js",
            "/static/app.js",
        ):
            assert marker in text


def test_story_serves_scroll_homepage(client):
    response = client.get("/story")
    assert response.status_code == 200
    text = response.get_data(as_text=True)
    assert "Surplus to plates, <em>not bins</em>." in text
    assert "nourishment" not in text.lower() and "unbound" not in text.lower()
    assert "PlateRelay does not certify food safety." in text
    assert "Open App" not in text
    assert '<a class="pill-btn primary" id="nav-get-started" href="/get-started">Get Started</a>' in text
    # Get Started lives in the top bar only; the dock has no Get Started button.
    dock = text[text.index('class="journey-dock"'):]
    assert ">Get Started</button>" not in dock[:dock.index("</nav>")]


def test_story_sections_team_and_generic_labels(client):
    text = client.get("/story").get_data(as_text=True)
    # Dock order: Home, How It Works, Impact, About (About last).
    dock = text[text.index('class="journey-dock"'):]
    dock = dock[:dock.index("</nav>")]
    labels = ["Home", "How It Works", "Impact", "About"]
    positions = [dock.index(f">{label}</button>") for label in labels]
    assert positions == sorted(positions)
    # About section: Our Team with GitHub links only.
    assert "Our Team" in text
    assert "getting canteen surplus to people before it closes" in text
    for name, handle in (
        ("Vaibhav S Sulakhe", "vaibhavssulakhe-26"),
        ("Chandan S Kumar", "blackiceobsidian"),
        ("Chintan V Gowda", "chintan-v"),
        ("Jeevan M", "jeevanm16"),
    ):
        assert name in text
        assert f'href="https://github.com/{handle}"' in text
    assert "Team Leader" in text
    assert "mailto:" not in text and "tel:" not in text and "@" not in text.split("<body>")[1].split("<script")[0]
    # Generic signboards, masked pickup code, pop-up cards for existing features only.
    for label in ("Canteen", "Catering Services", "Charitable Foundation", "NGOs", "Orphanage", "Community Shelter"):
        assert f"'{label}'" in text
    assert "'****'" in text
    for card in ("Safety checklist", "Single claim lock", "Pickup code", "Missed-pickup recovery", "Audit trail"):
        assert f'<div class="pop-title">{card}</div>' in text
    # No invented partners or distances.
    for made_up in ("Asha", "Shanti", "Ankur", "Grand Meridian", "TechPark", "Daily Loaf", " km<", "km)"):
        assert made_up not in text
    assert "PlateRelay does not certify food safety." in text


def test_placeholder_pages_are_labelled(client):
    for path in ("/how-it-works", "/impact", "/about"):
        response = client.get(path)
        assert response.status_code == 200
        assert "page in progress" in response.get_data(as_text=True).lower()


def test_static_assets_are_served(client):
    css_resp = client.get("/static/styles.css")
    assert css_resp.status_code == 200
    css = css_resp.get_data(as_text=True)
    assert "#F8FAF9" in css
    assert "#15803D" in css
    assert "Plus Jakarta Sans" in css
    assert "JetBrains Mono" in css
    assert "tabular-nums" in css
    assert ".kv-row" in css

    assert client.get("/static/map.js").status_code == 200
    map_js = client.get("/static/map.js").get_data(as_text=True)
    assert "openfreemap.org" in map_js
    assert 'type: "globe"' in map_js
    assert 'once("moveend"' in map_js
    assert "map-intro-active" in map_js
    assert '/^\\/(?:app|map)?\\/?$/' in map_js
    assert "ml-pin-anchor" in map_js
    assert "ml-pin-dot" in map_js
    assert "is-pop-enter" in map_js
    assert ".hud-left .hud-card" in css
    assert "translateX(-84px)" in css
    assert "body.map-route.map-intro-active .pr-header-wrap" in css
    assert "body.map-route.map-intro-active .sim-dock-wrap" in css
    assert "pinPopUp" in css
    assert ".hud-card:hover" in css
    assert "nav-pill-cover" in css
    assert "notch-indicator" in css
    assert "0.3s" in css
    app_html = client.get("/app").get_data(as_text=True)
    assert 'class="map-hub-stage is-intro"' in app_html
    assert "map-intro-active" in app_html
    assert '/^\\/(?:app|map)?\\/?$/' in app_html
    assert '<section id="homeView" class="route-view" data-view="home">' in app_html
    assert 'id="navPillCover"' in app_html
    assert "notch-wave" in app_html
    assert client.get("/static/favicon.svg").status_code == 200

    js = client.get("/static/app.js").get_data(as_text=True)
    assert "initSlidingNavCover" in js
    assert "options.promptAuth" in js
    assert "/api/directory-counts" in js
    for token in (
        "/api/my/listings",
        "/api/batches",
        "/api/listings/",
        "checklist_accepted",
        "/api/clock/",
        "/api/demo/scenarios",
        "PlateRelayClock",
        "/api/audit",
        "/api/receipts",
        "/receipt",
        "/api/recovery",
        "/recover",
        "/flag-unsafe",
        "/api/enforcement",
        "expected_version",
        "/simulate-race",
    ):
        assert token in js


def test_batches_and_detail_endpoints_enforce_privacy(client):
    resp = client.get("/api/batches?status=available&category=cooked&zone=market-road&scope=local")
    assert resp.status_code == 200
    rows = resp.get_json()
    assert isinstance(rows, list)
    assert all(r["category"] == "cooked" and r["zone"] == "market-road" for r in rows)
    raw = resp.get_data(as_text=True)
    assert "DEMO-" not in raw
    assert "registration" not in raw.lower()

    if rows:
        lid = rows[0]["id"]
        detail = client.get(f"/api/listings/{lid}")
        assert detail.status_code == 200
        data = detail.get_json()
        assert data["id"] == lid
        assert "audit_status" in data
        assert "recovery" in data
        assert data["my_pickup_code"] is None

    assert client.get("/api/listings/999999").status_code == 404


def test_safety_checklist_api(client):
    data = client.get("/api/safety-checklist").get_json()
    assert data["required"] is True
    assert len(data["items"]) == 5
    assert {item["id"] for item in data["items"]} == {
        "temperature", "handling", "allergens", "times", "transport",
    }
    assert all(item["label"] and item["detail"] for item in data["items"])


def test_listing_photo_is_in_app_camera_only(client):
    html = client.get("/app").get_data(as_text=True)
    js = client.get("/static/app.js").get_data(as_text=True)
    # No gallery/file upload anywhere in the app shell.
    assert 'type="file"' not in html and "postPhotoInput" not in html + js
    for el in ("photoOpenCameraBtn", "photoTakeBtn", "photoCancelBtn", "photoRemoveBtn", "photoVideo"):
        assert f'id="{el}"' in html
    assert "getUserMedia" in js and "geolocation.getCurrentPosition" in js
    # The photo is only sent together with the device location.
    assert "photo: selectedPhotoDataUrl, photo_location: selectedPhotoLocation" in js
    assert "Captured in app" in js and "location reported by the device" in js
    photo_ui = html[html.index('id="photoCapture"'):html.index('id="postPhotoPreview"')]
    assert "verified" not in photo_ui.lower()


def test_info_buttons_work_on_tap(client):
    js = client.get("/static/app.js").get_data(as_text=True)
    assert 'btn.id === "complianceInfoBtn" || btn.textContent.trim() === "?"' in js


def test_story_has_no_stale_plate_copy(client):
    text = client.get("/story").get_data(as_text=True)
    assert "tilt the stoneware plate" not in text
    # The chapter 2 portion-tag card (sliders and chips) was removed.
    for gone in ("Living Portion Tag", 'id="ctrl-portions"', 'id="meal-chips"', "plateState"):
        assert gone not in text


def test_story_route_beats_and_repo_link(client):
    text = client.get("/story").get_data(as_text=True)
    assert "routeCurve" in text and "CatmullRomCurve3" in text
    for beat in ("'Expired food is binned'", "'PlateRelay HQ'", "'Surplus to plates, not bins.'", "makePerson"):
        assert beat in text
    assert 'href="https://github.com/vaibhavssulakhe-26/plate-relay"' in text
    assert "onlyboys" not in text.lower()


def test_get_started_offers_signup_signin_and_three_paths(client):
    r = client.get("/get-started")
    assert r.status_code == 200
    text = r.get_data(as_text=True)
    for marker in ('data-mode="signup"', 'data-mode="signin"', 'data-path="organization"',
                   'data-path="individual"', 'data-role="canteen"', 'data-role="agency"',
                   "/api/register", "/api/login", "does not certify food safety",
                   "Money donations", "Not supported"):
        assert marker in text
    assert "page in progress" not in text.lower()


def test_register_forms_offer_individual_accounts(client):
    for path in ("/app",):
        text = client.get(path).get_data(as_text=True)
        assert '<option value="individual">' in text and 'href="/get-started"' in text
    js = client.get("/static/app.js").get_data(as_text=True)
    assert "/api/volunteer" in js and "withdrawVolunteerOffer" in js


def test_story_is_daytime_only_and_turn_section_is_signup_entry(client):
    text = client.get("/story").get_data(as_text=True)
    # No dusk/night palettes or dark ending.
    for dark in ("#0c1b16", "#0b1411", "[12, 27, 22]", "[11, 20, 17]"):
        assert dark not in text
    turn = text[text.index('id="panel-4"'):text.index('id="panel-5"')]
    assert "Now it's your turn" in turn
    assert 'href="/get-started?path=organization"' in turn and 'href="/get-started?path=individual"' in turn
    assert 'href="/get-started?mode=signin"' in turn
    for gone in ("home-option", "Preview Sample Relay", "triggerBroadcast", "Community Shelter", "Orphanage"):
        assert gone not in turn
    assert "triggerBroadcast" not in text


def test_dashboard_starts_with_food_and_map_has_its_own_route(client):
    assert client.get("/map").status_code == 200
    html = client.get("/app").get_data(as_text=True)
    assert "<h1>Food available now</h1>" in html and 'id="roleHint"' in html
    assert 'href="/map" data-route-link data-nav="home"' in html
    js = client.get("/static/app.js").get_data(as_text=True)
    assert 'if (path === "/map") return { view: "home"' in js
    assert 'href="/map?listing=${l.id}"' in js            # Inspect opens the map focused on the batch
    for field in ('kvRow("Serves"', 'kvRow("Status"', 'class="next-step"', "function renderRoleHint"):
        assert field in js
    assert "focusZone" in client.get("/static/map.js").get_data(as_text=True)
    gs = client.get("/get-started").get_data(as_text=True)
    assert "var homeFor = { canteen: '/app', agency: '/app', individual: '/app', admin: '/app' };" in gs


def test_how_it_works_flow_and_impact_problem_panel(client):
    text = client.get("/story").get_data(as_text=True)
    for step in ("Step 1: Post", "Step 2: Claim", "Step 3: Pickup code", "Step 4: Handover", "Step 5: Receipt / Audit"):
        assert f'aria-label="{step}"' in text
    assert 'id="flowCard"' in text and "Single claim lock" in text and "append-only and hash-chained" in text
    impact = text[text.index('id="panel-3"'):text.index('id="panel-4"')]
    for line in ("Good food is thrown away at closing time.", "Two groups can turn up for the same batch.",
                 "Missed pickups go unnoticed.", "Nothing records what happened."):
        assert line in impact
    assert "Notes from the kitchen" not in text and "contenteditable" not in text
    import re
    assert not re.search(r"\d+\s*(%|tonnes|kg|meals saved)", impact)


def test_role_navigation_and_individual_claim_ui(client):
    html = client.get("/app").get_data(as_text=True)
    assert 'id="allowIndividualClaims"' in html and "10 plates or fewer" in html
    js = client.get("/static/app.js").get_data(as_text=True)
    assert "function applyRoleNav()" in js and "function canClaimBatch(l)" in js
    assert 'donor: ["canteen", "admin"].includes(role)' in js
    assert "allow_individual_claims: Boolean(" in js
