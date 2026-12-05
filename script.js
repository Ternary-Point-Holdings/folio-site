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

// Where invite requests are saved. This key is the public one that ships in the apps:
// it can add a request and nothing else.
const INVITES_URL = "https://emycdckaogipnoodkard.supabase.co";
const INVITES_KEY = "sb_publishable_VWn-cECu_mM-3wndIoKqWw_u0urNHdI";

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

  // The request is saved where only we can read it; invites are then sent by hand.
  const form = document.getElementById("invite-form");
  if (form) {
    const error = document.getElementById("invite-error");
    const send = document.getElementById("invite-send");
    const note = document.getElementById("invite-email-note");
    const NOTE = note.textContent;
    function fail(text) { error.textContent = text; error.hidden = false; }

    // TestFlight sends to the Apple ID's address, which is often not the everyday one.
    form.addEventListener("change", () => {
      note.textContent = form.device.value === "ipad" ? "Use your Apple ID email: iPad invites are sent to it." : NOTE;
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      error.hidden = true;
      const email = form.email.value.trim(), device = form.device.value, studies = form.studies.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { fail("That does not look like an email address."); form.email.focus(); return; }
      if (!device) { fail("Choose which tablet you have."); return; }
      const finish = () => {
        document.getElementById("invite-sent-to").textContent = email;
        form.hidden = true; document.getElementById("invite-done").hidden = false;
      };
      if (form.website.value) { finish(); return; } // filled only by programs that fill everything
      send.disabled = true; send.textContent = "Sending…";
      fetch(INVITES_URL + "/rest/v1/invite_requests", {
        method: "POST",
        headers: { apikey: INVITES_KEY, Authorization: "Bearer " + INVITES_KEY, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ email: email, device: device, studies: studies || null }),
      }).then((reply) => {
        // 409 means this address already asked: to them that is the same good news.
        if (reply.ok || reply.status === 409) { finish(); return; }
        throw new Error("HTTP " + reply.status);
      }).catch(() => {
        fail("That did not send. Check your connection and try again.");
      }).finally(() => { send.disabled = false; send.textContent = "Request an invite"; });
    });
  }

  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const owl = document.getElementById("owl");

  /* The page in the hero ----------------------------------------------
     Working is written a line at a time, the owl checks it, the student
     fixes the slip. Each part of the drawing says at which beat it appears. */
  const demo = document.getElementById("demo");
  if (demo && !still.matches) {
    const sheet = demo.closest(".sheet");
    const check = document.getElementById("demo-check");
    const LETTER_MS = 70;

    // Written lines appear a letter at a time, so they look written and not faded in.
    demo.querySelectorAll("text.w").forEach((line) => {
      const letters = Array.from(line.textContent);
      line.textContent = "";
      letters.forEach((ch, i) => {
        const span = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
        span.textContent = ch;
        span.style.transitionDelay = i * LETTER_MS + "ms";
        line.appendChild(span);
      });
    });

    const parts = Array.from(demo.querySelectorAll("[data-at]"));
    // How long each beat lasts: 1-4 the student writes, 5 the owl marks, 6 it nudges,
    // 7 the student fixes the slip, 8 the tick, then a pause on the finished page.
    const LASTS = [500, 1300, 1300, 1000, 1900, 1100, 2600, 1500, 5000];
    let beat = 0;

    function show() {
      parts.forEach((el) => el.classList.toggle("on", +el.dataset.at <= beat));
      if (owl) owl.classList.toggle("cheer", beat >= 8);
    }
    function step() {
      if (beat === 8) { // start again on a clean page
        sheet.classList.add("clearing");
        setTimeout(() => {
          beat = 0; show();
          void demo.getBoundingClientRect(); // let the empty page land before lines write again
          sheet.classList.remove("clearing");
          setTimeout(step, LASTS[0]);
        }, 450);
        return;
      }
      beat += 1; show();
      // The Check button is pressed once the fourth line is down, just before the marks.
      if (beat === 4 && check) {
        setTimeout(() => check.classList.add("busy"), 1100);
        setTimeout(() => check.classList.remove("busy"), 2300);
      }
      setTimeout(step, LASTS[beat]);
    }
    document.documentElement.classList.add("live");
    show();
    setTimeout(step, LASTS[0]);
  }

  /* Try it ------------------------------------------------------------
     A page with a slip in it. The visitor has it checked, climbs the help
     ladder and writes their own last line. Replies are set ones: nothing
     is read or sent, so the visitor says what they wrote. */
  const tryPage = document.getElementById("try-page");
  if (tryPage) {
    const $ = (id) => document.getElementById(id);
    const say = $("try-say"), check = $("try-check"), ladder = $("try-ladder"), chips = $("try-chips");
    const zone = $("try-zone"), hint = $("try-hint"), rub = $("try-clear"), reset = $("try-reset"), canvas = $("try-ink");
    const pen = canvas.getContext("2d");
    const FIRST = say.textContent;
    const SAID = {
      checked: "The second line is right. Look at the number I circled, then write your own last line underneath.",
      wrong: "You added 4. To undo + 4, take 4 away from both sides.",
      like: "One like it: y + 5 = 9, so y = 9 − 5 = 4.",
      early: "Write your own try first. Then I will show you the next step.",
      next: "The next step: x = 7 − 4. You finish it.",
      wrote: "On a tablet I read your handwriting. Here, tell me what you wrote.",
      right: "That’s it: x = 3. And you found it yourself.",
      again: "Not yet. What is 7 take away 4? Rub it out and try again.",
    };
    let strokes = [], line = null, asked = 0, done = false;

    function mark(name, on) { tryPage.querySelectorAll('[data-mark="' + name + '"]').forEach((m) => m.classList.toggle("on", on)); }

    // Ink is kept as fractions of the box, so it survives the page changing size.
    function draw() {
      const box = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(box.width * dpr)) { canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr); }
      pen.setTransform(dpr, 0, 0, dpr, 0, 0);
      pen.clearRect(0, 0, box.width, box.height);
      pen.lineWidth = Math.max(2.4, box.width / 150); pen.lineCap = "round"; pen.lineJoin = "round"; pen.strokeStyle = "#1B1B1F";
      strokes.forEach((s) => {
        pen.beginPath();
        s.forEach((p, i) => {
          const x = p[0] * box.width, y = p[1] * box.height;
          if (i === 0) { pen.moveTo(x, y); pen.lineTo(x + 0.01, y); return; }
          const q = s[i - 1], mx = (q[0] + p[0]) / 2 * box.width, my = (q[1] + p[1]) / 2 * box.height;
          pen.quadraticCurveTo(q[0] * box.width, q[1] * box.height, mx, my);
        });
        pen.stroke();
      });
    }
    function at(e) {
      const box = canvas.getBoundingClientRect();
      return [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    }
    canvas.addEventListener("pointerdown", (e) => {
      if (done) return;
      canvas.setPointerCapture(e.pointerId);
      line = [at(e)]; strokes.push(line);
      hint.hidden = true; clearTimeout(asked);
      draw(); e.preventDefault();
    });
    canvas.addEventListener("pointermove", (e) => { if (line) { line.push(at(e)); draw(); } });
    function lift() {
      if (!line) return;
      line = null; rub.hidden = false;
      clearTimeout(asked);
      asked = setTimeout(() => { say.textContent = SAID.wrote; ladder.hidden = true; chips.hidden = false; }, 1100);
    }
    canvas.addEventListener("pointerup", lift);
    canvas.addEventListener("pointercancel", lift);
    window.addEventListener("resize", () => { if (!zone.hidden) draw(); });

    function wipe() { strokes = []; line = null; clearTimeout(asked); rub.hidden = true; hint.hidden = false; chips.hidden = true; draw(); }
    rub.addEventListener("click", () => { wipe(); ladder.hidden = false; say.textContent = SAID.checked; });

    check.classList.add("wave");
    check.addEventListener("click", () => {
      check.disabled = true; check.classList.remove("wave");
      mark("check", true);
      setTimeout(() => { say.textContent = SAID.checked; ladder.hidden = false; zone.hidden = false; reset.hidden = false; draw(); }, 900);
    });
    ladder.addEventListener("click", (e) => {
      const ask = e.target.closest("[data-ask]"); if (!ask) return;
      const what = ask.dataset.ask;
      say.textContent = what === "next" ? (strokes.length ? SAID.next : SAID.early) : SAID[what];
    });
    chips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-wrote]"); if (!chip) return;
      chips.hidden = true;
      if (chip.dataset.wrote === "3") {
        done = true; rub.hidden = true; mark("done", true); say.textContent = SAID.right;
        zone.style.borderColor = "transparent";
      } else { say.textContent = SAID.again; ladder.hidden = false; }
    });
    reset.addEventListener("click", () => {
      done = false; wipe(); mark("check", false); mark("done", false);
      zone.hidden = true; zone.style.borderColor = ""; ladder.hidden = true; reset.hidden = true;
      check.disabled = false; check.classList.add("wave"); say.textContent = FIRST;
    });
  }

  /* The owl ---------------------------------------------------------- */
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
