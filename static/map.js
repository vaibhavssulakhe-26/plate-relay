/* Plate Relay — Lightweight Globe-to-2D-Map Morph & Locality Pin Hub */
(function () {
  "use strict";

  const ZONE_COORDS = {
    "hostel-block": { x: -0.62, y: -0.68, name: "Hostel Block", region: "north" },
    "north-gate": { x: 0.12, y: -0.78, name: "North Gate", region: "north" },
    "library-square": { x: 0.66, y: -0.58, name: "Library Square", region: "north" },
    "market-road": { x: -0.64, y: -0.06, name: "Market Road", region: "central" },
    "main-campus": { x: 0.02, y: 0.04, name: "Main Campus", region: "central" },
    "admin-block": { x: 0.64, y: -0.02, name: "Admin Block", region: "central" },
    "south-gate": { x: -0.56, y: 0.64, name: "South Gate", region: "south" },
    "sports-complex": { x: 0.08, y: 0.72, name: "Sports Complex", region: "south" },
    "staff-quarters": { x: 0.66, y: 0.62, name: "Staff Quarters", region: "south" },
  };

  // Stylized landmass silhouettes (monochrome globe continents inspired by ui1.mp4)
  const CONTINENTS = [
    [[-0.65, -0.45], [-0.40, -0.55], [-0.28, -0.35], [-0.42, -0.10], [-0.62, -0.18]],
    [[-0.45, 0.02], [-0.22, 0.05], [-0.15, 0.35], [-0.30, 0.62], [-0.42, 0.42]],
    [[-0.10, -0.52], [0.22, -0.56], [0.34, -0.38], [0.16, -0.25], [-0.08, -0.34]],
    [[-0.14, -0.18], [0.14, -0.20], [0.22, 0.14], [0.05, 0.56], [-0.12, 0.38], [-0.18, 0.04]],
    [[0.22, -0.38], [0.68, -0.44], [0.76, -0.08], [0.54, 0.22], [0.32, 0.12], [0.24, -0.16]],
    [[0.46, 0.28], [0.68, 0.30], [0.64, 0.52], [0.44, 0.48]],
  ];

  const INTRO_DURATION_MS = 1750;
  let state = {
    pinFilter: "both", // donors | receivers | both
    selectedUserId: null,
    morph: 0, // 0 = globe, 1 = settled flat 2D locality map
    animating: false,
    introStartMs: 0,
    rafId: null,
    dashOffset: 0,
    users: [],
    batches: [],
    demands: [],
    zoneLabels: {},
    onNavigate: null,
    onSelectPin: null,
  };

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function getCanvasMetrics(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round(rect.width || canvas.clientWidth || 960));
    const h = Math.max(280, Math.round(rect.height || canvas.clientHeight || 540));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    return { w, h, dpr };
  }

  function getCorridorBox(w, h) {
    // Keep center map cleanly between left/right HUD cards on wide desktop viewports
    if (w >= 1120) {
      return {
        cx: w * 0.5,
        cy: h * 0.48,
        rx: w * 0.22,
        ry: h * 0.33,
      };
    }
    return {
      cx: w * 0.5,
      cy: h * 0.5,
      rx: w * 0.39,
      ry: h * 0.38,
    };
  }

  function projectZonePoint(nx, ny, box, morph) {
    // Morph smoothly from center globe radius outward to clean 2D locality plane
    const scale = lerp(0.28, 1.0, morph);
    return {
      x: box.cx + nx * box.rx * scale,
      y: box.cy + ny * box.ry * scale,
    };
  }

  function userMapPosition(user, indexInZone, totalInZone, box, morph) {
    const zCoord = ZONE_COORDS[user.zone] || ZONE_COORDS["main-campus"];
    const base = projectZonePoint(zCoord.x, zCoord.y, box, morph);
    if (totalInZone <= 1) return base;
    const angle = (indexInZone / totalInZone) * Math.PI * 2 + (user.role === "canteen" ? 0.25 : 1.8);
    const spread = Math.min(28, box.rx * 0.14);
    return {
      x: base.x + Math.cos(angle) * spread,
      y: base.y + Math.sin(angle) * (spread * 0.72),
    };
  }

  function drawScene(nowMs) {
    const canvas = document.getElementById("mapCanvas");
    const stage = document.getElementById("mapHubStage");
    if (!canvas || !stage) return;

    const { w, h, dpr } = getCanvasMetrics(canvas);
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const box = getCorridorBox(w, h);
    const m = state.morph;
    const globeFade = Math.max(0, 1 - m * 1.15);
    const mapAlpha = Math.min(1, Math.max(0, (m - 0.18) / 0.82));

    // Subtle canvas background dot grid (fades in with 2D locality plane)
    if (mapAlpha > 0.01) {
      ctx.save();
      ctx.fillStyle = `rgba(148, 163, 184, ${0.22 * mapAlpha})`;
      const step = 28;
      for (let gx = (box.cx % step); gx < w; gx += step) {
        for (let gy = (box.cy % step); gy < h; gy += step) {
          ctx.beginPath();
          ctx.arc(gx, gy, 1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 1. GLOBE LAYER (visible during 1.75s intro morph)
    if (globeFade > 0.01) {
      const rBase = Math.min(w, h) * 0.36;
      const radius = lerp(rBase, rBase * 1.9, m);
      const cx = w * 0.5;
      const cy = h * 0.5;
      const spin = (1 - m) * 0.38;

      ctx.save();
      ctx.globalAlpha = globeFade;

      // Soft ambient drop shadow under sphere
      ctx.beginPath();
      ctx.ellipse(cx, cy + radius * 0.92, radius * 0.72, radius * 0.14, 0, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(15, 23, 42, 0.08)";
      ctx.fill();

      // Clip to sphere
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();

      // Monochrome shaded sphere matching ui1.mp4 tone
      const grad = ctx.createRadialGradient(
        cx - radius * 0.32,
        cy - radius * 0.34,
        radius * 0.12,
        cx,
        cy,
        radius
      );
      grad.addColorStop(0, "#6B7280");
      grad.addColorStop(0.55, "#4B5563");
      grad.addColorStop(1, "#374151");
      ctx.fillStyle = grad;
      ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

      // Stylized relief continents
      ctx.fillStyle = "#F3F4F6";
      ctx.strokeStyle = "#E5E7EB";
      ctx.lineWidth = 1.2;
      CONTINENTS.forEach((poly) => {
        ctx.beginPath();
        poly.forEach(([px, py], idx) => {
          const sx = cx + (px + spin * 0.35) * radius * 0.95;
          const sy = cy + py * radius * 0.88;
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      });

      // Graticule arcs
      ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, Math.abs(radius * Math.cos(i * 0.45)), radius, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      for (let j = -2; j <= 2; j++) {
        const yOff = (j / 3) * radius;
        const halfW = Math.sqrt(Math.max(0, radius * radius - yOff * yOff));
        ctx.beginPath();
        ctx.moveTo(cx - halfW, cy + yOff);
        ctx.lineTo(cx + halfW, cy + yOff);
        ctx.stroke();
      }

      // Target campus focus reticle on globe
      const targetPt = { x: cx + radius * 0.24, y: cy + radius * 0.04 };
      ctx.beginPath();
      ctx.arc(targetPt.x, targetPt.y, 18 * (1 - m * 0.4), 0, Math.PI * 2);
      ctx.strokeStyle = "#10B981";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(targetPt.x, targetPt.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#10B981";
      ctx.fill();

      ctx.restore();
    }

    // 2. FLAT 2D LOCALITY GRID & RELAY ARCS
    if (mapAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = mapAlpha;

      // Subtle neighborhood zone bands (North / Central / South)
      const bandSpecs = [
        { label: "NORTH SECTOR · MOCK", ny: -0.68, tint: "rgba(16, 185, 129, 0.05)", border: "rgba(16, 185, 129, 0.18)" },
        { label: "CENTRAL SECTOR · MOCK", ny: -0.02, tint: "rgba(17, 24, 39, 0.03)", border: "rgba(156, 163, 175, 0.28)" },
        { label: "SOUTH SECTOR · MOCK", ny: 0.65, tint: "rgba(217, 119, 6, 0.05)", border: "rgba(217, 119, 6, 0.18)" },
      ];
      bandSpecs.forEach((b) => {
        const bandY = box.cy + b.ny * box.ry;
        const bandH = box.ry * 0.56;
        const x0 = box.cx - box.rx * 0.94;
        const bw = box.rx * 1.88;
        ctx.fillStyle = b.tint;
        ctx.strokeStyle = b.border;
        ctx.lineWidth = 1;
        roundRect(ctx, x0, bandY - bandH / 2, bw, bandH, 16);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#6B7280";
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.fillText(b.label, x0 + 12, bandY - bandH / 2 + 16);
      });

      // Hairline road connectors between zone centers
      const zIds = Object.keys(ZONE_COORDS);
      ctx.strokeStyle = "rgba(209, 213, 219, 0.85)";
      ctx.lineWidth = 1.25;
      const roadPairs = [
        ["hostel-block", "north-gate"], ["north-gate", "library-square"],
        ["market-road", "main-campus"], ["main-campus", "admin-block"],
        ["south-gate", "sports-complex"], ["sports-complex", "staff-quarters"],
        ["hostel-block", "market-road"], ["market-road", "south-gate"],
        ["north-gate", "main-campus"], ["main-campus", "sports-complex"],
        ["library-square", "admin-block"], ["admin-block", "staff-quarters"],
      ];
      roadPairs.forEach(([a, b]) => {
        const p1 = projectZonePoint(ZONE_COORDS[a].x, ZONE_COORDS[a].y, box, m);
        const p2 = projectZonePoint(ZONE_COORDS[b].x, ZONE_COORDS[b].y, box, m);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      });

      // Subtle zone nodes & names
      zIds.forEach((zid) => {
        const z = ZONE_COORDS[zid];
        const pt = projectZonePoint(z.x, z.y, box, m);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.strokeStyle = "#9CA3AF";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "#6B7280";
        ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = "center";
        ctx.fillText(z.name, pt.x, pt.y + 16);
      });

      // Animated relay arcs for claimed batches & open demands when pins are ready
      const positions = computeUserPositions(box, m);
      drawRelayArcs(ctx, positions);

      ctx.restore();
    }

    ctx.restore();
  }

  function roundRect(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function computeUserPositions(box, morph) {
    const byZone = new Map();
    const partners = state.users.filter((u) => u.role === "canteen" || u.role === "agency");
    partners.forEach((u) => {
      const z = u.zone || "main-campus";
      if (!byZone.has(z)) byZone.set(z, []);
      byZone.get(z).push(u);
    });
    const coords = new Map();
    byZone.forEach((list) => {
      list.forEach((u, idx) => {
        coords.set(u.id, userMapPosition(u, idx, list.length, box, morph));
      });
    });
    return coords;
  }

  function drawRelayArcs(ctx, positions) {
    state.batches.forEach((b) => {
      if (b.status === "claimed" && b.latest_claim?.agency_id) {
        const from = positions.get(b.canteen_id);
        const to = positions.get(b.latest_claim.agency_id);
        if (!from || !to) return;
        drawCurve(ctx, from, to, "#059669", [5, 5], 2);
      } else if (b.status === "available" && (b.urgency_level === "critical" || b.urgency_level === "warning")) {
        // Soft urgency pulse ring around donor
        const from = positions.get(b.canteen_id);
        if (!from) return;
        ctx.save();
        ctx.beginPath();
        ctx.arc(from.x, from.y, 24, 0, Math.PI * 2);
        ctx.strokeStyle = b.urgency_level === "critical" ? "rgba(225, 29, 72, 0.28)" : "rgba(217, 119, 6, 0.28)";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    });
  }

  function drawCurve(ctx, a, b, color, dash, width) {
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2 - Math.abs(a.x - b.x) * 0.22 - 18;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.lineDashOffset = -state.dashOffset;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(mx, my, b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  function syncPinDom() {
    const layer = document.getElementById("mapPinsLayer");
    const canvas = document.getElementById("mapCanvas");
    if (!layer || !canvas) return;

    const { w, h } = getCanvasMetrics(canvas);
    const box = getCorridorBox(w, h);
    const positions = computeUserPositions(box, state.morph);

    const visibleUsers = state.users.filter((u) => {
      if (state.pinFilter === "donors") return u.role === "canteen";
      if (state.pinFilter === "receivers") return u.role === "agency";
      return u.role === "canteen" || u.role === "agency";
    });

    layer.innerHTML = visibleUsers
      .map((u) => {
        const pt = positions.get(u.id);
        if (!pt) return "";
        const isDonor = u.role === "canteen";
        const myBatches = isDonor
          ? state.batches.filter((b) => b.canteen_id === u.id && (b.status === "available" || b.status === "claimed"))
          : state.batches.filter((b) => b.latest_claim?.agency_id === u.id && b.latest_claim?.status === "active");
        const urgent = myBatches.some((b) => b.urgency_level === "critical" || b.urgency_level === "warning");
        const count = isDonor
          ? myBatches.length
          : myBatches.length + state.demands.filter((d) => d.agency_id === u.id).length;
        const dotCls = isDonor
          ? `donor ${u.blocked ? "blocked" : urgent ? "urgent" : ""}`
          : `receiver ${!u.approved ? "pending" : ""}`;
        const selectedCls = state.selectedUserId === u.id ? "selected" : "";
        return `
          <button
            type="button"
            class="map-pin ${selectedCls}"
            style="left:${pt.x.toFixed(1)}px;top:${pt.y.toFixed(1)}px"
            data-map-user="${u.id}"
            title="${escapeHtml(u.name)} (${isDonor ? "Donor" : "Receiver"})"
          >
            <span class="pin-dot ${dotCls}">${isDonor ? "D" : "R"}</span>
            <span>${escapeHtml(u.name.split(" ").slice(0, 2).join(" "))}</span>
            ${count > 0 ? `<span class="pin-badge-num tabular-nums">${count}</span>` : ""}
          </button>
        `;
      })
      .join("");

    layer.querySelectorAll("[data-map-user]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = Number(btn.dataset.mapUser);
        state.selectedUserId = uid;
        syncPinDom();
        if (typeof state.onSelectPin === "function") {
          const user = state.users.find((x) => x.id === uid);
          state.onSelectPin(user || null);
        }
      });
    });
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function stepFrame(ts) {
    if (state.animating) {
      const elapsed = ts - state.introStartMs;
      const raw = Math.min(1, Math.max(0, elapsed / INTRO_DURATION_MS));
      state.morph = easeInOutCubic(raw);
      if (raw >= 1) {
        finishIntro();
      }
    }
    state.dashOffset = (ts * 0.018) % 100;
    drawScene(ts);
    const homeView = document.getElementById("homeView");
    if (homeView && homeView.classList.contains("active")) {
      state.rafId = window.requestAnimationFrame(stepFrame);
    } else {
      state.rafId = null;
    }
  }

  function startAnimationLoop() {
    if (state.rafId != null) window.cancelAnimationFrame(state.rafId);
    state.rafId = window.requestAnimationFrame(stepFrame);
  }

  function setIntroUi(isIntro) {
    const stage = document.getElementById("mapHubStage");
    const overlay = document.getElementById("mapIntroOverlay");
    if (stage) {
      stage.classList.toggle("is-intro", isIntro);
      stage.classList.toggle("is-settled", !isIntro);
    }
    if (overlay) {
      overlay.classList.toggle("hidden-intro", !isIntro);
    }
  }

  function finishIntro() {
    state.animating = false;
    state.morph = 1;
    setIntroUi(false);
    drawScene(performance.now());
    syncPinDom();
  }

  function startIntro(forceReplay = false) {
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion && !forceReplay) {
      finishIntro();
      startAnimationLoop();
      return;
    }
    state.morph = 0;
    state.animating = true;
    state.introStartMs = performance.now();
    setIntroUi(true);
    startAnimationLoop();
  }

  function init(options = {}) {
    state.onSelectPin = options.onSelectPin || null;
    state.onNavigate = options.onNavigate || null;

    document.getElementById("skipIntroBtn")?.addEventListener("click", finishIntro);
    document.getElementById("replayIntroBtn")?.addEventListener("click", () => startIntro(true));

    document.querySelectorAll("[data-pin-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.pinFilter = btn.dataset.pinFilter || "both";
        document.querySelectorAll("[data-pin-filter]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        syncPinDom();
      });
    });

    window.addEventListener("resize", () => {
      drawScene(performance.now());
      syncPinDom();
    });

    startIntro(false);
  }

  function updateData({ users, batches, demands }) {
    if (Array.isArray(users)) state.users = users;
    if (Array.isArray(batches)) state.batches = batches;
    if (Array.isArray(demands)) state.demands = demands;
    drawScene(performance.now());
    if (!state.animating) syncPinDom();
  }

  function ensureRunning() {
    if (state.morph >= 1) {
      setIntroUi(false);
      drawScene(performance.now());
      syncPinDom();
    }
    if (state.rafId == null) startAnimationLoop();
  }

  window.PlateRelayMap = {
    init,
    updateData,
    replayIntro: () => startIntro(true),
    skipIntro: finishIntro,
    ensureRunning,
    getPinFilter: () => state.pinFilter,
    zoneCoords: ZONE_COORDS,
  };
})();
