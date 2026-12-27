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

  /* Live impact data: every number comes from the API (no demo figures) */
  var ngoCount = document.querySelector("[data-ngo-count]");
  var ngoChip = document.querySelector("[data-ngo-chip]");
  var canteenCount = document.querySelector("[data-canteen-count]");
  var canteenChip = document.querySelector("[data-canteen-chip]");
  var liveChips = document.querySelectorAll("[data-live-chip]");
  var status = document.querySelector("[data-live-status]");
  var statNames = ["available", "claimed", "collected", "expired", "cancelled", "missed"];

  function format(value) {
    return new Intl.NumberFormat().format(value);
  }

  function setAll(selector, text) {
    document.querySelectorAll(selector).forEach(function (el) {
      el.textContent = text;
    });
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
        function countRole(role) {
          return users.filter(function (user) {
            return user.role === role && user.approved && !user.blocked;
          }).length;
        }
        if (ngoCount) ngoCount.textContent = format(countRole("agency"));
        if (canteenCount) canteenCount.textContent = format(countRole("canteen"));
        if (ngoChip) ngoChip.textContent = "Live";
        if (canteenChip) canteenChip.textContent = "Live";
        liveSources += 1;
      } else {
        if (ngoChip) ngoChip.textContent = "Unavailable";
        if (canteenChip) canteenChip.textContent = "Unavailable";
      }

      if (statsResult.status === "fulfilled") {
        var stats = statsResult.value || {};
        var counts = stats.listings || {};
        statNames.forEach(function (name) {
          var value = name === "missed" ? stats.missed_claims : counts[name];
          setAll("[data-stat-" + name + "]", format(value || 0));
        });
        liveChips.forEach(function (chip) {
          chip.textContent = "Live";
        });
        liveSources += 1;
      } else {
        liveChips.forEach(function (chip) {
          chip.textContent = "Unavailable";
        });
      }

      if (status) {
        status.textContent =
          liveSources === 2
            ? "Live from the PlateRelay database"
            : liveSources === 1
              ? "Some live numbers are unavailable right now"
              : "Live numbers are unavailable right now";
      }
    });
  }

  loadImpact().catch(function () {
    if (status) status.textContent = "Live numbers are unavailable right now";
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