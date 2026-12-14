// Signs this browser in to the self-hosted Sync server without a code.
//   1. "#link=lnk_..." in the address (an admin magic link), or
//   2. GET /v1/auth/access: the worker reads the Cloudflare Access identity and returns a one-time token.
// Then it drives the app's own local API (the same calls Settings → Sync makes): setup, signin, verify,
// unlock (the server keeps the key, so no password), mark first-run setup done, sync.
// Loaded as a same-origin script, so the app's CSP (script-src 'self') allows it.
(function () {
  "use strict";
  var KEY = "etude.autolink";
  var server = location.origin;

  // Take a magic-link token out of the address right away, before anything else can read or log it.
  var linkToken = null;
  var m = /(?:^|[#&])link=(lnk_[a-f0-9]+)/.exec(location.hash);
  if (m) {
    linkToken = m[1];
    var rest = location.hash.replace(/(?:^|[#&])link=lnk_[a-f0-9]+/, "").replace(/^#&?/, "");
    history.replaceState(history.state, "", location.pathname + location.search + (rest ? "#" + rest : ""));
  }

  function waitForCore(ms) {
    return new Promise(function (resolve, reject) {
      var t0 = Date.now();
      (function poll() {
        if (typeof window.__etudeTransport === "function") return resolve(window.__etudeTransport);
        if (Date.now() - t0 > ms) return reject(new Error("core not ready"));
        setTimeout(poll, 100);
      })();
    });
  }

  function api(transport, method, path, body) {
    return transport(new URL(path, location.origin).href, {
      method: method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.text().then(function (t) {
        var d = t ? JSON.parse(t) : null;
        if (!r.ok) throw new Error((d && (d.error && (d.error.message || d.error))) || r.statusText);
        return d;
      });
    });
  }

  function getToken() {
    if (linkToken) return Promise.resolve({ token: linkToken, email: null });
    return fetch("/v1/auth/access", { credentials: "include", cache: "no-store" }).then(function (r) {
      return r.ok ? r.json() : null;
    }).catch(function () { return null; });
  }

  // The notice: a large pill near the top that covers nothing on the screen. place() puts it in the first free band
  // from the top down (under the header, above the card on the study screen): no text, control, card frame, image or
  // panel with its own background under it. It is fixed, so the page itself doesn't move. Colours, radius and font come from the app's theme tokens (web/src/index.css),
  // with fallbacks in case the theme hasn't loaded yet. It slides in, then pulses calmly while signing in; with
  // prefers-reduced-motion nothing moves and a fixed ring keeps it prominent. It takes no focus and no pointer events
  // and has no key handlers, so 1-4 and Enter keep going to the study screen.
  var CSS =
    "#etude-autolink{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 4px);visibility:hidden;transform:translateX(-50%);z-index:2147483647;" +
    "box-sizing:border-box;max-width:calc(100vw - 24px);width:max-content;display:flex;align-items:center;gap:10px;" +
    "padding:9px 18px;border-radius:999px;font:600 16px/1.25 var(--font-sans,system-ui,sans-serif);" +
    "background:var(--card,#262626);color:var(--card-foreground,#f5f5f5);border:2px solid var(--etude-autolink-c);" +
    "box-shadow:0 0 0 0 var(--etude-autolink-ring),0 6px 24px rgba(0,0,0,.35);pointer-events:none;user-select:none;" +
    "--etude-autolink-c:var(--primary,#7db0b3);--etude-autolink-ring:color-mix(in oklab,var(--etude-autolink-c) 45%,transparent);" +
    "animation:etude-autolink-in .45s cubic-bezier(.2,.9,.3,1.2) both,etude-autolink-pulse 1.8s ease-in-out .45s infinite;transition:opacity .4s}" +
    "#etude-autolink[data-state=ok]{--etude-autolink-c:var(--success,#4ade80);animation:etude-autolink-in .45s cubic-bezier(.2,.9,.3,1.2) both}" +
    "#etude-autolink[data-state=error]{--etude-autolink-c:var(--danger,#f87171);white-space:normal;animation:etude-autolink-in .45s cubic-bezier(.2,.9,.3,1.2) both}" +
    "#etude-autolink .etude-autolink-dot{flex:none;width:18px;height:18px;border-radius:50%;box-sizing:border-box;" +
    "border:3px solid var(--etude-autolink-c);border-right-color:transparent;animation:etude-autolink-spin .9s linear infinite}" +
    "#etude-autolink:not([data-state=busy]) .etude-autolink-dot{border-right-color:var(--etude-autolink-c);background:var(--etude-autolink-c);animation:none}" +
    "@media (min-width:640px){#etude-autolink{font-size:18px;padding:11px 26px;gap:12px}#etude-autolink .etude-autolink-dot{width:20px;height:20px}}" +
    "@keyframes etude-autolink-in{from{opacity:0;transform:translate(-50%,-140%)}to{opacity:1;transform:translate(-50%,0)}}" +
    "@keyframes etude-autolink-pulse{0%,100%{box-shadow:0 0 0 0 var(--etude-autolink-ring),0 6px 24px rgba(0,0,0,.35);transform:translateX(-50%) scale(1)}" +
    "50%{box-shadow:0 0 0 8px transparent,0 6px 24px rgba(0,0,0,.35);transform:translateX(-50%) scale(1.04)}}" +
    "@keyframes etude-autolink-spin{to{rotate:360deg}}" +
    "@media (prefers-reduced-motion:reduce){#etude-autolink,#etude-autolink[data-state],#etude-autolink .etude-autolink-dot{animation:none;transition:none}" +
    "#etude-autolink{box-shadow:0 0 0 4px var(--etude-autolink-ring),0 6px 24px rgba(0,0,0,.35)}}";

  // Things the notice must not cover: text (its own line boxes), controls, frames and media, and boxes with their own
  // background, border or shadow (cards, toolbars, panels). Something that fills most of the screen counts only when it
  // floats (a dialog or sheet); otherwise it is the page or screen container itself.
  var SOLID = "a,button,input,select,textarea,iframe,img,svg,video,canvas,[role=button],[role=tab],[role=link],[tabindex]";
  function obstacles(band) {
    var out = [], vw = innerWidth, vh = innerHeight, all = document.body.getElementsByTagName("*");
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (e.id === "etude-autolink" || e.id === "etude-autolink-style" || e.closest("#etude-autolink")) continue;
      var r = e.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.right <= band.left || r.left >= band.right || r.bottom <= 0 || r.top >= vh) continue;
      var cs = getComputedStyle(e);
      if (cs.visibility === "hidden" || cs.display === "contents" || +cs.opacity === 0) continue;
      for (var c = e.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3 && /\S/.test(c.nodeValue)) {
          var rg = document.createRange(); rg.selectNodeContents(c);
          var rs = rg.getClientRects();
          for (var k = 0; k < rs.length; k++) out.push({ r: rs[k], w: 1 });
        }
      }
      var small = r.width * r.height < 0.6 * vw * vh || cs.position === "fixed" || cs.position === "sticky";
      if (!small) continue;
      if (e.matches(SOLID)) { out.push({ r: r, w: 4 }); continue; }
      if ((cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") || cs.backgroundImage !== "none" ||
        parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0 || cs.boxShadow !== "none") out.push({ r: r, w: 1 });
    }
    return out;
  }
  // First free band from the top down. When a screen has none, the band that covers least, weighing controls heaviest.
  function place(el) {
    try {
      var h = el.offsetHeight, w = el.offsetWidth, vh = innerHeight, gap = 8, y, i, r;
      var band = { left: (innerWidth - w) / 2 - gap, right: (innerWidth + w) / 2 + gap };
      var obs = obstacles(band), top = null;
      for (y = 4; y + h <= vh - 4; y += 2) {
        var hit = null;
        for (i = 0; i < obs.length; i++) {
          r = obs[i].r;
          if (r.right > band.left && r.left < band.right && r.bottom > y - gap && r.top < y + h + gap) { hit = r; break; }
        }
        if (!hit) { top = y; break; }
        y = Math.max(y, Math.ceil(hit.bottom + gap) - 2);
      }
      if (top === null) {
        var best = Infinity;
        for (y = 4; y + h <= vh - 4; y += 4) {
          var cost = 0;
          for (i = 0; i < obs.length; i++) {
            r = obs[i].r;
            var ow = Math.min(r.right, band.right) - Math.max(r.left, band.left), oh = Math.min(r.bottom, y + h) - Math.max(r.top, y);
            if (ow > 0 && oh > 0) cost += ow * oh * obs[i].w;
          }
          if (cost < best) { best = cost; top = y; }
        }
      }
      el.style.top = (top === null ? 4 : top) + "px";
      el.style.visibility = "visible";
    } catch (e) { el.style.visibility = "visible"; }
  }
  // The place is decided when the notice shows (and three more times right after, while the screen still renders), and
  // again only when the route, the viewport, an open dialog or the number of buttons changes (the study screen swaps
  // "Show answer" for the rating buttons without changing the route). Not on scrolling or other content changes, so it
  // doesn't jump while someone reads, and the scan doesn't run all the time. After a change it settles three more ticks,
  // since new controls slide in.
  var placing = 0, placed = null, seen = "", settle = 0, buttons = document.getElementsByTagName("button");
  function placeKey() {
    return location.pathname + location.search + "|" + innerWidth + "x" + innerHeight + "|" + !!document.querySelector("[role=dialog]") + "|" + buttons.length;
  }
  function keepPlaced(el) {
    placed = el; seen = placeKey(); settle = 3;
    place(el);
    if (placing) return;
    placing = setInterval(function () {
      if (!placed || !placed.isConnected) { clearInterval(placing); placing = 0; placed = null; return; }
      var k = placeKey();
      if (k !== seen) { seen = k; settle = 3; place(placed); } else if (settle-- > 0) place(placed);
    }, 300);
  }

  function banner(text, ok) {
    try {
      if (!document.getElementById("etude-autolink-style")) {
        var st = document.createElement("style");
        st.id = "etude-autolink-style";
        st.textContent = CSS;
        document.head.appendChild(st);
      }
      var el = document.getElementById("etude-autolink");
      if (!el) {
        el = document.createElement("div");
        el.id = "etude-autolink";
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        var dot = document.createElement("span");
        dot.className = "etude-autolink-dot";
        dot.setAttribute("aria-hidden", "true");
        el.appendChild(dot);
        el.appendChild(document.createElement("span"));
        document.body.appendChild(el);
      }
      el.setAttribute("data-state", ok === false ? "error" : ok ? "ok" : "busy");
      el.lastChild.textContent = text;
      el.style.opacity = "1";
      keepPlaced(el);
      if (ok !== undefined) setTimeout(function () { el.style.opacity = "0"; setTimeout(function () { el.remove(); }, 500); }, 3500);
    } catch (e) {}
  }

  // AI grading through this server's proxy (/v1/ai). The provider key stays in the worker; the app only
  // gets a placeholder key, since the proxy identifies the person by their Cloudflare Access sign-in.
  function setupAi(transport) {
    return fetch("/v1/server", { credentials: "include", cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (s) {
      if (!s || !s.ai) return null;
      var provider = { kind: "openai-chat", url: location.origin + "/v1/ai/chat/completions", model: s.ai.model || "server", apiKeyEnv: "SELFHOST_AI_KEY", vision: false, timeoutMs: 90000, temperature: 0.3 };
      return api(transport, "POST", "/api/settings/key", { name: "SELFHOST_AI_KEY", value: "via-access" })
        .then(function () { return api(transport, "PATCH", "/api/settings", { ai: { decision: { kind: "llm" }, feedback: provider, vision: null } }); })
        .catch(function () {});
    });
  }

  waitForCore(30000).then(function (transport) {
    return api(transport, "GET", "/api/sync/status").then(function (st) {
      var done = st && st.kind === "cloud" && st.signedIn && st.unlocked;
      if (done && !linkToken) {
        // Already linked: only make sure AI grading points at this server.
        try { if (localStorage.getItem(KEY + ".ai") === "1") return null; } catch (e) {}
        return setupAi(transport).then(function () { try { localStorage.setItem(KEY + ".ai", "1"); } catch (e) {} });
      }
      return getToken().then(function (t) {
        if (!t || !t.token) return null; // not behind Access and no magic link: leave the normal flow alone
        // If this device is linked to someone else, don't mix collections: stop and say so.
        if (done && t.email && st.email && st.email.toLowerCase() !== t.email.toLowerCase()) {
          banner("This browser is signed in to Sync as " + st.email + ". Sign out in Settings first.", false);
          return null;
        }
        banner("Signing in to Sync…");
        var email = t.email || (st && st.email) || "";
        var chain = Promise.resolve();
        if (!st || st.kind !== "cloud") chain = chain.then(function () { return api(transport, "POST", "/api/sync/setup", { server: server }); });
        return chain
          .then(function () { return email ? api(transport, "POST", "/api/sync/signin", { email: email }) : null; })
          .then(function () { return api(transport, "POST", "/api/sync/verify", { code: t.token }); })
          .then(function () { return api(transport, "POST", "/api/sync/unlock", {}); })
          .then(function () { return api(transport, "PATCH", "/api/settings", { onboarding: { done: true } }).catch(function () {}); })
          .then(function () { return setupAi(transport); })
          .then(function () { return api(transport, "POST", "/api/sync/now", {}); })
          .then(function () {
            try { localStorage.setItem(KEY, String(Date.now())); } catch (e) {}
            banner("Synced", true);
            setTimeout(function () { location.reload(); }, 1200);
          });
      });
    });
  }).catch(function (e) {
    banner("Automatic Sync sign-in failed: " + (e && e.message ? e.message : e), false);
  });
})();
