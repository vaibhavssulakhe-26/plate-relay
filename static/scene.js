/*
 * PlateRelay homepage: interactive 3D scroll scene (Three.js from a pinned CDN build).
 *
 * A small canteen courtyard at golden hour. Scrolling the #story section moves the camera
 * through five beats: food ready -> posted -> claimed -> handed over -> open the app.
 *
 * Everything is procedural (no downloaded models, only tiny canvas-generated textures).
 * Performance: pixel ratio capped, a low tier for software rendering, adaptive downgrade,
 * rendering paused off screen / in background tabs. Falls back to the static layout when
 * WebGL is missing, the CDN fails, or the user prefers reduced motion.
 *
 * Debug: ?scene-steps=N renders only build steps 1..N (see STEPS), ?scene-quality=low
 * forces the low tier.
 */

const STEPS = {
  MODELING: 1, // procedural geometry
  PBR: 2, // physically based materials
  GOLDEN_HOUR: 3, // low warm sun + shadows
  GI: 4, // hemisphere light + environment (image-based) light
  CONTACT_AO: 5, // soft contact shadows under objects
  IMPERFECTIONS: 6, // roughness / bump variation
  FRESNEL: 7, // glossy glass, paint, water reflecting the environment at grazing angles
  FOLIAGE: 8, // instanced canopies and grass
  WIND: 9, // vertex-shader sway for foliage and awning
  FOG: 10, // aerial perspective
  VOLUMETRIC: 11, // cheap light shafts + dust motes
};

const params = new URLSearchParams(window.location.search);
const LEVEL = Math.max(1, Math.min(11, parseInt(params.get("scene-steps") || "11", 10) || 11));
const on = (step) => LEVEL >= step;

const section = document.querySelector("[data-story]");
const canvas = document.querySelector("[data-story-canvas]");
const progressBar = document.querySelector("[data-story-progress]");
const stepEls = section ? Array.from(section.querySelectorAll(".story-step")) : [];

function staticFallback(reason) {
  if (section) {
    section.classList.remove("story--3d");
    section.dataset.sceneMode = "static";
    section.dataset.sceneReason = reason;
  }
}

function webglAvailable() {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") || c.getContext("webgl"));
  } catch (_e) {
    return false;
  }
}

function softwareRenderer(gl) {
  try {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return /swiftshader|llvmpipe|software|basic render|softpipe|mesa offscreen/i.test(String(name));
  } catch (_e) {
    return false;
  }
}

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

if (!section || !canvas) {
  // Nothing to do on pages without the story section.
} else if (reducedMotion.matches) {
  staticFallback("reduced-motion");
} else if (!webglAvailable()) {
  staticFallback("no-webgl");
} else {
  // Download Three.js only when the story is about to be seen.
  const startWhenNear = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        startWhenNear.disconnect();
        import("three")
          .then((THREE) => start(THREE))
          .catch((err) => {
            console.warn("[PlateRelay scene] falling back to static layout:", err);
            staticFallback("load-failed");
          });
      }
    },
    { rootMargin: "800px 0px" }
  );
  startWhenNear.observe(section);
}

/* ------------------------------------------------------------------------ */

function start(THREE) {
  const smoothstep = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---------- renderer & quality tier ---------- */
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: window.devicePixelRatio < 2,
      powerPreference: "low-power",
      alpha: false,
    });
  } catch (err) {
    console.warn("[PlateRelay scene] WebGL renderer failed:", err);
    staticFallback("renderer-failed");
    return;
  }
  const gl = renderer.getContext();
  const lowTier = params.get("scene-quality") === "low" || softwareRenderer(gl) ||
    (navigator.hardwareConcurrency || 8) <= 2;
  let pixelRatioCap = lowTier ? 0.75 : 1.5;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  const useShadows = on(STEPS.GOLDEN_HOUR) && !lowTier;
  renderer.shadowMap.enabled = useShadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  section.classList.add("story--3d");
  section.dataset.sceneMode = "3d";
  section.dataset.sceneTier = lowTier ? "low" : "normal";

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
  const clock = new THREE.Clock();
  const wind = { value: 0 }; // shared uniform for every swaying shader

  /* ---------- small procedural textures (canvas, <=256px) ---------- */
  function canvasTexture(size, draw, { repeat = 1, color = true } = {}) {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    draw(c.getContext("2d"), size);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    if (color) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  // Deterministic value noise so the scene looks the same on every load.
  let seed = 1337;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  function noiseTexture(size, base, spread, repeat = 1, blobs = 900) {
    return canvasTexture(size, (ctx, s) => {
      ctx.fillStyle = `rgb(${base},${base},${base})`;
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < blobs; i++) {
        const v = Math.round(base + (rand() - 0.5) * spread);
        ctx.fillStyle = `rgba(${v},${v},${v},${0.18 + rand() * 0.3})`;
        const r = 1 + rand() * (s / 28);
        ctx.beginPath();
        ctx.arc(rand() * s, rand() * s, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }, { repeat, color: false });
  }

  const textures = {};
  if (on(STEPS.IMPERFECTIONS)) {
    textures.paving = canvasTexture(256, (ctx, s) => {
      ctx.fillStyle = "#b9a184"; // grout
      ctx.fillRect(0, 0, s, s);
      const n = 8;
      const t = s / n;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const off = y % 2 ? t / 2 : 0;
          const shade = 204 + Math.round((rand() - 0.5) * 20);
          ctx.fillStyle = `rgb(${shade},${shade - 16},${shade - 34})`;
          ctx.fillRect(x * t + off, y * t, t - 3, t - 3);
          ctx.fillRect(x * t + off - s, y * t, t - 3, t - 3);
        }
      }
      for (let i = 0; i < 500; i++) {
        ctx.fillStyle = `rgba(60,40,25,${rand() * 0.12})`;
        ctx.fillRect(rand() * s, rand() * s, 1 + rand() * 3, 1 + rand() * 3);
      }
    }, { repeat: 6 });
    textures.pavingRough = noiseTexture(128, 190, 90, 3);
    textures.plasterBump = noiseTexture(128, 128, 120, 4, 1400);
    textures.plasterRough = noiseTexture(128, 215, 60, 4);
    textures.wood = canvasTexture(128, (ctx, s) => {
      ctx.fillStyle = "#8a5a36";
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 60; i++) {
        ctx.strokeStyle = `rgba(${rand() < 0.5 ? "60,35,20" : "170,120,80"},${0.15 + rand() * 0.25})`;
        ctx.lineWidth = 1 + rand() * 2;
        const y = rand() * s;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(s * 0.3, y + (rand() - 0.5) * 8, s * 0.7, y + (rand() - 0.5) * 8, s, y);
        ctx.stroke();
      }
    });
    textures.brushed = canvasTexture(128, (ctx, s) => {
      ctx.fillStyle = "rgb(150,150,150)";
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 400; i++) {
        const v = 110 + Math.round(rand() * 90);
        ctx.fillStyle = `rgba(${v},${v},${v},0.5)`;
        ctx.fillRect(0, rand() * s, s, 1);
      }
    }, { color: false });
    textures.grass = noiseTexture(128, 120, 110, 6, 1600);
  }

  function labelTexture(lines, { w = 512, h = 256, bg = "rgb(12,16,26)", accent = "#ffb454" } = {}) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    const r = 36;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.arcTo(w, 0, w, h, r);
    ctx.arcTo(w, h, 0, h, r);
    ctx.arcTo(0, h, 0, 0, r);
    ctx.arcTo(0, 0, w, 0, r);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 14, h);
    lines.forEach((line, i) => {
      ctx.fillStyle = i === 0 ? accent : "#f6eddc";
      ctx.font = `${i === 0 ? 700 : 500} ${i === 0 ? 34 : 40}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(line, 44, 70 + i * 62);
    });
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /* ---------- materials (step-aware) ---------- */
  const materialCache = [];
  function mat({ color, roughness = 0.8, metalness = 0, map, roughnessMap, bumpMap, bumpScale = 0.02,
    physical = null, side, transparent, opacity } = {}) {
    let m;
    if (!on(STEPS.PBR)) {
      m = new THREE.MeshLambertMaterial({ color });
    } else if (physical && on(STEPS.FRESNEL)) {
      m = new THREE.MeshPhysicalMaterial({ color, roughness, metalness, ...physical });
    } else {
      m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
    }
    if (on(STEPS.IMPERFECTIONS) && on(STEPS.PBR)) {
      if (map) m.map = map;
      if (roughnessMap) m.roughnessMap = roughnessMap;
      if (bumpMap) {
        m.bumpMap = bumpMap;
        m.bumpScale = bumpScale;
      }
    }
    if (side) m.side = side;
    if (transparent) {
      m.transparent = true;
      m.opacity = opacity ?? 1;
    }
    materialCache.push(m);
    return m;
  }

  const M = {
    plaster: mat({ color: 0xe9d3b0, roughness: 0.92, roughnessMap: textures.plasterRough, bumpMap: textures.plasterBump, bumpScale: 0.03 }),
    plasterDark: mat({ color: 0xb98a63, roughness: 0.9, bumpMap: textures.plasterBump, bumpScale: 0.02 }),
    roof: mat({ color: 0x7a3b2a, roughness: 0.75, bumpMap: textures.plasterBump, bumpScale: 0.015 }),
    paving: mat({ color: on(STEPS.IMPERFECTIONS) ? 0xffffff : 0xc9b08f, roughness: 0.85, map: textures.paving, roughnessMap: textures.pavingRough }),
    grass: mat({ color: 0x5f7a37, roughness: 0.95, bumpMap: textures.grass, bumpScale: 0.04 }),
    wood: mat({ color: on(STEPS.IMPERFECTIONS) ? 0xffffff : 0x8a5a36, roughness: 0.7, map: textures.wood }),
    trunk: mat({ color: 0x5a3d2b, roughness: 0.95, bumpMap: textures.plasterBump, bumpScale: 0.05 }),
    steel: mat({ color: 0xd9dde2, roughness: 0.32, metalness: 1, roughnessMap: textures.brushed,
      physical: { clearcoat: 0.2, clearcoatRoughness: 0.3 } }),
    glass: mat({ color: 0x223040, roughness: 0.06, metalness: 0,
      physical: { ior: 1.5, specularIntensity: 1, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.4 } }),
    vanPaint: mat({ color: 0xf2efe8, roughness: 0.35, metalness: 0.1,
      physical: { clearcoat: 1, clearcoatRoughness: 0.12 } }),
    vanAccent: mat({ color: 0xff6b4a, roughness: 0.4, physical: { clearcoat: 1, clearcoatRoughness: 0.15 } }),
    tyre: mat({ color: 0x1b1b1d, roughness: 0.9 }),
    water: mat({ color: 0x1f3b4a, roughness: 0.04, metalness: 0,
      physical: { ior: 1.33, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6 } }),
    stone: mat({ color: 0xbfae96, roughness: 0.9, bumpMap: textures.plasterBump, bumpScale: 0.03 }),
    crate: mat({ color: on(STEPS.IMPERFECTIONS) ? 0xf0dcc0 : 0xc8a174, roughness: 0.8, map: textures.wood }),
    rice: mat({ color: 0xf4ecd6, roughness: 0.9 }),
    curry: mat({ color: 0xd98a2b, roughness: 0.6 }),
    greens: mat({ color: 0x6e9a3c, roughness: 0.7 }),
    dal: mat({ color: 0xe7b84a, roughness: 0.55 }),
    awningA: mat({ color: 0xff6b4a, roughness: 0.85, side: THREE.DoubleSide }),
    awningB: mat({ color: 0xf6eddc, roughness: 0.85, side: THREE.DoubleSide }),
    person: mat({ color: 0x2f4a6b, roughness: 0.8 }),
    personB: mat({ color: 0x7a5a2b, roughness: 0.8 }),
    skin: mat({ color: 0xc58c62, roughness: 0.7 }),
    leaf: mat({ color: 0x5b7f34, roughness: 0.85 }),
    leafWarm: mat({ color: 0x7c8a35, roughness: 0.85 }),
    blade: mat({ color: 0x6f8c3a, roughness: 0.9, side: THREE.DoubleSide }),
    planter: mat({ color: 0x9a5b3f, roughness: 0.85 }),
  };

  function mesh(geometry, material, x = 0, y = 0, z = 0, parent = scene) {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = useShadows;
    m.receiveShadow = useShadows;
    parent.add(m);
    return m;
  }
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);

  /* ---------- STEP 1: procedural modeling ---------- */
  // Ground: paved courtyard in a lawn.
  const lawn = mesh(new THREE.PlaneGeometry(80, 80), M.grass, 0, -0.01, 0);
  lawn.rotation.x = -Math.PI / 2;
  lawn.castShadow = false;
  const court = mesh(new THREE.PlaneGeometry(18, 14), M.paving, 1, 0, 0);
  court.rotation.x = -Math.PI / 2;
  court.castShadow = false;
  // kerb around the courtyard
  [[1, -7.05, 18.2, 0.2], [1, 7.05, 18.2, 0.2]].forEach(([x, z, w, d]) => mesh(box(w, 0.12, d), M.stone, x, 0.06, z));
  [[-8.05, 0], [10.05, 0]].forEach(([x, z]) => mesh(box(0.2, 0.12, 14.2), M.stone, x, 0.06, z));

  // Canteen building.
  const canteen = new THREE.Group();
  scene.add(canteen);
  canteen.position.set(0, 0, -5.2);
  mesh(box(10, 3.4, 4), M.plaster, 0, 1.7, 0, canteen);
  mesh(box(10.8, 0.22, 4.8), M.roof, 0, 3.5, 0.2, canteen);
  mesh(box(10.2, 0.35, 0.12), M.plasterDark, 0, 0.17, 2.02, canteen); // plinth
  // serving window opening (dark inset) and glazing beside it
  mesh(box(4.4, 1.3, 0.1), M.plasterDark, 0, 1.75, 2.0, canteen);
  const hatch = mesh(box(4.1, 1.05, 0.06), mat({ color: 0x2a1c14, roughness: 0.9 }), 0, 1.72, 2.06, canteen);
  hatch.receiveShadow = true;
  [-3.6, 3.6].forEach((x) => {
    mesh(box(1.5, 1.4, 0.06), M.glass, x, 1.9, 2.04, canteen);
    mesh(box(1.62, 0.08, 0.1), M.plasterDark, x, 1.16, 2.06, canteen);
  });
  mesh(box(1.0, 2.1, 0.08), M.wood, 4.55, 1.05, 2.04, canteen); // door
  // sign
  const signTex = labelTexture(["CANTEEN", "Surplus → PlateRelay"], { w: 512, h: 160, bg: "#3b2a22", accent: "#ffb454" });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.8), new THREE.MeshBasicMaterial({ map: signTex, toneMapped: false }));
  sign.position.set(0, 2.95, 2.08);
  canteen.add(sign);

  // Striped awning over the serving window (segments so it can flutter in the wind).
  const awning = new THREE.Group();
  awning.position.set(0, 2.62, 2.05);
  canteen.add(awning);
  const awningSegs = [];
  for (let i = 0; i < 10; i++) {
    const seg = mesh(new THREE.PlaneGeometry(0.5, 1.2, 1, 4), i % 2 ? M.awningB : M.awningA, -2.25 + i * 0.5, 0, 0.5, awning);
    seg.rotation.x = -Math.PI / 2 + 0.45;
    awningSegs.push(seg);
  }

  // Counter with food trays in front of the hatch.
  const counter = new THREE.Group();
  counter.position.set(0, 0, -2.75);
  scene.add(counter);
  mesh(box(4.6, 0.95, 0.8), M.wood, 0, 0.475, 0, counter);
  mesh(box(4.8, 0.06, 0.95), M.steel, 0, 0.98, 0, counter);
  const trayFoods = [M.rice, M.curry, M.greens, M.dal];
  trayFoods.forEach((food, i) => {
    const x = -1.65 + i * 1.1;
    mesh(new THREE.CylinderGeometry(0.42, 0.38, 0.14, 28), M.steel, x, 1.08, 0, counter);
    const heap = mesh(new THREE.SphereGeometry(0.36, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), food, x, 1.12, 0, counter);
    heap.scale.y = 0.38;
  });

  // Crates that travel to the van during the handover.
  const crates = [];
  for (let i = 0; i < 3; i++) {
    const c = new THREE.Group();
    mesh(box(0.62, 0.36, 0.42), M.crate, 0, 0.18, 0, c);
    for (let k = 0; k < 3; k++) {
      const dish = mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 14), M.steel, -0.2 + k * 0.2, 0.39, 0, c);
      dish.castShadow = false;
    }
    scene.add(c);
    crates.push(c);
  }
  const crateHome = [new THREE.Vector3(2.85, 0, -2.6), new THREE.Vector3(3.55, 0, -2.6), new THREE.Vector3(3.2, 0.36, -2.6)];
  crates.forEach((c, i) => c.position.copy(crateHome[i]));

  // People: canteen staff behind the counter, agency volunteer by the van.
  function person(material, x, z, rotY) {
    const p = new THREE.Group();
    mesh(new THREE.CapsuleGeometry(0.22, 0.85, 4, 10), material, 0, 0.75, 0, p);
    mesh(new THREE.SphereGeometry(0.16, 16, 12), M.skin, 0, 1.48, 0, p);
    p.position.set(x, 0, z);
    p.rotation.y = rotY;
    scene.add(p);
    return p;
  }
  const staff = person(M.person, -0.6, -3.55, 0);
  const volunteer = person(M.personB, 0, 0, 0);

  // Delivery van (drives in when the food is claimed).
  const van = new THREE.Group();
  scene.add(van);
  mesh(box(2.6, 1.5, 1.5), M.vanPaint, -0.35, 1.15, 0, van); // cargo box
  mesh(box(1.1, 1.05, 1.45), M.vanPaint, 1.45, 0.92, 0, van); // cab
  mesh(box(0.06, 0.55, 1.2), M.glass, 2.01, 1.18, 0, van); // windscreen
  [-0.74, 0.74].forEach((z) => mesh(box(0.7, 0.45, 0.04), M.glass, 1.5, 1.2, z, van));
  mesh(box(2.62, 0.16, 1.52), M.vanAccent, -0.35, 0.72, 0, van); // stripe
  const vanLogo = new THREE.Mesh(
    new THREE.PlaneGeometry(1.5, 0.55),
    new THREE.MeshBasicMaterial({ map: labelTexture(["PlateRelay", "Food rescue"], { w: 512, h: 190, bg: "rgba(255,255,255,0)", accent: "#e8553a" }), transparent: true, toneMapped: false })
  );
  vanLogo.position.set(-0.35, 1.28, 0.761);
  van.add(vanLogo);
  const wheels = [];
  [[-1.1, 0.78], [-1.1, -0.78], [1.35, 0.78], [1.35, -0.78]].forEach(([x, z]) => {
    const w = mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.26, 20), M.tyre, x, 0.36, z, van);
    w.rotation.x = Math.PI / 2;
    wheels.push(w);
  });
  // The van reverses in from the right so its rear doors face the counter.
  const vanStart = new THREE.Vector3(19, 0, -0.4);
  const vanParked = new THREE.Vector3(7.0, 0, -1.6);
  van.position.copy(vanStart);

  // Courtyard furniture: benches, planters, fountain.
  function bench(x, z, rot) {
    const b = new THREE.Group();
    mesh(box(1.8, 0.08, 0.45), M.wood, 0, 0.46, 0, b);
    mesh(box(1.8, 0.4, 0.06), M.wood, 0, 0.72, -0.2, b);
    [-0.75, 0.75].forEach((lx) => mesh(box(0.08, 0.46, 0.4), M.steel, lx, 0.23, 0, b));
    b.position.set(x, 0, z);
    b.rotation.y = rot;
    scene.add(b);
  }
  bench(-5.5, 2.5, Math.PI / 2);
  bench(-5.5, -0.5, Math.PI / 2);
  [[-7, -6], [9, -6], [-7, 6], [9, 6]].forEach(([x, z]) => mesh(box(1.1, 0.6, 1.1), M.planter, x, 0.3, z));
  const fountain = new THREE.Group();
  fountain.position.set(-2.2, 0, 3.4);
  scene.add(fountain);
  mesh(new THREE.CylinderGeometry(1.25, 1.35, 0.45, 40, 1, true), M.stone, 0, 0.225, 0, fountain);
  mesh(new THREE.TorusGeometry(1.3, 0.09, 8, 40), M.stone, 0, 0.45, 0, fountain).rotation.x = Math.PI / 2;
  const water = mesh(new THREE.CircleGeometry(1.22, 40), M.water, 0, 0.36, 0, fountain);
  water.rotation.x = -Math.PI / 2;
  water.castShadow = false;
  mesh(new THREE.CylinderGeometry(0.12, 0.18, 0.9, 12), M.stone, 0, 0.6, 0, fountain);

  // Trees: trunks always; canopies are instanced foliage (step 8).
  const treeSpots = [[-7.5, -3], [-8.5, 4.5], [11, -3.5], [11.5, 4], [-3.5, -9], [6.5, -9.5], [14, -8]];
  treeSpots.forEach(([x, z], i) => {
    const h = 2.4 + (i % 3) * 0.5;
    mesh(new THREE.CylinderGeometry(0.12, 0.2, h, 10), M.trunk, x, h / 2, z);
  });

  // Floating listing card (the "posted" / "claimed" / "handed over" status).
  const cardStates = [
    labelTexture(["POSTED", "Veg biryani · 20 plates", "Pickup by 9:30 PM"]),
    labelTexture(["CLAIMED", "Helping Hands NGO", "Pickup code: 4821"], { accent: "#7fd18b" }),
    labelTexture(["HANDED OVER ✓", "Code confirmed", "Receipt recorded"], { accent: "#7fd18b" }),
  ];
  // Drawn on top of everything (depthTest off) so scenery never cuts through the text.
  const cardMat = new THREE.MeshBasicMaterial({ map: cardStates[0], transparent: true, opacity: 0, toneMapped: false, depthWrite: false, depthTest: false, fog: false });
  const card = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.95), cardMat);
  card.position.set(1.5, 2.35, -2.2);
  card.renderOrder = 10;
  scene.add(card);
  let cardIndex = 0;

  /* ---------- lighting ---------- */
  const sunDir = new THREE.Vector3(-0.78, 0.36, 0.52).normalize(); // low, from the front-left
  let sun;
  if (on(STEPS.GOLDEN_HOUR)) {
    sun = new THREE.DirectionalLight(0xffb06a, 3.2);
    sun.position.copy(sunDir).multiplyScalar(30);
    sun.target.position.set(1, 0, -1);
    scene.add(sun.target);
    if (useShadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      const s = sun.shadow.camera;
      s.left = -16; s.right = 16; s.top = 12; s.bottom = -12; s.near = 5; s.far = 70;
      sun.shadow.bias = -0.0006;
      sun.shadow.normalBias = 0.03;
      sun.shadow.radius = 4;
    }
    scene.add(sun);
  } else {
    scene.add(new THREE.AmbientLight(0xffffff, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(4, 12, 6);
    scene.add(key);
  }
  if (on(STEPS.GOLDEN_HOUR) && !on(STEPS.GI)) {
    scene.add(new THREE.AmbientLight(0xffe1c0, 0.35));
  }

  // Sky dome (gradient + sun glow); also the source of the environment light.
  const skyUniforms = {
    sunDir: { value: sunDir },
    top: { value: new THREE.Color(0x5d7fae) },
    horizon: { value: new THREE.Color(0xf7b36b) },
    below: { value: new THREE.Color(0xc58358) },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(90, 32, 16),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 sunDir, top, horizon, below; varying vec3 vDir;
        void main(){
          float h = vDir.y;
          vec3 col = h > 0.0 ? mix(horizon, top, pow(clamp(h,0.0,1.0), 0.55)) : mix(horizon, below, clamp(-h*4.0,0.0,1.0));
          float s = max(dot(normalize(vDir), normalize(sunDir)), 0.0);
          col += vec3(1.0,0.72,0.42) * pow(s, 18.0) * 0.6 + vec3(1.0,0.9,0.7) * pow(s, 900.0) * 3.0;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    })
  );
  scene.add(sky);
  scene.background = new THREE.Color(0xf0a868);

  if (on(STEPS.GI)) {
    scene.add(new THREE.HemisphereLight(0xffd2a0, 0x4a3a28, 0.75));
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(sky.clone());
    const envRT = pmrem.fromScene(envScene, 0.02);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.55;
    pmrem.dispose();
  }

  /* ---------- STEP 5: soft contact shadows (cheap AO) ---------- */
  const blobTex = canvasTexture(64, (ctx, s) => {
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(0,0,0,0.55)");
    g.addColorStop(0.55, "rgba(0,0,0,0.22)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  }, { color: false });
  const blobMat = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  function contactShadow(w, d, x, z, parent = scene, opacity = 1) {
    if (!on(STEPS.CONTACT_AO)) return null;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), opacity === 1 ? blobMat : blobMat.clone());
    if (opacity !== 1) m.material.opacity = opacity;
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.012, z);
    m.renderOrder = 1;
    parent.add(m);
    return m;
  }
  contactShadow(11.5, 2.2, 0, -3.1); // building foot
  contactShadow(5.6, 1.7, 0, -2.75); // counter
  contactShadow(3.6, 2.2, -0.2, 0, van); // van (moves with it)
  crates.forEach((c) => contactShadow(0.95, 0.75, 0, 0, c, 0.9));
  [staff, volunteer].forEach((p) => contactShadow(0.8, 0.8, 0, 0, p));
  treeSpots.forEach(([x, z]) => contactShadow(2.2, 2.2, x, z, scene, 0.8));
  contactShadow(3.2, 3.2, -2.2, 3.4);
  contactShadow(1.0, 2.4, -5.5, 2.5);
  contactShadow(1.0, 2.4, -5.5, -0.5);

  /* ---------- STEP 8/9: instanced foliage with wind ---------- */
  function addWind(material, { strength = 0.06, heightFactor = 1.0, blade = false } = {}) {
    if (!on(STEPS.WIND)) return;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uWind = wind;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uWind;")
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          #ifdef USE_INSTANCING
            vec3 ip = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
          #else
            vec3 ip = vec3(0.0);
          #endif
          float phase = uWind * 1.6 + ip.x * 0.55 + ip.z * 0.35;
          float gust = 0.6 + 0.4 * sin(uWind * 0.37 + ip.x * 0.1);
          float h = ${blade ? "max(position.y, 0.0)" : "ip.y"} * ${heightFactor.toFixed(2)};
          transformed.x += sin(phase) * ${strength.toFixed(3)} * h * gust;
          transformed.z += cos(phase * 0.8) * ${(strength * 0.6).toFixed(3)} * h * gust;`
        );
    };
    material.customProgramCacheKey = () => `wind-${strength}-${heightFactor}-${blade}`;
  }

  let grassMesh = null;
  if (on(STEPS.FOLIAGE)) {
    // Canopies: clusters of low-poly blobs per tree, all in two InstancedMeshes.
    const blobGeo = new THREE.IcosahedronGeometry(0.55, 1);
    const perTree = lowTier ? 9 : 16;
    const count = treeSpots.length * perTree;
    const canopyA = new THREE.InstancedMesh(blobGeo, M.leaf, Math.ceil(count / 2));
    const canopyB = new THREE.InstancedMesh(blobGeo, M.leafWarm, Math.floor(count / 2));
    addWind(M.leaf, { strength: 0.018, heightFactor: 1 });
    addWind(M.leafWarm, { strength: 0.018, heightFactor: 1 });
    const dummy = new THREE.Object3D();
    let ia = 0;
    let ib = 0;
    treeSpots.forEach(([x, z], t) => {
      const h = 2.4 + (t % 3) * 0.5;
      for (let k = 0; k < perTree; k++) {
        const a = rand() * Math.PI * 2;
        const r = 0.2 + rand() * 1.0;
        dummy.position.set(x + Math.cos(a) * r, h + 0.2 + rand() * 1.3, z + Math.sin(a) * r);
        const s = 0.7 + rand() * 0.75;
        dummy.scale.set(s, s * (0.8 + rand() * 0.3), s);
        dummy.rotation.set(rand() * 3, rand() * 3, rand() * 3);
        dummy.updateMatrix();
        if (k % 2 === 0 && ia < canopyA.count) canopyA.setMatrixAt(ia++, dummy.matrix);
        else if (ib < canopyB.count) canopyB.setMatrixAt(ib++, dummy.matrix);
        else canopyA.setMatrixAt(ia++, dummy.matrix);
      }
    });
    [canopyA, canopyB].forEach((m) => {
      m.castShadow = useShadows;
      m.receiveShadow = useShadows;
      m.instanceMatrix.needsUpdate = true;
      scene.add(m);
    });

    // Grass tufts on the lawn outside the paving.
    const bladeGeo = new THREE.ConeGeometry(0.05, 0.42, 3, 1, true);
    bladeGeo.translate(0, 0.21, 0);
    addWind(M.blade, { strength: 0.32, heightFactor: 1, blade: true });
    const grassCount = lowTier ? 700 : 2200;
    grassMesh = new THREE.InstancedMesh(bladeGeo, M.blade, grassCount);
    let placed = 0;
    let guard = 0;
    while (placed < grassCount && guard++ < grassCount * 6) {
      const x = (rand() - 0.5) * 44 + 1;
      const z = (rand() - 0.5) * 34;
      const inCourt = x > -8.3 && x < 10.3 && z > -7.3 && z < 7.3;
      const underBuilding = x > -5.5 && x < 5.5 && z < -3;
      if (inCourt || underBuilding) continue;
      dummy.position.set(x, 0, z);
      const s = 0.6 + rand() * 0.9;
      dummy.scale.set(s, s * (0.7 + rand() * 0.8), s);
      dummy.rotation.set((rand() - 0.5) * 0.4, rand() * Math.PI, (rand() - 0.5) * 0.4);
      dummy.updateMatrix();
      grassMesh.setMatrixAt(placed++, dummy.matrix);
    }
    grassMesh.count = placed;
    grassMesh.receiveShadow = useShadows;
    grassMesh.instanceMatrix.needsUpdate = true;
    scene.add(grassMesh);
  }

  /* ---------- STEP 10: aerial perspective ---------- */
  if (on(STEPS.FOG)) {
    scene.fog = new THREE.Fog(0xeaa66c, 11, 46);
  }

  /* ---------- STEP 11: cheap volumetric light ---------- */
  const shafts = [];
  let dust = null;
  if (on(STEPS.VOLUMETRIC) && !lowTier) {
    const shaftTex = canvasTexture(64, (ctx, s) => {
      const g = ctx.createLinearGradient(0, 0, 0, s);
      g.addColorStop(0, "rgba(255,214,150,0)");
      g.addColorStop(0.25, "rgba(255,214,150,0.9)");
      g.addColorStop(1, "rgba(255,214,150,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
      const h = ctx.createLinearGradient(0, 0, s, 0);
      h.addColorStop(0, "rgba(0,0,0,1)");
      h.addColorStop(0.5, "rgba(0,0,0,0)");
      h.addColorStop(1, "rgba(0,0,0,1)");
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = h;
      ctx.fillRect(0, 0, s, s);
    });
    const shaftMat = new THREE.MeshBasicMaterial({
      map: shaftTex, transparent: true, opacity: 0.11, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, toneMapped: false,
    });
    // Shafts fall along the sun direction through gaps between the trees.
    const along = sunDir.clone();
    [[-4.5, 1.2, 1.0], [-1.5, -1.5, 1.4], [2.5, 2.4, 0.8], [5.5, -0.5, 1.2]].forEach(([x, z, w], i) => {
      const g = new THREE.Group();
      for (let k = 0; k < 2; k++) {
        const p = new THREE.Mesh(new THREE.PlaneGeometry(w, 16), shaftMat.clone());
        p.rotation.y = k * Math.PI / 2;
        g.add(p);
      }
      g.position.set(x, 0, z).addScaledVector(along, 8);
      g.lookAt(g.position.clone().add(along));
      g.rotateX(Math.PI / 2);
      g.userData.phase = i * 1.7;
      scene.add(g);
      shafts.push(g);
    });
    // Dust motes drifting in the warm light.
    const n = 160;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (rand() - 0.5) * 12 + 1; // inside the courtyard, away from the camera path
      pos[i * 3 + 1] = rand() * 3.2 + 0.6;
      pos[i * 3 + 2] = -4.2 + rand() * 4.6;
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    dust = new THREE.Points(dg, new THREE.PointsMaterial({
      color: 0xffcf8a, size: 0.028, transparent: true, opacity: 0.35, fog: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    scene.add(dust);
  }

  /* ---------- camera path driven by scroll ---------- */
  const keys = [
    // Subjects sit right of centre so the step cards (left) never cover them.
    { pos: [1.0, 2.15, 1.9], look: [-1.1, 1.1, -2.75] }, // 0 food ready
    { pos: [-0.9, 2.55, 2.9], look: [-1.3, 2.0, -2.3] }, // 1 posted
    { pos: [-1.0, 4.3, 9.8], look: [2.5, 1.0, -1.6] }, // 2 claimed (van arriving)
    { pos: [1.4, 2.5, 4.3], look: [3.4, 0.9, -2.3] }, // 3 handed over
    { pos: [-11, 10, 14.5], look: [-1.2, 0.4, -1.8] }, // 4 open the app (aerial)
  ].map((k) => ({ pos: new THREE.Vector3(...k.pos), look: new THREE.Vector3(...k.look) }));
  // On portrait screens the step card sits at the bottom, not the left: re-centre the
  // subject and pull the camera back a little.
  const portraitShift = [1.6, 2.4, 1.6, 2.0, 1.8];

  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  let targetS = 0;
  let s = 0;

  function readScroll() {
    const vh = window.innerHeight;
    const centre = vh * 0.5;
    const centres = stepEls.map((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2;
    });
    // piecewise-linear position of the viewport centre between step centres
    let value = 0;
    if (centre <= centres[0]) value = 0;
    else if (centre >= centres[centres.length - 1]) value = centres.length - 1;
    else {
      for (let i = 0; i < centres.length - 1; i++) {
        if (centre >= centres[i] && centre <= centres[i + 1]) {
          value = i + (centre - centres[i]) / (centres[i + 1] - centres[i]);
          break;
        }
      }
    }
    targetS = value;
  }

  function applyState(dt) {
    // ease towards the scroll target
    s += (targetS - s) * (1 - Math.exp(-dt * 3.2));
    pointer.x += (pointer.tx - pointer.x) * (1 - Math.exp(-dt * 2.5));
    pointer.y += (pointer.ty - pointer.y) * (1 - Math.exp(-dt * 2.5));

    const i = Math.min(keys.length - 2, Math.floor(s));
    const f = smoothstep(0, 1, s - i);
    camPos.lerpVectors(keys[i].pos, keys[i + 1].pos, f);
    camLook.lerpVectors(keys[i].look, keys[i + 1].look, f);
    if (camera.aspect < 0.9) {
      camLook.x += lerp(portraitShift[i], portraitShift[i + 1], f);
      camPos.x += lerp(portraitShift[i], portraitShift[i + 1], f) * 0.6;
      camPos.sub(camLook).multiplyScalar(1.3).add(camLook);
    }
    camPos.x += pointer.x * 0.35;
    camPos.y += pointer.y * -0.2;
    camera.position.copy(camPos);
    camera.lookAt(camLook);

    // listing card: appears when posted, changes on claim and handover, fades for the finale
    const cardVis = smoothstep(0.45, 0.95, s) * (1 - smoothstep(3.55, 3.95, s));
    cardMat.opacity = cardVis;
    card.visible = cardVis > 0.01;
    const idx = s < 1.6 ? 0 : s < 2.6 ? 1 : 2;
    if (idx !== cardIndex) {
      cardIndex = idx;
      cardMat.map = cardStates[idx];
      cardMat.needsUpdate = true;
    }
    card.position.y = 2.35 + Math.sin(clock.elapsedTime * 1.4) * 0.03;
    card.quaternion.copy(camera.quaternion); // always face the camera

    // van drives in after the claim
    const drive = smoothstep(1.3, 2.2, s);
    van.position.lerpVectors(vanStart, vanParked, drive);
    wheels.forEach((w) => { w.rotation.y = drive * 22; });

    // volunteer walks from the van to the counter, then the crates move into the van
    const walk = smoothstep(2.15, 2.55, s);
    volunteer.position.set(lerp(vanParked.x - 2.0, 4.1, walk), 0, lerp(vanParked.z + 1.1, -1.9, walk));
    volunteer.rotation.y = lerp(-Math.PI / 2, Math.PI, walk);
    volunteer.visible = drive > 0.98;
    const hand = smoothstep(2.45, 3.0, s);
    const vanRear = new THREE.Vector3(vanParked.x - 1.75, 0.55, vanParked.z);
    crates.forEach((c, k) => {
      const t = smoothstep(k * 0.18, 0.64 + k * 0.18, hand);
      const target = vanRear.clone().add(new THREE.Vector3(0, k === 2 ? 0.36 : 0, k === 1 ? 0.45 : k === 2 ? 0.2 : -0.05));
      c.position.lerpVectors(crateHome[k], target, t);
      c.position.y += Math.sin(t * Math.PI) * 0.6;
    });
  }

  function animateEnvironment(time) {
    wind.value = time;
    if (on(STEPS.WIND)) {
      awningSegs.forEach((seg, k) => {
        seg.rotation.x = -Math.PI / 2 + 0.45 + Math.sin(time * 2.1 + k * 0.6) * 0.035;
      });
    }
    shafts.forEach((g) => {
      const o = 0.085 + Math.sin(time * 0.5 + g.userData.phase) * 0.03;
      g.children.forEach((p) => { p.material.opacity = o; });
    });
    if (dust) {
      dust.rotation.y = time * 0.02;
      dust.position.y = Math.sin(time * 0.3) * 0.15;
    }
  }

  /* ---------- sizing, visibility, adaptive quality ---------- */
  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w < 640 ? 55 : 42;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  resize();

  let inView = true;
  let running = false;
  let rafId = 0;
  const io = new IntersectionObserver((entries) => {
    inView = entries.some((e) => e.isIntersecting);
    if (inView) startLoop();
  });
  io.observe(section);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) startLoop();
  });

  window.addEventListener("scroll", readScroll, { passive: true });
  window.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    pointer.tx = e.clientX / window.innerWidth - 0.5;
    pointer.ty = e.clientY / window.innerHeight - 0.5;
  }, { passive: true });

  reducedMotion.addEventListener?.("change", (e) => {
    if (e.matches) teardown("reduced-motion");
  });
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    teardown("context-lost");
  });

  // Adaptive quality: if frames are slow, drop resolution, then shadows and light shafts.
  // Stalls (tab switches, long tasks) are ignored, the first frames (shader compile) are
  // skipped, and two slow windows in a row are needed before each downgrade.
  let frameTimes = [];
  let downgrades = 0;
  let slowWindows = 0;
  let warmup = 45;
  function adapt(rawDt) {
    if (warmup > 0) { warmup -= 1; return; }
    if (rawDt > 0.25) return;
    frameTimes.push(rawDt);
    if (frameTimes.length < 90) return;
    const sorted = frameTimes.slice().sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    frameTimes = [];
    slowWindows = median > 1 / 30 ? slowWindows + 1 : 0;
    if (slowWindows >= 2 && downgrades < 3) {
      slowWindows = 0;
      downgrades += 1;
      if (downgrades === 1) pixelRatioCap = Math.max(0.6, pixelRatioCap * 0.7);
      if (downgrades === 2) {
        renderer.shadowMap.enabled = false;
        materialCache.forEach((m) => { m.needsUpdate = true; });
      }
      if (downgrades === 3) shafts.forEach((g) => { g.visible = false; });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap));
      resize();
      section.dataset.sceneDowngrades = String(downgrades);
    }
  }

  let activeStep = -1;
  function updateDom() {
    const nearest = Math.round(targetS);
    if (nearest !== activeStep) {
      activeStep = nearest;
      stepEls.forEach((el, k) => el.classList.toggle("is-active", k === nearest));
    }
    if (progressBar) progressBar.style.width = `${(s / (keys.length - 1)) * 100}%`;
  }

  let last = performance.now();
  let frames = 0;
  function frame(now) {
    if (!inView || document.hidden) {
      running = false; // paused off screen or in a background tab
      return;
    }
    const rawDt = (now - last) / 1000;
    const dt = Math.min(0.1, rawDt);
    last = now;
    const time = clock.getElapsedTime();
    animateEnvironment(time);
    applyState(dt);
    updateDom();
    renderer.render(scene, camera);
    frames += 1;
    adapt(rawDt);
    rafId = requestAnimationFrame(frame);
  }
  function startLoop() {
    if (running || !inView || document.hidden) return;
    running = true;
    last = performance.now();
    rafId = requestAnimationFrame(frame);
  }

  function teardown(reason) {
    cancelAnimationFrame(rafId);
    running = false;
    inView = false;
    io.disconnect();
    staticFallback(reason);
  }

  readScroll();
  s = targetS;
  startLoop();
  window.__plateRelayScene = {
    level: LEVEL, lowTier, renderer,
    get step() { return s; },
    get frames() { return frames; },
    get running() { return running; },
    get pixelRatio() { return renderer.getPixelRatio(); },
  };
}
