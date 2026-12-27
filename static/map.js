/* Plate Relay — Real 3D Globe (MapLibre v5) + OpenFreeMap / CARTO Real Street Map */
(function () {
  "use strict";

  const ZONE_LL = {
    "hostel-block": { lng: 77.5835, lat: 12.9990, name: "Hostel Block (North)", region: "north" },
    "north-gate": { lng: 77.5905, lat: 12.9910, name: "North Gate (North)", region: "north" },
    "library-square": { lng: 77.5978, lat: 12.9890, name: "Library Square (North)", region: "north" },
    "market-road": { lng: 77.5825, lat: 12.9715, name: "Market Road (Central)", region: "central" },
    "main-campus": { lng: 77.5910, lat: 12.9756, name: "Main Campus (Central)", region: "central" },
    "admin-block": { lng: 77.5965, lat: 12.9788, name: "Admin Block (Central)", region: "central" },
    "south-gate": { lng: 77.5855, lat: 12.9555, name: "South Gate (South)", region: "south" },
    "sports-complex": { lng: 77.5920, lat: 12.9525, name: "Sports Complex (South)", region: "south" },
    "staff-quarters": { lng: 77.5975, lat: 12.9575, name: "Staff Quarters (South)", region: "south" },
  };

  const CITY_CENTER = [77.5915, 12.9756];
  const GLOBE_CENTER = [58.0, 18.0];
  const CLUSTER_ZOOM_THRESHOLD = 5.5;
  const PRIMARY_STYLE = "https://tiles.openfreemap.org/styles/positron";
  const FALLBACK_RASTER_STYLE = {
    version: 8,
    sources: {
      carto: {
        type: "raster",
        tiles: ["https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png"],
        tileSize: 256,
        attribution: "© OpenStreetMap contributors © CARTO",
      },
    },
    layers: [{ id: "carto-base", type: "raster", source: "carto" }],
  };

  let state = {
    map: null,
    useFallbackCanvas: false,
    fallbackTriedRaster: false,
    styleLoaded: false,
    wasClustered: true,
    viewMode: "street", // globe | street | terrain3d
    pinFilter: "both", // donors | receivers | both
    selectedUserId: null,
    markers: [],
    users: [],
    batches: [],
    demands: [],
    introTimer: null,
    introFlyTimer: null,
    readyTimer: null,
    introMoveEndHandler: null,
    introFlyToken: 0,
    introStartedOnce: false,
    orbitRaf: null,
    userInteracting: false,
    inIntro: false,
    onSelectPin: null,
    onNavigate: null,
  };

  function desktopPadding() {
    if (window.innerWidth >= 1180) return { top: 40, bottom: 72, left: 325, right: 325 };
    if (window.innerWidth >= 900) return { top: 36, bottom: 68, left: 268, right: 268 };
    return { top: 20, bottom: 28, left: 20, right: 20 };
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getUserLngLat(user, indexInZone, totalInZone) {
    const base = ZONE_LL[user.zone] || ZONE_LL["main-campus"];
    if (totalInZone <= 1) return [base.lng, base.lat];
    const angle = (indexInZone / totalInZone) * Math.PI * 2 + (user.role === "canteen" ? 0.35 : 2.1);
    return [base.lng + Math.cos(angle) * 0.0055, base.lat + Math.sin(angle) * 0.0045];
  }

  function computeUserLngLats() {
    const partners = state.users.filter((u) => u.role === "canteen" || u.role === "agency");
    const byZone = new Map();
    partners.forEach((u) => {
      const z = u.zone || "main-campus";
      if (!byZone.has(z)) byZone.set(z, []);
      byZone.get(z).push(u);
    });
    const out = new Map();
    byZone.forEach((list) => {
      list.forEach((u, idx) => {
        out.set(u.id, getUserLngLat(u, idx, list.length));
      });
    });
    return out;
  }

  function buildArcCoordinates(from, to) {
    const steps = 24;
    const coords = [];
    const midLng = (from[0] + to[0]) / 2;
    const midLat = (from[1] + to[1]) / 2 + Math.abs(from[0] - to[0]) * 0.28 + 0.006;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      coords.push([
        omt * omt * from[0] + 2 * omt * t * midLng + t * t * to[0],
        omt * omt * from[1] + 2 * omt * t * midLat + t * t * to[1],
      ]);
    }
    return coords;
  }

  function setIntroUi(isIntro) {
    state.inIntro = isIntro;
    const stage = document.getElementById("mapHubStage");
    const overlay = document.getElementById("mapIntroOverlay");
    if (stage) {
      stage.classList.toggle("is-intro", isIntro);
      stage.classList.toggle("is-settled", !isIntro);
      clearTimeout(state.readyTimer);
      if (isIntro) {
        stage.classList.remove("is-ready");
      } else {
        state.readyTimer = window.setTimeout(() => {
          if (!state.inIntro) document.getElementById("mapHubStage")?.classList.add("is-ready");
        }, 820);
      }
    }
    if (overlay) {
      overlay.classList.toggle("hidden-intro", !isIntro);
    }
    const onMapPage = /^\/(?:app|map)?\/?$/.test(window.location.pathname);
    if (onMapPage) {
      document.body.classList.add("map-route");
      document.body.classList.toggle("map-intro-active", isIntro);
      document.body.classList.toggle("map-intro-settled", !isIntro);
    } else {
      document.body.classList.remove("map-intro-active");
      document.body.classList.add("map-intro-settled");
    }
    if (!isIntro) {
      syncMarkers({ animate: true });
      syncAllNotchIndicators();
    }
  }

  function applySculpturalStyle(map) {
    try {
      map.setProjection({ type: "globe" });
    } catch (_err) {
      // ignore if unsupported
    }
    try {
      if (typeof map.setSky === "function") {
        map.setSky({
          "sky-color": "#ECF5EF",
          "horizon-color": "#FFFFFF",
          "fog-color": "#F8FAF9",
          "sky-horizon-blend": 0.48,
          "horizon-fog-blend": 0.52,
          "fog-ground-blend": 0.45,
          "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1.0, 5, 0.85, 8, 0.0],
        });
      }
    } catch (_err) {
      // ignore
    }

    // Sculpt palette to serene White + Environmental Green harmony
    try {
      const style = map.getStyle();
      const layers = (style && style.layers) || [];
      layers.forEach((layer) => {
        const lid = (layer.id || "").toLowerCase();
        const srcLayer = (layer["source-layer"] || "").toLowerCase();
        if (layer.type === "background") {
          map.setPaintProperty(layer.id, "background-color", [
            "interpolate", ["linear"], ["zoom"],
            2, "#FFFFFF",
            7, "#FAFCFB",
            11, "#F8FAF9",
          ]);
        } else if (layer.type === "fill" && (srcLayer === "water" || lid === "water" || lid.startsWith("water"))) {
          map.setPaintProperty(layer.id, "fill-color", [
            "interpolate", ["linear"], ["zoom"],
            2, "#6E8F7B",
            5.5, "#92B09E",
            9, "#D5E4DC",
            12, "#E4EFE9",
          ]);
        }
      });

      const vectorSource = Object.keys((style && style.sources) || {}).find(
        (k) => style.sources[k].type === "vector"
      );
      if (vectorSource && layers.some((l) => l["source-layer"] === "building") && !map.getLayer("pr-3d-buildings")) {
        map.addLayer({
          id: "pr-3d-buildings",
          source: vectorSource,
          "source-layer": "building",
          type: "fill-extrusion",
          minzoom: 12.2,
          paint: {
            "fill-extrusion-color": "#E6EFEA",
            "fill-extrusion-height": ["coalesce", ["get", "render_height"], 14],
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 12.2, 0, 13.0, 0.52],
          },
        });
      }
    } catch (_err) {
      // safe no-op on fallback raster tiles
    }
  }

  function ensureRelayLayers() {
    const map = state.map;
    if (!map || !state.styleLoaded) return;
    if (!map.getSource("relay-routes")) {
      map.addSource("relay-routes", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getLayer("relay-routes-halo")) {
      map.addLayer({
        id: "relay-routes-halo",
        type: "line",
        source: "relay-routes",
        paint: {
          "line-color": "#16A34A",
          "line-width": 7,
          "line-opacity": 0.14,
          "line-blur": 4,
        },
      });
    }
    if (!map.getLayer("relay-routes-line")) {
      map.addLayer({
        id: "relay-routes-line",
        type: "line",
        source: "relay-routes",
        paint: {
          "line-color": "#15803D",
          "line-width": 2.4,
          "line-dasharray": [2, 1.5],
          "line-opacity": 0.85,
        },
      });
    }
    syncRelayRoutesData();
  }

  function syncRelayRoutesData() {
    const map = state.map;
    if (!map || !state.styleLoaded) return;
    const src = map.getSource("relay-routes");
    if (!src) return;
    const coordsMap = computeUserLngLats();
    const features = [];
    state.batches.forEach((b) => {
      if (b.status === "claimed" && b.latest_claim?.agency_id) {
        const from = coordsMap.get(b.canteen_id);
        const to = coordsMap.get(b.latest_claim.agency_id);
        if (from && to) {
          features.push({
            type: "Feature",
            properties: { kind: "claimed", id: b.id },
            geometry: { type: "LineString", coordinates: buildArcCoordinates(from, to) },
          });
        }
      }
    });
    src.setData({ type: "FeatureCollection", features });
  }

  function stopGlobeSpin() {
    if (state.orbitRaf != null) {
      window.cancelAnimationFrame(state.orbitRaf);
      state.orbitRaf = null;
    }
  }

  function startGlobeSpin() {
    stopGlobeSpin();
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    function tick() {
      if (!state.map || state.viewMode !== "globe" || state.userInteracting || state.inIntro) {
        state.orbitRaf = null;
        return;
      }
      const center = state.map.getCenter();
      state.map.setCenter([center.lng + 0.08, center.lat]);
      state.orbitRaf = window.requestAnimationFrame(tick);
    }
    state.orbitRaf = window.requestAnimationFrame(tick);
  }

  function syncMarkers(options = {}) {
    const animate = Boolean(options.animate);
    if (state.useFallbackCanvas) {
      drawFallbackScene();
      return;
    }
    const map = state.map;
    if (!map || typeof window.maplibregl === "undefined") return;

    state.markers.forEach((m) => m.remove());
    state.markers = [];

    const visibleUsers = state.users.filter((u) => {
      if (state.pinFilter === "donors") return u.role === "canteen";
      if (state.pinFilter === "receivers") return u.role === "agency";
      return u.role === "canteen" || u.role === "agency";
    });

    const zoom = map.getZoom();
    state.wasClustered = zoom < CLUSTER_ZOOM_THRESHOLD;

    // On Globe scale, show a single glowing hub cluster beacon when settled
    if (zoom < CLUSTER_ZOOM_THRESHOLD) {
      if (state.inIntro) return;
      const el = document.createElement("button");
      el.type = "button";
      el.className = "ml-globe-cluster";
      el.innerHTML = `
        <span class="ml-globe-cluster-dot" aria-hidden="true"></span>
        <span>Bengaluru Hub · ${visibleUsers.length} Partners</span>
      `;
      el.addEventListener("click", () => setViewMode("street", false));
      const m = new window.maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat(CITY_CENTER)
        .addTo(map);
      state.markers.push(m);
      return;
    }

    const coordsMap = computeUserLngLats();
    visibleUsers.forEach((u, idx) => {
      const lngLat = coordsMap.get(u.id);
      if (!lngLat) return;
      const isDonor = u.role === "canteen";
      const myBatches = isDonor
        ? state.batches.filter((b) => b.canteen_id === u.id && (b.status === "available" || b.status === "claimed"))
        : state.batches.filter((b) => b.latest_claim?.agency_id === u.id && b.latest_claim?.status === "active");
      const urgent = myBatches.some((b) => b.urgency_level === "critical" || b.urgency_level === "warning");
      const count = isDonor
        ? myBatches.length
        : myBatches.length + state.demands.filter((d) => d.agency_id === u.id).length;

      // Outer marker anchor holds ZERO CSS transforms/transitions so MapLibre keeps exact [lng, lat] pinned without lag.
      const anchorEl = document.createElement("div");
      anchorEl.className = `ml-pin-anchor ${state.selectedUserId === u.id ? "is-selected" : ""}`;
      anchorEl.dataset.userId = String(u.id);

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = `ml-pin ${isDonor ? "is-donor" : "is-receiver"} ${urgent ? "is-urgent" : ""} ${u.blocked ? "is-blocked" : ""} ${state.selectedUserId === u.id ? "is-selected" : ""} ${animate ? "is-pop-enter" : ""}`;
      pinBtn.style.setProperty("--pin-i", String(idx));
      pinBtn.setAttribute("aria-label", `${u.name} (${isDonor ? "Donor" : "Receiver"})`);
      pinBtn.innerHTML = `
        <span class="ml-pin-card">
          <span class="ml-pin-core">${isDonor ? "D" : "R"}</span>
          <span class="ml-pin-label">${escapeHtml(u.name.split(" ").slice(0, 2).join(" "))}</span>
          ${count > 0 ? `<span class="ml-pin-count tabular-nums">${count}</span>` : ""}
        </span>
        <span class="ml-pin-stem" aria-hidden="true"></span>
        <span class="ml-pin-ground" aria-hidden="true">
          <span class="ml-pin-pulse"></span>
          <span class="ml-pin-dot"></span>
        </span>
      `;
      pinBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.selectedUserId = u.id;
        document.querySelectorAll(".ml-pin-anchor").forEach((aEl) => {
          const sel = aEl.dataset.userId === String(u.id);
          aEl.classList.toggle("is-selected", sel);
          aEl.querySelector(".ml-pin")?.classList.toggle("is-selected", sel);
        });
        map.easeTo({ center: lngLat, zoom: Math.max(map.getZoom(), 12.6), padding: desktopPadding(), duration: 600 });
        if (typeof state.onSelectPin === "function") state.onSelectPin(u);
      });
      anchorEl.appendChild(pinBtn);

      const marker = new window.maplibregl.Marker({ element: anchorEl, anchor: "bottom" })
        .setLngLat(lngLat)
        .addTo(map);
      state.markers.push(marker);
    });
  }

  function setViewMode(mode, instant = false) {
    state.viewMode = mode;
    document.querySelectorAll("[data-map-mode]").forEach((b) =>
      b.classList.toggle("active", b.dataset.mapMode === mode)
    );

    const map = state.map;
    if (!map || state.useFallbackCanvas) return;
    stopGlobeSpin();

    const opts = { essential: true, duration: instant ? 0 : 1200 };
    if (mode === "globe") {
      map.flyTo({
        center: [72.0, 16.0],
        zoom: 1.85,
        pitch: 22,
        bearing: 0,
        padding: { top: 20, bottom: 20, left: 20, right: 20 },
        ...opts,
      });
      map.once("moveend", () => {
        if (state.viewMode === "globe") startGlobeSpin();
      });
    } else if (mode === "terrain3d") {
      map.flyTo({
        center: CITY_CENTER,
        zoom: 12.55,
        pitch: 52,
        bearing: -16,
        padding: desktopPadding(),
        ...opts,
      });
    } else {
      map.flyTo({
        center: CITY_CENTER,
        zoom: 12.25,
        pitch: 12,
        bearing: -4,
        padding: desktopPadding(),
        ...opts,
      });
    }
  }

  function clearIntroTimers() {
    clearTimeout(state.introTimer);
    clearTimeout(state.introFlyTimer);
    if (state.introMoveEndHandler && state.map) {
      state.map.off("moveend", state.introMoveEndHandler);
      state.introMoveEndHandler = null;
    }
    state.introFlyToken += 1;
  }

  function skipIntro() {
    clearIntroTimers();
    setIntroUi(false);
    stopGlobeSpin();
    if (state.map && !state.useFallbackCanvas) {
      state.viewMode = "street";
      document.querySelectorAll("[data-map-mode]").forEach((b) =>
        b.classList.toggle("active", b.dataset.mapMode === "street")
      );
      state.map.jumpTo({
        center: CITY_CENTER,
        zoom: 12.25,
        pitch: 12,
        bearing: -4,
        padding: desktopPadding(),
      });
      syncMarkers();
    }
  }

  function startIntro(forceReplay = false) {
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced && !forceReplay) {
      skipIntro();
      return;
    }

    if (state.useFallbackCanvas || !state.map) {
      setIntroUi(true);
      clearIntroTimers();
      const token = state.introFlyToken;
      state.introTimer = setTimeout(() => {
        if (state.introFlyToken === token) setIntroUi(false);
      }, 950);
      return;
    }

    clearIntroTimers();
    const myToken = state.introFlyToken;
    stopGlobeSpin();
    setIntroUi(true);

    // Wait briefly if the initial style hasn't finished loading yet so the globe projection
    // renders before flying smoothly down to Bengaluru street view.
    if (!state.styleLoaded && !forceReplay) {
      state.introTimer = setTimeout(() => {
        if (state.inIntro && state.introFlyToken === myToken) setIntroUi(false);
      }, 4200);
      return;
    }

    state.map.jumpTo({
      center: GLOBE_CENTER,
      zoom: 1.45,
      pitch: 26,
      bearing: 14,
      padding: { top: 0, bottom: 0, left: 0, right: 0 },
    });

    state.introFlyTimer = window.setTimeout(() => {
      if (!state.inIntro || !state.map || state.introFlyToken !== myToken) return;
      state.viewMode = "street";
      document.querySelectorAll("[data-map-mode]").forEach((b) =>
        b.classList.toggle("active", b.dataset.mapMode === "street")
      );
      const onMoveEnd = () => {
        if (!state.inIntro || state.introFlyToken !== myToken) {
          state.map?.off("moveend", onMoveEnd);
          return;
        }
        if (state.map && state.map.getZoom() < 10) return;
        state.map?.off("moveend", onMoveEnd);
        state.introMoveEndHandler = null;
        clearTimeout(state.introTimer);
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            if (state.inIntro && state.introFlyToken === myToken) setIntroUi(false);
          });
        });
      };
      state.introMoveEndHandler = onMoveEnd;
      state.map.on("moveend", onMoveEnd);
      state.map.flyTo({
        center: CITY_CENTER,
        zoom: 12.25,
        pitch: 14,
        bearing: -4,
        padding: desktopPadding(),
        duration: 1850,
        curve: 1.45,
        speed: 1.2,
        essential: true,
      });
    }, 220);

    state.introTimer = setTimeout(() => {
      if (state.inIntro && state.introFlyToken === myToken) setIntroUi(false);
    }, 2900);
  }

  // ---- Fallback 2D Canvas (when WebGL or external network unreachable) --
  function activateFallbackCanvas() {
    if (state.useFallbackCanvas) return;
    state.useFallbackCanvas = true;
    document.getElementById("realMap")?.classList.add("hidden");
    document.getElementById("mapCanvas")?.classList.remove("hidden");
    document.getElementById("mapPinsLayer")?.classList.remove("hidden");
    drawFallbackScene();
    clearIntroTimers();
    const token = state.introFlyToken;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (state.introFlyToken === token) setIntroUi(false);
      });
    });
  }

  function drawFallbackScene() {
    const canvas = document.getElementById("mapCanvas");
    const layer = document.getElementById("mapPinsLayer");
    if (!canvas || !layer) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 960));
    const h = Math.max(300, Math.round(rect.height || 520));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(148, 163, 184, 0.25)";
    for (let gx = 24; gx < w; gx += 28) {
      for (let gy = 24; gy < h; gy += 28) {
        ctx.beginPath(); ctx.arc(gx, gy, 1, 0, Math.PI * 2); ctx.fill();
      }
    }
    const cx = w * 0.5;
    const cy = h * 0.48;
    const rx = w >= 900 ? w * 0.21 : w * 0.36;
    const ry = h * 0.34;
    const coordsMap = computeUserLngLats();
    const toPx = ([lng, lat]) => [cx + ((lng - 77.5946) / 0.04) * rx, cy - ((lat - 12.9716) / 0.055) * ry];
    const visibleUsers = state.users.filter((u) => {
      if (state.pinFilter === "donors") return u.role === "canteen";
      if (state.pinFilter === "receivers") return u.role === "agency";
      return u.role === "canteen" || u.role === "agency";
    });
    layer.innerHTML = visibleUsers.map((u) => {
      const ll = coordsMap.get(u.id);
      if (!ll) return "";
      const [px, py] = toPx(ll);
      const isDonor = u.role === "canteen";
      return `<button type="button" class="map-pin" style="left:${px.toFixed(1)}px;top:${py.toFixed(1)}px" data-fb-user="${u.id}"><span class="pin-dot ${isDonor ? "donor" : "receiver"}">${isDonor ? "D" : "R"}</span><span>${escapeHtml(u.name.split(" ").slice(0, 2).join(" "))}</span></button>`;
    }).join("");
    layer.querySelectorAll("[data-fb-user]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = Number(btn.dataset.fbUser);
        state.selectedUserId = uid;
        if (typeof state.onSelectPin === "function") state.onSelectPin(state.users.find((x) => x.id === uid) || null);
      });
    });
  }

  function initRealMap(skipInitialIntro = false) {
    const container = document.getElementById("realMap");
    if (!container || typeof window.maplibregl === "undefined") {
      activateFallbackCanvas();
      return;
    }
    try {
      const map = new window.maplibregl.Map({
        container: "realMap",
        style: PRIMARY_STYLE,
        center: skipInitialIntro ? CITY_CENTER : GLOBE_CENTER,
        zoom: skipInitialIntro ? 12.25 : 1.45,
        pitch: skipInitialIntro ? 14 : 26,
        bearing: skipInitialIntro ? -4 : 14,
        maxPitch: 68,
        attributionControl: false,
      });
      state.map = map;
      map.addControl(new window.maplibregl.AttributionControl({ compact: true }), "bottom-left");
      map.addControl(new window.maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");

      ["mousedown", "touchstart", "wheel"].forEach((ev) => {
        map.on(ev, () => {
          state.userInteracting = true;
          stopGlobeSpin();
        });
      });

      map.on("zoom", () => {
        const nowClustered = map.getZoom() < CLUSTER_ZOOM_THRESHOLD;
        if (nowClustered !== state.wasClustered) {
          syncMarkers({ animate: !nowClustered });
        }
      });

      map.on("style.load", () => {
        state.styleLoaded = true;
        applySculpturalStyle(map);
        ensureRelayLayers();
        syncMarkers();
        if (!state.introStartedOnce) {
          state.introStartedOnce = true;
          if (state.inIntro && !skipInitialIntro) startIntro(false);
        }
      });

      map.on("error", () => {
        if (!state.styleLoaded && !state.fallbackTriedRaster) {
          state.fallbackTriedRaster = true;
          try { map.setStyle(FALLBACK_RASTER_STYLE); }
          catch (_err) { activateFallbackCanvas(); }
        }
      });

      if (skipInitialIntro) skipIntro();
      else startIntro(false);
    } catch (_err) {
      activateFallbackCanvas();
    }
  }

  const notchTrackers = [];

  function syncAllNotchIndicators() {
    notchTrackers.forEach((fn) => fn(false));
  }

  function setupNotchDock(groupEl) {
    const notch = groupEl?.querySelector(".notch-indicator");
    if (!groupEl || !notch) return;
    let hoveredBtn = null;

    function positionTo(btn, instant = false) {
      if (!btn) {
        notch.style.opacity = "0";
        return;
      }
      if (instant) groupEl.classList.add("no-notch-anim");
      const centerX = btn.offsetLeft + btn.offsetWidth / 2;
      const w = notch.offsetWidth || 44;
      notch.style.transform = `translateX(${Math.round(centerX - w / 2)}px)`;
      notch.style.opacity = "1";
      if (instant) {
        void notch.offsetWidth;
        groupEl.classList.remove("no-notch-anim");
      }
    }

    const sync = (instant = false) => {
      const target = hoveredBtn || groupEl.querySelector(".seg-btn.active") || groupEl.querySelector(".seg-btn");
      positionTo(target, instant);
    };
    notchTrackers.push(sync);

    groupEl.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("mouseenter", () => { hoveredBtn = btn; positionTo(btn); });
      btn.addEventListener("focus", () => { hoveredBtn = btn; positionTo(btn); });
    });
    groupEl.addEventListener("mouseleave", () => { hoveredBtn = null; sync(); });
    groupEl.addEventListener("focusout", (e) => {
      if (!groupEl.contains(e.relatedTarget)) { hoveredBtn = null; sync(); }
    });

    const mo = new MutationObserver(() => { if (!hoveredBtn) sync(); });
    mo.observe(groupEl, { subtree: true, attributes: true, attributeFilter: ["class"] });
    if (typeof window.ResizeObserver === "function") {
      new window.ResizeObserver(() => sync(true)).observe(groupEl);
    }
    window.requestAnimationFrame(() => sync(true));
  }

  function init(options = {}) {
    state.onSelectPin = options.onSelectPin || null;
    state.onNavigate = options.onNavigate || null;

    setupNotchDock(document.getElementById("mapViewModeGroup"));
    setupNotchDock(document.getElementById("mapFilterGroup"));

    document.getElementById("skipIntroBtn")?.addEventListener("click", skipIntro);
    document.getElementById("replayIntroBtn")?.addEventListener("click", () => startIntro(true));

    document.querySelectorAll("[data-map-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        clearIntroTimers();
        state.userInteracting = false;
        setIntroUi(false);
        setViewMode(btn.dataset.mapMode || "street", false);
      });
    });

    document.querySelectorAll("[data-pin-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.pinFilter = btn.dataset.pinFilter || "both";
        document.querySelectorAll("[data-pin-filter]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        syncMarkers({ animate: true });
      });
    });

    window.addEventListener("resize", () => {
      if (state.map && !state.useFallbackCanvas) state.map.resize();
      if (state.useFallbackCanvas) drawFallbackScene();
    });

    initRealMap(Boolean(options.skipInitialIntro));
  }

  function updateData({ users, batches, demands }) {
    if (Array.isArray(users)) state.users = users;
    if (Array.isArray(batches)) state.batches = batches;
    if (Array.isArray(demands)) state.demands = demands;
    syncRelayRoutesData();
    syncMarkers({ animate: state.markers.length === 0 });
  }

  function ensureRunning() {
    if (state.map && !state.useFallbackCanvas) {
      window.setTimeout(() => {
        if (state.map) state.map.resize();
        syncAllNotchIndicators();
      }, 40);
      syncMarkers();
    } else if (state.useFallbackCanvas) {
      drawFallbackScene();
      syncAllNotchIndicators();
    }
  }

  // Fly to one listing's (mock) zone, e.g. from "Inspect" on the food list.
  function focusZone(zone) {
    const ll = ZONE_LL[zone];
    if (!ll || !state.map || state.useFallbackCanvas) return false;
    const go = () => {
      skipIntro();
      stopGlobeSpin();
      state.viewMode = "street";
      document.querySelectorAll("[data-map-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mapMode === "street"));
      state.map.flyTo({ center: [ll.lng, ll.lat], zoom: 14.3, pitch: 28, bearing: -4, padding: desktopPadding(), duration: 1000, essential: true });
    };
    if (state.map.loaded()) go(); else state.map.once("load", go);
    return true;
  }

  window.PlateRelayMap = {
    focusZone,
    init,
    updateData,
    replayIntro: () => startIntro(true),
    skipIntro,
    setViewMode,
    ensureRunning,
    getPinFilter: () => state.pinFilter,
    zoneCoords: ZONE_LL,
  };
})();
