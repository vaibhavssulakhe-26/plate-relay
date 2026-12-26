(function () {
  "use strict";

  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* Sticky header shadow */
  var header = document.querySelector("[data-header]");
  function onScroll() {
    if (header) header.classList.toggle("is-scrolled", window.scrollY > 8);
  }
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  /* Mobile navigation */
  var toggle = document.querySelector("[data-nav-toggle]");
  var nav = document.getElementById("primary-nav");

  function setNav(open) {
    if (!toggle || !nav) return;
    toggle.setAttribute("aria-expanded", String(open));
    nav.classList.toggle("is-open", open);
  }

  if (toggle && nav) {
    toggle.addEventListener("click", function () {
      setNav(toggle.getAttribute("aria-expanded") !== "true");
    });
    nav.addEventListener("click", function (event) {
      if (event.target.closest("a")) setNav(false);
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") setNav(false);
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 900) setNav(false);
    });
  }

  /* Scroll reveals (with a hard fallback so content is never stranded) */
  var revealItems = document.querySelectorAll("[data-reveal]");
  if ("IntersectionObserver" in window && !reduceMotion) {
    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );
    revealItems.forEach(function (el) {
      observer.observe(el);
    });
  } else {
    revealItems.forEach(function (el) {
      el.classList.add("is-visible");
    });
  }

  /* Live impact data: verified NGOs + platform snapshot */
  var ngoCount = document.querySelector("[data-ngo-count]");
  var ngoChip = document.querySelector("[data-ngo-chip]");
  var status = document.querySelector("[data-live-status]");
  var statEls = {
    available: document.querySelector("[data-stat-available]"),
    claimed: document.querySelector("[data-stat-claimed]"),
    collected: document.querySelector("[data-stat-collected]"),
    missed: document.querySelector("[data-stat-missed]")
  };

  function format(value) {
    return new Intl.NumberFormat().format(value);
  }

  function loadJson(url) {
    return fetch(url, { headers: { Accept: "application/json" } }).then(function (response) {
      if (!response.ok) throw new Error(url + " returned " + response.status);
      return response.json();
    });
  }

  function loadImpact() {
    return Promise.allSettled([loadJson("/api/users"), loadJson("/api/stats")]).then(function (results) {
      var usersResult = results[0];
      var statsResult = results[1];
      var liveSources = 0;

      if (usersResult.status === "fulfilled") {
        var users = Array.isArray(usersResult.value) ? usersResult.value : [];
        var ngos = users.filter(function (user) {
          return user.role === "agency" && user.approved && !user.blocked;
        }).length;
        if (ngoCount) ngoCount.textContent = format(ngos);
        if (ngoChip) ngoChip.textContent = "Live";
        liveSources += 1;
      } else if (ngoChip) {
        ngoChip.textContent = "Live unavailable";
      }

      if (statsResult.status === "fulfilled") {
        var stats = statsResult.value || {};
        var counts = stats.listings || {};
        if (statEls.available) statEls.available.textContent = format(counts.available || 0);
        if (statEls.claimed) statEls.claimed.textContent = format(counts.claimed || 0);
        if (statEls.collected) statEls.collected.textContent = format(counts.collected || 0);
        if (statEls.missed) statEls.missed.textContent = format(stats.missed_claims || 0);
        liveSources += 1;
      }

      if (status) {
        status.textContent =
          liveSources === 2
            ? "Live from /api/users and /api/stats"
            : liveSources === 1
              ? "Partial live data — one endpoint unavailable"
              : "Live data unavailable — demo figures remain labelled";
      }
    });
  }

  loadImpact().catch(function () {
    if (status) {
      status.textContent = "Live data unavailable — demo figures remain labelled";
    }
  });

  /* Subtle scene parallax (pointer devices; touch is ignored) */
  var scene = document.getElementById("scene");
  if (scene && !reduceMotion) {
    var frame = null;
    var px = 0;
    var py = 0;

    function applyParallax() {
      scene.style.setProperty("--px", px.toFixed(4));
      scene.style.setProperty("--py", py.toFixed(4));
      frame = null;
    }

    scene.addEventListener(
      "pointermove",
      function (event) {
        if (event.pointerType === "touch") return;
        var rect = scene.getBoundingClientRect();
        px = (event.clientX - rect.left) / rect.width - 0.5;
        py = (event.clientY - rect.top) / rect.height - 0.5;
        if (frame === null) frame = window.requestAnimationFrame(applyParallax);
      },
      { passive: true }
    );

    function resetParallax() {
      px = 0;
      py = 0;
      if (frame === null) frame = window.requestAnimationFrame(applyParallax);
    }

    scene.addEventListener("pointerleave", resetParallax);
  }

  /* Footer year */
  var year = document.querySelector("[data-year]");
  if (year) year.textContent = String(new Date().getFullYear());
})();