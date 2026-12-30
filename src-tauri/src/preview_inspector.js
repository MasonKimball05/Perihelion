// Perihelion's inspector, injected into every page the Preview loads (before the
// page's own scripts). It can do exactly one thing with Perihelion: send a small
// JSON message through `plugin:preview|event` (see src/preview.rs and
// capabilities/preview.json). Perihelion drives it with window.__perihelionPreview.*.
//
// It forwards: console output and errors, failed network requests, ⌘-keys
// (so ⌘P still works while the page has focus), and, in picker mode, the
// element you click: tag, id, classes, a few attributes, text, nearby text
// and any source location a dev build left behind (React, Svelte, Vue).
(function () {
  "use strict";
  if (window.__perihelionPreview || window.top !== window) return;

  var queue = [];
  var timer = null;
  var sentThisSecond = 0;
  var dropped = 0;
  setInterval(function () {
    sentThisSecond = 0;
    if (dropped) {
      var n = dropped;
      dropped = 0;
      post("console", { level: "warn", text: "[Perihelion] " + n + " console messages dropped (more than 100 a second)" });
    }
  }, 1000);

  function invoke(kind, data) {
    var t = window.__TAURI_INTERNALS__;
    if (!t || !t.invoke) return;
    try {
      t.invoke("plugin:preview|event", { kind: kind, data: data }).catch(function () {});
    } catch (e) {
      /* the bridge isn't ready; drop it */
    }
  }
  // Batches chatty messages (console, network) so a busy page doesn't flood the IPC.
  function post(kind, data) {
    if (kind === "console" || kind === "network") {
      if (++sentThisSecond > 100) {
        dropped++;
        return;
      }
      queue.push({ kind: kind, data: data });
      if (!timer)
        timer = setTimeout(function () {
          timer = null;
          var batch = queue;
          queue = [];
          invoke("batch", batch);
        }, 60);
      return;
    }
    invoke(kind, data);
  }

  function clip(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n) + "…" : s;
  }
  function squash(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }
  function show(v) {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.stack || String(v);
    if (v instanceof Element) return "<" + v.tagName.toLowerCase() + (v.id ? "#" + v.id : "") + ">";
    try {
      var seen = [];
      return JSON.stringify(v, function (_k, x) {
        if (x && typeof x === "object") {
          if (seen.indexOf(x) >= 0) return "[Circular]";
          seen.push(x);
        }
        return typeof x === "function" ? "ƒ " + (x.name || "anonymous") : x;
      });
    } catch (e) {
      return String(v);
    }
  }

  // ---------- console and errors ----------
  ["log", "info", "warn", "error", "debug"].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      try {
        var text = Array.prototype.map.call(arguments, show).join(" ");
        post("console", { level: level, text: clip(text, 4000) });
      } catch (e) {
        /* never break the page's logging */
      }
      return original.apply(this, arguments);
    };
  });
  window.addEventListener("error", function (e) {
    var el = e.target;
    if (el && el !== window && el.tagName) {
      // A <script>, <link> or <img> that failed to load.
      var url = el.src || el.href || "";
      post("network", { method: "GET", url: String(url), status: 0, what: el.tagName.toLowerCase() });
      return;
    }
    var where = e.filename ? " (" + e.filename + ":" + e.lineno + ":" + e.colno + ")" : "";
    post("console", { level: "error", text: clip((e.error && e.error.stack) || e.message + where, 4000) });
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    post("console", { level: "error", text: clip("Unhandled rejection: " + ((r && r.stack) || show(r)), 4000) });
  });

  // ---------- failed network requests ----------
  if (window.fetch) {
    var realFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || String(input);
      var method = (init && init.method) || (input && input.method) || "GET";
      return realFetch.apply(this, arguments).then(
        function (res) {
          if (!res.ok) post("network", { method: method, url: res.url || url, status: res.status, what: "fetch" });
          return res;
        },
        function (err) {
          post("network", { method: method, url: url, status: 0, what: "fetch", error: String(err) });
          throw err;
        },
      );
    };
  }
  var XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHR) {
    var realOpen = XHR.open;
    XHR.open = function (method, url) {
      this.__perihelion = { method: method, url: String(url) };
      return realOpen.apply(this, arguments);
    };
    var realSend = XHR.send;
    XHR.send = function () {
      var xhr = this;
      xhr.addEventListener("loadend", function () {
        if (xhr.__perihelion && (xhr.status === 0 || xhr.status >= 400))
          post("network", { method: xhr.__perihelion.method, url: xhr.responseURL || xhr.__perihelion.url, status: xhr.status, what: "xhr" });
      });
      return realSend.apply(this, arguments);
    };
  }

  // ---------- links that leave localhost go to your browser ----------
  function isLocal(u) {
    var h = u.hostname.toLowerCase();
    return (
      h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "[::1]" || /\.localhost$/.test(h) || /\.test$/.test(h)
    );
  }
  document.addEventListener("click", function (e) {
    if (picking || e.defaultPrevented || e.button !== 0) return;
    var a = e.target && e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    var u;
    try {
      u = new URL(a.href, location.href);
    } catch (err) {
      return;
    }
    if ((u.protocol === "http:" || u.protocol === "https:") && !isLocal(u)) {
      e.preventDefault();
      invoke("external", u.href);
    }
  });

  // ---------- keys ----------
  // ⌘-shortcuts go to Perihelion too (⌘P, ⌘⇧P, ⌘S…); the page still sees them, so ⌘C/⌘V work.
  window.addEventListener("keydown", function (e) {
    if (picking && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setPicker(false);
      invoke("picker", false);
      return;
    }
    if (!e.metaKey || e.repeat) return;
    if (e.key === "r" && !e.shiftKey && !e.altKey) {
      // ⌘R reloads the page here, rather than restarting your run configuration.
      e.preventDefault();
      location.reload();
      return;
    }
    if (["c", "v", "x", "a", "z", "f", "Meta"].indexOf(e.key) >= 0 && !e.shiftKey) return;
    invoke("key", { key: e.key, code: e.code, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: true });
  }, true);

  // ---------- page info ----------
  function hasHmr() {
    // Vite, Next and webpack-dev-server update the page themselves.
    return !!(
      document.querySelector('script[src*="/@vite/client"], script[src*="/_next/"], script[src*="webpack-dev-server"]') ||
      window.__NEXT_DATA__ || window.__vite_plugin_react_preamble_installed__
    );
  }
  function ready() {
    invoke("ready", { url: location.href, title: document.title, hmr: hasHmr() });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();
  ["pushState", "replaceState"].forEach(function (name) {
    var real = history[name];
    history[name] = function () {
      var r = real.apply(this, arguments);
      ready();
      return r;
    };
  });
  window.addEventListener("popstate", ready);
  window.addEventListener("hashchange", ready);

  // ---------- picker ----------
  var picking = false;
  var host = null;
  var box = null;
  var label = null;
  var current = null;

  function overlay() {
    if (host) return;
    host = document.createElement("perihelion-inspector");
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    // A shadow root keeps the page's CSS off the overlay and ours off the page.
    var root = host.attachShadow ? host.attachShadow({ mode: "closed" }) : host;
    box = document.createElement("div");
    box.style.cssText =
      "position:fixed;pointer-events:none;background:rgba(80,140,255,0.22);outline:1px solid rgba(80,140,255,0.95);display:none;transition:all 40ms linear;";
    label = document.createElement("div");
    label.style.cssText =
      "position:fixed;pointer-events:none;font:11px/1.4 ui-monospace,Menlo,monospace;color:#fff;background:#1f6feb;padding:2px 6px;border-radius:4px;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis;display:none;";
    root.appendChild(box);
    root.appendChild(label);
  }
  function describe(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    var cls = classesOf(el);
    if (cls.length) s += "." + cls.slice(0, 3).join(".");
    return s;
  }
  function classesOf(el) {
    var c = el.getAttribute && el.getAttribute("class");
    return c ? squash(c).split(" ").filter(Boolean) : [];
  }
  function highlight(el) {
    current = el;
    var r = el.getBoundingClientRect();
    box.style.display = label.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
    label.textContent = describe(el) + "  " + Math.round(r.width) + "×" + Math.round(r.height);
    var top = r.top - 22;
    label.style.top = (top < 2 ? r.bottom + 4 : top) + "px";
    label.style.left = Math.max(2, Math.min(r.left, window.innerWidth - 260)) + "px";
  }
  function target(e) {
    var el = e.target;
    if (!el || el === host || el.nodeType !== 1) return null;
    return el;
  }
  function onMove(e) {
    var el = target(e);
    if (el && el !== current) highlight(el);
  }
  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  function onClick(e) {
    swallow(e);
    var el = target(e) || current;
    setPicker(false);
    if (el) invoke("pick", details(el));
  }
  function setPicker(on) {
    on = !!on;
    if (on === picking) return;
    picking = on;
    overlay();
    var add = on ? "addEventListener" : "removeEventListener";
    window[add]("mousemove", onMove, true);
    window[add]("click", onClick, true);
    ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "contextmenu"].forEach(function (t) {
      window[add](t, swallow, true);
    });
    if (on) {
      (document.body || document.documentElement).appendChild(host);
      document.documentElement.style.cursor = "crosshair";
    } else {
      if (host.parentNode) host.parentNode.removeChild(host);
      box.style.display = label.style.display = "none";
      document.documentElement.style.cursor = "";
      current = null;
    }
  }

  // ---------- what a picked element tells Perihelion ----------
  var ATTRS = ["name", "type", "href", "src", "action", "for", "role", "aria-label", "placeholder", "title", "alt", "value", "method"];
  function attrsOf(el) {
    var out = {};
    ATTRS.forEach(function (a) {
      var v = el.getAttribute(a);
      if (v != null && v !== "" && v.length <= 200) out[a] = v;
    });
    var n = 0;
    for (var i = 0; i < el.attributes.length && n < 10; i++) {
      var at = el.attributes[i];
      if (at.name.indexOf("data-") === 0 && at.value.length <= 200) {
        out[at.name] = at.value;
        n++;
      }
    }
    return out;
  }
  function ownText(el) {
    var t = "";
    for (var i = 0; i < el.childNodes.length; i++) if (el.childNodes[i].nodeType === 3) t += el.childNodes[i].nodeValue + " ";
    return clip(squash(t), 160);
  }
  function nearby(el) {
    // Distinctive text around the element: the closest heading before it, its
    // label, and the text of its nearest ancestors that have little text.
    var out = [];
    function add(s) {
      s = clip(squash(s), 100);
      if (s.length >= 3 && out.indexOf(s) < 0 && out.length < 6) out.push(s);
    }
    if (el.id) {
      var lab = document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]');
      if (lab) add(lab.textContent);
    }
    var p = el;
    for (var depth = 0; p && depth < 6; depth++, p = p.parentElement) {
      for (var s = p.previousElementSibling, k = 0; s && k < 6; s = s.previousElementSibling, k++) {
        if (/^H[1-6]$|^LEGEND$|^LABEL$|^DT$|^TH$/.test(s.tagName)) {
          add(s.textContent);
          break;
        }
      }
      if (p !== el && p.tagName && /^H[1-6]$|^LABEL$|^BUTTON$|^A$/.test(p.tagName)) add(p.textContent);
    }
    return out;
  }
  function ancestors(el) {
    var out = [];
    for (var p = el.parentElement, d = 0; p && d < 6 && p !== document.body; p = p.parentElement, d++)
      out.push({ tag: p.tagName.toLowerCase(), id: p.id || "", classes: classesOf(p).slice(0, 6) });
    return out;
  }
  function frameInfo(el) {
    // React dev builds: the fiber on the DOM node knows where its JSX came from.
    var key = Object.keys(el).find(function (k) {
      return k.indexOf("__reactFiber$") === 0 || k.indexOf("__reactInternalInstance$") === 0;
    });
    var out = [];
    if (key) {
      for (var f = el[key], d = 0; f && d < 25; f = f.return, d++) {
        if (f._debugSource && f._debugSource.fileName) {
          out.push({ kind: "react", file: f._debugSource.fileName, line: f._debugSource.lineNumber || 0, column: f._debugSource.columnNumber || 0, exact: true });
          break;
        }
        // React 19 dropped _debugSource; its _debugStack is an Error captured at the JSX call.
        if (f._debugStack && f._debugStack.stack) {
          var lines = String(f._debugStack.stack).split("\n");
          for (var i = 0; i < lines.length; i++) {
            var m = /((?:https?|webpack-internal|file):\/\/[^\s)]+?):(\d+):(\d+)/.exec(lines[i]);
            if (m && !/node_modules|react-dom|react-jsx|jsx-dev-runtime|\/@vite\/|chunk-/.test(m[1])) {
              out.push({ kind: "react-stack", file: m[1], line: +m[2], column: +m[3], exact: false });
              break;
            }
          }
          if (out.length) break;
        }
      }
    }
    // Svelte dev builds tag elements with their source location.
    for (var p = el, n = 0; p && n < 4 && !out.length; p = p.parentElement, n++) {
      var meta = p.__svelte_meta;
      if (meta && meta.loc && meta.loc.file) out.push({ kind: "svelte", file: meta.loc.file, line: (meta.loc.line || 0) + 1, column: meta.loc.column || 0, exact: p === el });
    }
    // Vue dev builds know the component file (not the line).
    var vue = el.__vueParentComponent;
    if (vue && vue.type && vue.type.__file) out.push({ kind: "vue", file: vue.type.__file, line: 0, column: 0, exact: false });
    // Babel/SWC "jsx source" plugins and some inspectors leave data attributes.
    var d1 = el.getAttribute("data-inspector-relative-path") || el.getAttribute("data-source-file");
    if (d1) out.push({ kind: "attr", file: d1, line: +(el.getAttribute("data-inspector-line") || el.getAttribute("data-source-line") || 0), column: 0, exact: true });
    var loc = el.getAttribute("data-source") || el.getAttribute("data-loc");
    var lm = loc && /^(.+?):(\d+)(?::(\d+))?$/.exec(loc);
    if (lm) out.push({ kind: "attr", file: lm[1], line: +lm[2], column: +(lm[3] || 0), exact: true });
    return out;
  }
  function details(el) {
    var start = el.outerHTML ? el.outerHTML.slice(0, el.outerHTML.indexOf(">") + 1) : "";
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      classes: classesOf(el).slice(0, 12),
      attrs: attrsOf(el),
      text: clip(squash(el.innerText || el.textContent), 160),
      ownText: ownText(el),
      nearby: nearby(el),
      ancestors: ancestors(el),
      sources: frameInfo(el),
      startTag: clip(start, 400),
      selector: ancestors(el)
        .slice(0, 3)
        .reverse()
        .map(function (a) {
          return a.tag + (a.id ? "#" + a.id : "") + (a.classes.length ? "." + a.classes.slice(0, 2).join(".") : "");
        })
        .concat([describe(el)])
        .join(" > "),
      url: location.href,
    };
  }

  // ---------- hot CSS ----------
  // Re-fetches the stylesheets whose path ends in `file` (cache-busted) and
  // swaps each in once it has loaded, so the page never flashes unstyled.
  function swapCss(file) {
    var n = 0;
    var links = document.querySelectorAll('link[rel~="stylesheet"][href]');
    Array.prototype.forEach.call(links, function (link) {
      var u;
      try {
        u = new URL(link.href, location.href);
      } catch (e) {
        return;
      }
      var path = u.pathname.split("/").pop();
      if (path !== file) return;
      n++;
      u.searchParams.set("perihelion", String(Date.now()));
      var fresh = link.cloneNode();
      fresh.href = u.href;
      fresh.onload = function () {
        if (link.parentNode) link.parentNode.removeChild(link);
      };
      fresh.onerror = fresh.onload;
      link.parentNode.insertBefore(fresh, link.nextSibling);
    });
    invoke("css", { file: file, swapped: n });
    return n;
  }

  window.__perihelionPreview = { picker: setPicker, swapCss: swapCss };
})();
