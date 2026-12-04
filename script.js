/* ------------------------------------------------------------------
   The two values to change. Everything else follows from them.

   PRODUCT_NAME  The app's name, shown everywhere on the page.
   INVITE_URL    Where "Request an invite" goes. Leave "" while invites
                 are handled by hand: the buttons then open a small panel
                 saying so. Set it to a form link ("https://...") or an
                 email address ("someone@example.com" or "mailto:...").
   ------------------------------------------------------------------ */
const PRODUCT_NAME = "Folio";
const INVITE_URL = "";

(function () {
  "use strict";

  const DEFAULT_NAME = "Folio"; // the name written into index.html as a fallback

  /* Name ------------------------------------------------------------- */
  document.querySelectorAll("[data-name]").forEach((el) => { el.textContent = PRODUCT_NAME; });
  if (PRODUCT_NAME !== DEFAULT_NAME) {
    document.title = document.title.split(DEFAULT_NAME).join(PRODUCT_NAME);
    document.querySelectorAll('meta[name="description"], meta[property^="og:"]').forEach((m) => {
      m.setAttribute("content", m.getAttribute("content").split(DEFAULT_NAME).join(PRODUCT_NAME));
    });
  }

  /* Invites ---------------------------------------------------------- */
  const target = (() => {
    const v = INVITE_URL.trim();
    if (!v) return "";
    if (/^mailto:/i.test(v) || /^https?:\/\//i.test(v)) return v;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      return "mailto:" + v + "?subject=" + encodeURIComponent(PRODUCT_NAME + " beta invite");
    }
    return v;
  })();

  const panel = document.getElementById("invite");

  document.querySelectorAll("[data-invite]").forEach((link) => {
    if (target) {
      link.setAttribute("href", target);
      if (/^https?:/i.test(target)) { link.setAttribute("target", "_blank"); link.setAttribute("rel", "noopener"); }
      return;
    }
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", (e) => {
      if (!panel || typeof panel.showModal !== "function") return; // falls back to the #invite anchor
      e.preventDefault();
      panel.showModal();
    });
  });

  if (panel) {
    // Click on the dimmed backdrop closes the panel.
    panel.addEventListener("click", (e) => { if (e.target === panel) panel.close(); });
  }

  /* The owl ---------------------------------------------------------- */
  const owl = document.getElementById("owl");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (!owl) return;

  // A slow, slightly irregular blink.
  let blinkTimer = 0;
  function blink() {
    owl.classList.add("blink");
    setTimeout(() => owl.classList.remove("blink"), 140);
  }
  function scheduleBlink() {
    clearTimeout(blinkTimer);
    if (still.matches) return;
    blinkTimer = setTimeout(() => {
      blink();
      if (Math.random() < 0.2) setTimeout(blink, 260); // now and then a double blink
      scheduleBlink();
    }, 3200 + Math.random() * 3600);
  }
  scheduleBlink();

  // Eyes that follow the pointer, a little.
  const pupils = Array.from(owl.querySelectorAll(".eye")).map((eye) => ({
    cx: +eye.dataset.cx, cy: +eye.dataset.cy, el: eye.querySelector(".pupil"),
  }));
  const REACH = 4.5; // in the drawing's own units
  let px = 0, py = 0, queued = false;

  function look() {
    queued = false;
    const box = owl.getBoundingClientRect();
    if (!box.width) return;
    const scale = box.width / 220; // matches the viewBox width
    pupils.forEach((p) => {
      const ex = box.left + p.cx * scale, ey = box.top + p.cy * scale;
      const dx = px - ex, dy = py - ey;
      const dist = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, dist / 260) * REACH;
      p.el.style.transform = "translate(" + (dx / dist) * k + "px," + (dy / dist) * k + "px)";
    });
  }
  function onMove(e) {
    px = e.clientX; py = e.clientY;
    if (!queued) { queued = true; requestAnimationFrame(look); }
  }
  function rest() { pupils.forEach((p) => { p.el.style.transform = ""; }); }

  function setMotion() {
    if (still.matches) {
      window.removeEventListener("pointermove", onMove);
      clearTimeout(blinkTimer);
      rest();
    } else {
      window.addEventListener("pointermove", onMove, { passive: true });
      scheduleBlink();
    }
  }
  setMotion();
  if (still.addEventListener) still.addEventListener("change", setMotion);
  document.addEventListener("mouseleave", rest);
})();
