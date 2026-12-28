"use strict";

/* ----------------------------------------------------------------------------
 * OSINT-IG — backend (zero zależności runtime).
 *
 *  • proxy do Instagrama (omija CORS, dokłada wymagane nagłówki),
 *  • strumień postępu na żywo (SSE): każdy krok zadania widać w UI,
 *  • ustrukturyzowane błędy z diagnostyką odpowiedzi IG,
 *  • proxy obrazków z CDN IG (miniatury blokowane przez CORP),
 *  • serwowanie zbudowanego frontu (dist/) w trybie web.
 *
 * Uruchomienie:  node api/server.js   (domyślnie http://127.0.0.1:8000)
 * Zmienne: PORT, HOST, OSINT_STATIC_DIR, OSINT_ALLOWED_ORIGINS (po przecinku),
 *          OSINT_ALLOWED_HOSTS (po przecinku, np. "192.168.1.10:8000" — tylko
 *          gdy świadomie udostępniasz serwer w sieci lokalnej z HOST=0.0.0.0).
 *
 * Bezpieczeństwo: serwer przyjmuje wyłącznie nagłówek Host wskazujący na ten
 * komputer (ochrona przed DNS rebinding) i odrzuca zapytania z obcych stron
 * (nagłówek Origin spoza listy). Okno logowania i import sesji z Firefoksa
 * działają tylko lokalnie.
 * -------------------------------------------------------------------------- */

const http = require("http");
const fs = require("fs");
const path = require("path");
const { createHash } = require("node:crypto");
const { ApiError, CODES, toApiError } = require("./errors");
const { Trace } = require("./trace");
const { sessionFromHeaders } = require("./cookies");
const { createExtensionBridge } = require("./extension-bridge");
const { loginWithWindow } = require("./login-window");
const { runSelftest } = require("./selftest");
const { loadQueries } = require("./ig-queries");
const {
  fetchProfileUser, fetchFriendList, fetchFollowersPage, fetchWhoami, usersFromResponse, cooldownState, resetCooldown, UA,
} = require("./instagram");
const { parseReelRef, fetchReelLikers, fetchUserReels, fetchReelComments } = require("./reels");
const android = require("./android");
const emuSchedule = require("./emu-schedule");
const reelAi = require("./reel-ai");
const store = require("./db");
const watch = require("./watch");
const {
  buildPayload, buildPayloadTraced, normalizePosts, collectConnections, estimateAudience,
} = require("./normalize");

const VERSION = "0.6.0";
const PORT = Number(process.env.PORT) || 8000;
const HOST = process.env.HOST || "127.0.0.1";
const STATIC_DIR = process.env.OSINT_STATIC_DIR || path.join(__dirname, "..", "dist");
const STARTED = Date.now();

const ALLOWED_ORIGINS = new Set([
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  ...String(process.env.OSINT_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
]);

// Nagłówek Host musi wskazywać na ten komputer — inaczej złośliwa strona mogłaby
// przez DNS rebinding czytać odpowiedzi API (w tym ciasteczka z Firefoksa).
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const EXTRA_HOSTS = new Set(
  String(process.env.OSINT_ALLOWED_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
);

function hostAllowed(req) {
  const h = String(req.headers.host || "").toLowerCase();
  if (LOOPBACK_HOST.test(h)) return true;
  return EXTRA_HOSTS.has(h) || EXTRA_HOSTS.has(h.replace(/:\d+$/, ""));
}

/** Zapytanie z obcej strony (CSRF): Origin spoza listy i nie ten sam serwer. */
function foreignOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false; // zwykłe zapytanie z tej samej strony / spoza przeglądarki
  if (ALLOWED_ORIGINS.has(origin)) return false;
  return origin.toLowerCase() !== `http://${String(req.headers.host || "").toLowerCase()}`;
}

const isLoopbackAddress = (addr) => /^(127\.|::1$|::ffff:127\.)/.test(String(addr || ""));

// Pamięć podręczna wyników analizy: ponowne otwarcie profilu nie pyta IG.
const CACHE_TTL_MS = Number(process.env.OSINT_CACHE_TTL_MS) || 15 * 60_000;
const profileCache = new Map(); // key -> { at, payload }
const cacheKey = (username, session) => `${username.toLowerCase()}|${session ? createHash("sha256").update(session.cookie).digest("hex") : "a"}`;

const IMG_HOSTS = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

/* ------------------------------- Pomocnicze ------------------------------- */

function stamp() {
  return new Date().toISOString().slice(11, 23);
}

function log(...args) {
  console.log(`[${stamp()}]`, ...args);
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "x-ig-session, x-ig-cookies, content-type, accept, x-osint-bridge, x-osint-transfer, x-osint-result",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    };
  }
  return {};
}

function sendJson(req, res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...corsHeaders(req),
  });
  res.end(body);
}

/** Normalizuje nazwę konta (akceptuje @nick, URL profilu) i waliduje znaki. */
function parseUsername(raw) {
  let v = String(raw || "").trim();
  const m = v.match(/instagram\.com\/([^/?#]+)/i);
  if (m) v = m[1];
  v = v.replace(/^@+/, "").trim();
  if (!v) throw new ApiError("BAD_REQUEST", { stage: "validate", message: "Brak nazwy konta (parametr username)." });
  if (!/^[A-Za-z0-9._]{1,30}$/.test(v)) {
    throw new ApiError("BAD_REQUEST", {
      stage: "validate",
      message: `„${v.slice(0, 40)}” nie jest poprawną nazwą konta Instagram.`,
    });
  }
  return v;
}

function parseUserId(raw, required = false) {
  if (!raw && !required) return undefined;
  if (!/^\d{1,30}$/.test(raw || "")) throw new ApiError("BAD_REQUEST", { stage: "validate", message: "Niepoprawne ID konta Instagram." });
  return raw;
}

function readSession(req, required) {
  const s = sessionFromHeaders(req.headers);
  if (!s && required) throw new ApiError("SESSION_MISSING", { stage: "validate" });
  return s;
}

const wantsStream = (req, u) =>
  u.searchParams.get("stream") === "1" || /text\/event-stream/.test(req.headers.accept || "");

/**
 * Uruchamia zadanie z trace. W trybie strumienia wysyła SSE:
 *   event: trace  → kroki/logi/postęp (na żywo)
 *   event: result → wynik
 *   event: error  → ApiError.toJSON()
 * W trybie zwykłym zwraca JSON z dołączonym `trace`.
 */
async function runJob(req, res, u, job, fn) {
  const stream = wantsStream(req, u);
  let closed = false;
  let heartbeat = null;
  const write = (event, data) => {
    if (closed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const trace = new Trace(job, stream ? (ev) => write("trace", ev) : null);

  if (stream) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...corsHeaders(req),
    });
    res.on("close", () => { closed = true; trace.cancelled = true; clearInterval(heartbeat); });
    heartbeat = setInterval(() => { if (!closed) res.write(": ping\n\n"); }, 10000);
    write("start", { job, traceId: trace.id, at: new Date().toISOString() });
  }

  const t0 = Date.now();
  try {
    const result = await fn(trace);
    const ms = Date.now() - t0;
    log(`${job} ok ${ms}ms`);
    if (stream) { write("result", { ...result, ms }); res.end(); }
    else sendJson(req, res, 200, { ...result, ms, trace: trace.events });
  } catch (e) {
    const err = toApiError(e, e && e.stage);
    const ms = Date.now() - t0;
    log(`${job} FAIL ${err.code} ${err.message} (${ms}ms)`);
    const body = { ok: false, error: { ...err.toJSON(), job, ms, traceId: trace.id } };
    if (stream) { write("error", body.error); res.end(); }
    else sendJson(req, res, err.status, { ...body, trace: trace.events });
  } finally {
    clearInterval(heartbeat);
  }
}

/* ------------------------------ Proxy obrazków ---------------------------- */

async function proxyImage(req, res, u) {
  const raw = u.searchParams.get("url") || "";
  let target;
  try { target = new URL(raw); } catch { target = null; }
  if (!target || target.protocol !== "https:" || !IMG_HOSTS.test(target.hostname)) {
    return sendJson(req, res, 400, { ok: false, error: new ApiError("IMAGE_BLOCKED", { stage: "image", detail: raw.slice(0, 200) }).toJSON() });
  }
  try {
    const up = await fetch(target, {
      headers: { "User-Agent": UA, Accept: "image/avif,image/webp,image/*,*/*;q=0.8" },
      signal: AbortSignal.timeout(15000),
    });
    if (!up.ok) {
      res.writeHead(up.status === 404 ? 404 : 502, { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders(req) });
      return res.end(`CDN IG: HTTP ${up.status}`);
    }
    const buf = Buffer.from(await up.arrayBuffer());
    res.writeHead(200, {
      "Content-Type": up.headers.get("content-type") || "image/jpeg",
      "Content-Length": buf.length,
      "Cache-Control": "private, max-age=3600",
      "Cross-Origin-Resource-Policy": "cross-origin",
      ...corsHeaders(req),
    });
    res.end(buf);
  } catch (e) {
    const err = toApiError(e, "image");
    res.writeHead(err.status, { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders(req) });
    res.end(err.message);
  }
}

/* ------------------------------ Pliki statyczne --------------------------- */

function serveStatic(req, res, pathname) {
  const root = path.resolve(STATIC_DIR);
  let rel;
  try { rel = decodeURIComponent(pathname).replace(/^\/+/, ""); } catch {
    res.writeHead(400, { "Content-Type": "text/plain" });
    return res.end("400");
  }
  if (!rel) rel = "index.html";
  let file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep) && file !== root) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    return res.end("403");
  }
  fs.stat(file, (err, st) => {
    // SPA: nieznane ścieżki bez rozszerzenia → index.html
    if (err || !st.isFile()) {
      if (path.extname(rel)) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        return res.end("404");
      }
      file = path.join(root, "index.html");
    }
    fs.readFile(file, (e2, data) => {
      if (e2) {
        res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(
          "<!doctype html><meta charset=utf-8><title>OSINT-IG</title>" +
          "<body style='font-family:system-ui;padding:40px;background:#1c1917;color:#e7e5e4'>" +
          "<h1>Front nie jest zbudowany</h1><p>Uruchom <code>npm run build</code>, a potem <code>npm start</code>. " +
          "W trybie deweloperskim użyj <code>npm run dev</code>.</p></body>"
        );
      }
      const ext = path.extname(file).toLowerCase();
      const immutable = rel.startsWith("assets/");
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      });
      res.end(data);
    });
  });
}

/* --------------------------------- Routing -------------------------------- */

const extensionBridge = createExtensionBridge({ allowedOrigins: ALLOWED_ORIGINS, sendJson });
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const t0 = Date.now();
  res.on("finish", () => {
    if (u.pathname.startsWith("/api/") && u.pathname !== "/api/img" && !u.pathname.startsWith("/api/extension/") &&
      !/^\/api\/(emu\/(status|screen|shot|results|schedule|directory|comments)|ai\/(status|results|frame|estimate|groups|similar)|db\/info|watch\/reports)$/.test(u.pathname)) {
      log(`${req.method} ${u.pathname}${u.search.replace(/url=[^&]+/, "url=…")} → ${res.statusCode} ${Date.now() - t0}ms`);
    }
  });

  try {
    if (await extensionBridge.handle(req, res)) return;
  } catch {
    return sendJson(req, res, 400, { ok: false, message: "Błąd połączenia rozszerzenia." });
  }
  if (!hostAllowed(req)) {
    res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Niedozwolony nagłówek Host. Otwórz aplikację przez http://127.0.0.1 lub ustaw OSINT_ALLOWED_HOSTS.");
  }
  if (u.pathname.startsWith("/api/") && foreignOrigin(req)) {
    return sendJson(req, res, 403, {
      ok: false,
      error: { code: "FORBIDDEN_ORIGIN", message: "Zapytanie z obcej strony zostało odrzucone.", hint: "Dodaj źródło do OSINT_ALLOWED_ORIGINS, jeśli to zamierzone." },
    });
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders(req));
    return res.end();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, OPTIONS" });
    return res.end();
  }

  try {
    switch (u.pathname) {
      case "/api/health":
        return sendJson(req, res, 200, {
          ok: true,
          version: VERSION,
          node: process.version,
          platform: `${process.platform}-${process.arch}`,
          pid: process.pid,
          uptimeMs: Date.now() - STARTED,
          host: HOST,
          port: PORT,
          sea: (() => { try { return require("node:sea").isSea(); } catch { return false; } })(),
          cooldown: cooldownState(),
          cache: { entries: profileCache.size, ttlMs: CACHE_TTL_MS },
          igQueries: (() => { const q = loadQueries(); return { source: q.source, path: q.path, overrides: q.overrides, errors: q.errors } })(),
        });

      case "/api/cooldown/reset":
        resetCooldown();
        log("Ręcznie zdjęto blokadę zapytań do IG.");
        return sendJson(req, res, 200, { ok: true, cooldown: cooldownState() });

      case "/api/cache/clear": {
        const n = profileCache.size;
        profileCache.clear();
        return sendJson(req, res, 200, { ok: true, cleared: n });
      }

      case "/api/errors":
        return sendJson(req, res, 200, { ok: true, codes: CODES });

      case "/api/login": {
        // Okno otwiera się na tym komputerze, więc tylko dla aplikacji, która na nim działa.
        // Własny nagłówek: obca strona nie otworzy okna samym adresem w <img> (tam nie ma Origin).
        if (!isLoopbackAddress(req.socket.remoteAddress) || req.headers["x-osint-bridge"] !== "1") {
          return sendJson(req, res, 403, { ok: false, error: { code: "FORBIDDEN", message: "Okno logowania można otworzyć tylko z aplikacji na tym komputerze." } });
        }
        return runJob(req, res, u, "logowanie", (trace) => loginWithWindow(trace, { whoami: fetchWhoami }));
      }

      case "/api/import/firefox": {
        // Czyta ciasteczka IG z lokalnego Firefoksa (serwer działa na tym samym PC).
        // Zwraca front gotowe nagłówki sesji; wartości sessionid nie trafiają do logów.
        // Tylko z tego samego komputera — nawet gdy serwer jest udostępniony w LAN.
        if (!isLoopbackAddress(req.socket.remoteAddress)) {
          return sendJson(req, res, 403, { ok: false, candidates: [], error: "Import sesji z Firefoksa jest dostępny tylko lokalnie." });
        }
        let result;
        try {
          const { readInstagramSessions } = require("./firefox-cookies");
          result = readInstagramSessions();
        } catch (e) {
          return sendJson(req, res, 200, { ok: false, candidates: [], error: `Odczyt z Firefoksa nie powiódł się: ${e.message}` });
        }
        if (result.ok) {
          const who = result.candidates.map((c) => `profil ${c.profile}${c.userId ? ` · id ${c.userId}` : ""}`).join(", ");
          log(`Firefox: znaleziono ${result.candidates.length} zalogowaną sesję IG (${who}).`);
        }
        return sendJson(req, res, 200, result);
      }

      case "/api/profile": {
        const username = parseUsername(u.searchParams.get("username"));
        const knownId = parseUserId(u.searchParams.get("userId"));
        const session = readSession(req, false);
        return runJob(req, res, u, `profile @${username}`, async (trace) => {
          trace.log("info", `Analiza @${username}${session ? ` (z sesją IG: ${session.names.length} ciasteczek)` : " (anonimowo)"}`);
          const key = cacheKey(username, session);
          const hit = profileCache.get(key);
          if (hit && u.searchParams.get("fresh") !== "1" && Date.now() - hit.at < CACHE_TTL_MS) {
            const age = Math.round((Date.now() - hit.at) / 1000);
            await trace.step("cache", "Wynik z pamięci podręcznej serwera", (s) => s.detail(`wiek ${age} s · bez zapytania do IG`));
            return { ...hit.payload, cached: true, cacheAgeMs: Date.now() - hit.at };
          }
          const user = await fetchProfileUser(trace, username, session || undefined, knownId);
          const payload = await buildPayloadTraced(user, username, trace);
          profileCache.set(key, { at: Date.now(), payload });
          if (profileCache.size > 300) profileCache.delete(profileCache.keys().next().value);
          return payload;
        });
      }

      case "/api/selftest": {
        // Autotest połączenia z IG: każde zapytanie z osobna + który klucz ig-queries.json poprawić.
        const username = parseUsername(u.searchParams.get("username") || "instagram");
        const session = readSession(req, false);
        return runJob(req, res, u, `autotest @${username}`, (trace) => runSelftest(trace, username, session || null));
      }

      case "/api/whoami": {
        const session = readSession(req, true);
        return runJob(req, res, u, "whoami", (trace) => fetchWhoami(trace, session));
      }

      case "/api/list": {
        const username = parseUsername(u.searchParams.get("username"));
        const type = u.searchParams.get("type") === "following" ? "following" : "followers";
        const limit = parseInt(u.searchParams.get("limit"), 10) || 300;
        const session = readSession(req, true);
        return runJob(req, res, u, `${type} @${username}`, (trace) => {
          trace.log("info", `Lista ${type === "following" ? "obserwowanych" : "obserwujących"} @${username}, limit ${limit}`);
          return fetchFriendList(trace, username, type, session, limit);
        });
      }

      case "/api/followers/page": {
        const username = parseUsername(u.searchParams.get("username"));
        const userId = parseUserId(u.searchParams.get("userId"), true);
        const cursor = u.searchParams.get("cursor") || "";
        if (cursor.length > 2048 || /[\r\n]/.test(cursor)) throw new ApiError("BAD_REQUEST", { stage: "validate" });
        const count = Number(u.searchParams.get("count")) || 50;
        const session = readSession(req, true);
        return runJob(req, res, u, `followers @${username}`, (trace) => fetchFollowersPage(trace, username, userId, session, cursor, count));
      }

      case "/api/reels/user": {
        // Ostatnie rolki profilu (moduł „Polubienia rolek”).
        const username = parseUsername(u.searchParams.get("username"));
        const limit = parseInt(u.searchParams.get("limit"), 10) || 12;
        const session = readSession(req, true);
        return runJob(req, res, u, `reels @${username}`, (trace) => {
          trace.log("info", `Rolki @${username}, limit ${limit}`);
          return fetchUserReels(trace, username, session, limit);
        });
      }

      case "/api/reels/likers": {
        // Kto polubił rolkę: dane rolki + lista polubień (+ top_likers wskazani przez IG).
        const ref = parseReelRef(u.searchParams.get("reel"));
        const limit = Math.min(Math.max(1, parseInt(u.searchParams.get("limit"), 10) || 1000), 5000);
        const session = readSession(req, true);
        return runJob(req, res, u, `likers ${ref.code || ref.id}`, (trace) => fetchReelLikers(trace, ref, session, limit));
      }

      /* ---- Emulator Androida: przeglądanie Rolki → Znajomi (api/android.js) ---- */
      case "/api/emu/status": {
        const adbInfo = await android.adbInfo();
        let devices = [];
        let deviceError = "";
        if (adbInfo.ok) {
          try { devices = await android.listDevices(); } catch (e) { deviceError = e.message; }
        }
        const avds = u.searchParams.get("avds") === "1" ? await android.listAvds() : undefined;
        return sendJson(req, res, 200, { ok: true, adb: adbInfo, devices, deviceError, avds, run: android.status() });
      }

      case "/api/emu/launch": {
        try { android.launchAvd(u.searchParams.get("avd")); } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }
        log(`Emulator: uruchamiam AVD ${u.searchParams.get("avd")}`);
        return sendJson(req, res, 200, { ok: true });
      }

      case "/api/emu/start": {
        try {
          const q = u.searchParams;
          const st = android.start({ serial: q.get("serial"), max: q.get("max"), openTab: q.get("openTab") === "1",
            copyLinks: q.get("copyLinks") === "1", readComments: q.get("readComments") === "1", commentPages: q.get("commentPages"), minWait: Number(q.get("minWait")) * 1000, maxWait: Number(q.get("maxWait")) * 1000 });
          log(`Emulator: start przeglądania rolek znajomych (${q.get("serial")})`);
          return sendJson(req, res, 200, { ok: true, run: st });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }
      }

      case "/api/emu/stop":
        android.stop();
        return sendJson(req, res, 200, { ok: true, run: android.status() });

      case "/api/emu/results":
        return sendJson(req, res, 200, { ok: true, items: android.getItems() });

      case "/api/emu/clear":
        android.clearItems();
        return sendJson(req, res, 200, { ok: true });

      case "/api/emu/comments":
        return sendJson(req, res, 200, { ok: true, comments: android.getComments() });

      case "/api/emu/comments/fetch": {
        // Komentarze znajomych pod rolką z sesji IG (dokładny czas) — dla rolek z linkiem.
        const reelKey = String(u.searchParams.get("reelKey") || "");
        const item = android.getItems().find((i) => i.reelKey === reelKey && i.link);
        if (!item) return sendJson(req, res, 404, { ok: false, error: { code: "NOT_FOUND", message: "Brak rolki z linkiem o tym kluczu." } });
        const ref = parseReelRef(item.link);
        const pages = Math.min(Math.max(1, parseInt(u.searchParams.get("pages"), 10) || 5), 20);
        const session = readSession(req, true);
        return runJob(req, res, u, `komentarze ${ref.code}`, async (trace) => {
          const all = await fetchReelComments(trace, ref, session, pages);
          const isFriend = android.friendFilter(reelKey);
          const friends = all.filter((c) => isFriend(c.username)).map((c) => ({ ...c, approx: false }));
          const added = android.addComments(reelKey, friends, "API");
          trace.log("info", `Komentarze znajomych: ${friends.length} (nowych ${added}).`);
          return { ok: true, total: all.length, friends: friends.length, added };
        });
      }

      case "/api/emu/link": {
        try {
          const n = android.setLink(String(u.searchParams.get("reelKey") || ""), String(u.searchParams.get("link") || ""));
          return sendJson(req, res, 200, { ok: true, updated: n });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }
      }

      case "/api/emu/diagnose": {
        try {
          return sendJson(req, res, 200, { ok: true, ...(await android.diagnose(u.searchParams.get("serial"))) });
        } catch (e) {
          return sendJson(req, res, 500, { ok: false, error: { code: "EMU_ERROR", message: e.message } });
        }
      }

      /* ---- Harmonogram ---- */
      case "/api/emu/schedule":
        return sendJson(req, res, 200, { ok: true, schedule: emuSchedule.status() });

      case "/api/emu/schedule/save": {
        try {
          const input = Object.fromEntries(u.searchParams.entries());
          const st = emuSchedule.configure(input);
          log(`Emulator: harmonogram ${st.config.enabled ? `włączony, co ${st.config.everyMinutes} min` : "wyłączony"}.`);
          return sendJson(req, res, 200, { ok: true, schedule: st });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }
      }

      case "/api/emu/schedule/run":
        try {
          return sendJson(req, res, 200, { ok: true, schedule: emuSchedule.runNow() });
        } catch (e) {
          return sendJson(req, res, 409, { ok: false, error: { code: "BUSY", message: e.message } });
        }

      /* ---- Słownik imię → nick ---- */
      case "/api/emu/directory":
        return sendJson(req, res, 200, { ok: true, directory: android.directory.summary() });

      case "/api/emu/directory/people":
        return sendJson(req, res, 200, { ok: true, people: android.directory.people() });

      case "/api/emu/directory/fetch": {
        // Obserwowani konta sesji razem z imionami (full_name) → słownik.
        const username = parseUsername(u.searchParams.get("username"));
        const limit = Math.min(Math.max(1, parseInt(u.searchParams.get("limit"), 10) || 2000), 2000);
        const session = readSession(req, true);
        return runJob(req, res, u, `słownik imion @${username}`, async (trace) => {
          trace.log("info", `Pobieram obserwowanych @${username} z imionami (limit ${limit}).`);
          const list = await fetchFriendList(trace, username, "following", session, limit);
          const count = android.directory.addPeople(list.fullNames || Object.fromEntries(list.users.map((x) => [x, ""])), `obserwowani @${list.username}`);
          const resolved = android.reresolveAll();
          trace.log("info", `Słownik: ${count} osób; rozpoznano nick w ${resolved} wpisach.`);
          return { ok: true, count, resolved, fetched: list.users.length, truncated: list.truncated };
        });
      }

      case "/api/emu/directory/alias": {
        try {
          android.directory.setAlias(u.searchParams.get("name"), u.searchParams.get("username"));
          const resolved = android.reresolveAll();
          return sendJson(req, res, 200, { ok: true, resolved });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }
      }

      case "/api/emu/directory/clear":
        android.directory.clearPeople();
        return sendJson(req, res, 200, { ok: true, resolved: android.reresolveAll() });

      /* ---- Analiza AI śladu osoby (api/reel-ai.js) ---- */
      case "/api/ai/status": {
        const tools = await reelAi.detect(u.searchParams.get("refresh") === "1");
        return sendJson(req, res, 200, { ok: true, config: reelAi.getConfig(), tools, job: reelAi.status(), pull: reelAi.pullStatus(),
          analyzed: Object.keys(reelAi.getAnalyses()).length });
      }

      case "/api/ai/config/save":
        try {
          return sendJson(req, res, 200, { ok: true, config: reelAi.configure(Object.fromEntries(u.searchParams.entries())) });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }

      case "/api/ai/estimate":
        return sendJson(req, res, 200, { ok: true, estimate: await reelAi.estimate(String(u.searchParams.get("person") || ""), {
          force: u.searchParams.get("force") === "1", withSession: !!readSession(req, false) }) });

      case "/api/ai/start":
        try {
          const job = await reelAi.start({ person: String(u.searchParams.get("person") || ""), label: String(u.searchParams.get("label") || ""),
            session: readSession(req, false), force: u.searchParams.get("force") === "1" });
          log(`Analiza AI: start dla ${job.label} (${job.total} rolek).`);
          return sendJson(req, res, 200, { ok: true, job });
        } catch (e) {
          return sendJson(req, res, 409, { ok: false, error: { code: "BUSY", message: e.message } });
        }

      case "/api/ai/prompts":
        return sendJson(req, res, 200, { ok: true, ...reelAi.prompts(), topics: reelAi.topicsInfo() });

      case "/api/ai/presets":
        return sendJson(req, res, 200, { ok: true, ...reelAi.presetList() });

      case "/api/ai/preset/apply":
      case "/api/ai/preset/save":
      case "/api/ai/preset/delete":
        try {
          const q = u.searchParams;
          const id = q.get("id") || "";
          const r = u.pathname.endsWith("apply") ? reelAi.applyPreset(id)
            : u.pathname.endsWith("delete") ? reelAi.deletePreset(id)
            : reelAi.savePreset({ id, name: q.get("name") || "", note: q.get("note") ?? undefined, data: q.get("data") ? JSON.parse(q.get("data")) : null });
          return sendJson(req, res, 200, { ok: true, ...r });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }

      case "/api/ai/stop":
        return sendJson(req, res, 200, { ok: true, job: reelAi.stop() });

      case "/api/ai/results":
        return sendJson(req, res, 200, { ok: true, analyses: reelAi.getAnalyses(), profiles: reelAi.getProfiles(), topics: reelAi.topicsInfo().map((t) => ({ id: t.id, label: t.label })) });

      case "/api/ai/forget":
        reelAi.forget(String(u.searchParams.get("reelKey") || ""));
        return sendJson(req, res, 200, { ok: true });

      case "/api/ai/pull":
        try {
          return sendJson(req, res, 200, { ok: true, pull: reelAi.pullModel(String(u.searchParams.get("kind") || ""), String(u.searchParams.get("name") || "")) });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }

      case "/api/ai/frame": {
        const f = reelAi.framePath(u.searchParams.get("reelKey"), u.searchParams.get("name"));
        if (!f || !fs.existsSync(f)) { res.writeHead(404, corsHeaders(req)); return res.end(); }
        res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "max-age=3600", "Cross-Origin-Resource-Policy": "cross-origin", ...corsHeaders(req) });
        return res.end(fs.readFileSync(f));
      }

      case "/api/ai/groups":
        try {
          return sendJson(req, res, 200, { ok: true, ...(await reelAi.reelGroups(String(u.searchParams.get("person") || ""))) });
        } catch (e) {
          return sendJson(req, res, 500, { ok: false, error: { code: "GROUPS", message: e.message } });
        }

      case "/api/ai/similar":
        return sendJson(req, res, 200, { ok: true, ...(await reelAi.similarReels(String(u.searchParams.get("reelKey") || ""))) });

      /* ---- Zmiany obserwujących (api/watch.js): raporty PDF/HTML zamiast bazy ---- */
      case "/api/watch/check": {
        const username = parseUsername(u.searchParams.get("username"));
        const limit = Math.min(2000, Math.max(50, parseInt(u.searchParams.get("limit"), 10) || 1000));
        const lists = String(u.searchParams.get("lists") || "followers,following").split(",");
        const session = readSession(req, true);
        return runJob(req, res, u, `zmiany obserwujących @${username}`, async (trace) => {
          const r = await watch.check({
            username, lists, limit, sessionAccount: u.searchParams.get("account") || "",
            fetchUser: () => fetchProfileUser(trace, username, session),
            fetchList: (type, lim, user) => fetchFriendList(trace, username, type, session, lim, user),
            log: (m) => trace.log("info", m),
          });
          if (r.report.pdfError) trace.log("warn", r.report.pdfError);
          return { ok: true, ...r };
        });
      }

      case "/api/watch/reports":
        return sendJson(req, res, 200, { ok: true, dir: watch.REPORTS_DIR, watched: watch.watched(),
          reports: u.searchParams.get("username") ? watch.listReports(u.searchParams.get("username")) : [] });

      case "/api/watch/compare":
        try {
          return sendJson(req, res, 200, { ok: true, ...watch.compare(u.searchParams.get("a"), u.searchParams.get("b")) });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }

      case "/api/watch/delete":
        try {
          watch.deleteReport(u.searchParams.get("name"));
          return sendJson(req, res, 200, { ok: true });
        } catch (e) {
          return sendJson(req, res, 400, { ok: false, error: { code: "BAD_REQUEST", message: e.message } });
        }

      case "/api/watch/file": {
        const f = watch.reportPath(u.searchParams.get("name"));
        if (!f) { res.writeHead(404, corsHeaders(req)); return res.end(); }
        const isPdf = f.endsWith(".pdf");
        res.writeHead(200, { "Content-Type": isPdf ? "application/pdf" : "text/html; charset=utf-8",
          "Content-Disposition": `${u.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${path.basename(f)}"`,
          // Raport otwierany w przeglądarce: bez skryptów (dane JSON w środku nie są wykonywane).
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:", ...corsHeaders(req) });
        return fs.createReadStream(f).pipe(res);
      }

      /* ---- Magazyn danych (api/db.js): SQLite albo JSON ---- */
      case "/api/db/info":
        return sendJson(req, res, 200, { ok: true, ...store.info() });

      case "/api/db/backup":
        try {
          const b = store.backup();
          log(`Kopia zapasowa bazy: ${b.name}`);
          return sendJson(req, res, 200, { ok: true, backup: b, info: store.info() });
        } catch (e) {
          return sendJson(req, res, 500, { ok: false, error: { code: "BACKUP", message: e.message } });
        }

      case "/api/db/export": {
        const body = JSON.stringify(store.exportAll());
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="osint-ig-dane-${new Date().toISOString().slice(0, 10)}.json"`, ...corsHeaders(req) });
        return res.end(body);
      }

      case "/api/db/backup/file": {
        const f = store.backupPath(u.searchParams.get("name"));
        if (!f) { res.writeHead(404, corsHeaders(req)); return res.end(); }
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${path.basename(f)}"`, ...corsHeaders(req) });
        return fs.createReadStream(f).pipe(res);
      }

      case "/api/emu/shot":
      case "/api/emu/screen": {
        try {
          let png;
          if (u.pathname === "/api/emu/shot") {
            const f = android.shotPath(u.searchParams.get("id"));
            if (!f || !fs.existsSync(f)) { res.writeHead(404, corsHeaders(req)); return res.end(); }
            png = fs.readFileSync(f);
          } else {
            png = await android.screencap(android.checkSerial(u.searchParams.get("serial")));
          }
          res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "cross-origin", ...corsHeaders(req) });
          return res.end(png);
        } catch (e) {
          res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders(req) });
          return res.end(e.message);
        }
      }

      case "/api/img":
        return proxyImage(req, res, u);

      default:
        if (u.pathname.startsWith("/api/")) {
          return sendJson(req, res, 404, {
            ok: false,
            error: { code: "NOT_FOUND", message: `Nieznany endpoint ${u.pathname}.`, hint: "Dostępne: /api/health, /api/profile, /api/list, /api/whoami, /api/login, /api/selftest, /api/reels/user, /api/reels/likers, /api/img." },
          });
        }
        return serveStatic(req, res, u.pathname);
    }
  } catch (e) {
    const err = toApiError(e, e && e.stage);
    return sendJson(req, res, err.status, { ok: false, error: err.toJSON() });
  }
});

/** Uruchamia nasłuch (wywoływane przy `node api/server.js` i z sidecara Tauri). */
function start() {
  emuSchedule.startScheduler();
  // Kopia zapasowa bazy raz na dobę (sprawdzane przy starcie i co godzinę).
  store.autoBackup();
  setInterval(() => store.autoBackup(), 3600e3).unref();
  const extensionPort = Number(process.env.OSINT_EXTENSION_PORT) || 17654;
  extensionBridge.listener.on("error", (e) => {
    log(`Połączenie rozszerzenia niedostępne na porcie ${extensionPort} (${e.code}). Zamknij inne instancje OSINT-IG.`);
  });
  extensionBridge.listener.listen(extensionPort, "127.0.0.1");
  server.on("close", () => extensionBridge.listener.close());
  server.on("error", (e) => {
    if (e.code === "EADDRINUSE") {
      console.error(`[OSINT-IG] Port ${PORT} jest zajęty. Zamknij inną instancję albo ustaw PORT=…`);
    } else {
      console.error("[OSINT-IG] Błąd serwera:", e);
    }
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    // Linia czytana przez powłokę Tauri — nie zmieniaj formatu.
    console.log(`OSINT-IG READY http://${HOST}:${PORT}`);
    log(`OSINT-IG v${VERSION} · node ${process.version} · http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
  });
  // Powłoka Tauri zamyka stdin przy wyjściu: kończymy się razem z nią (bez sierot).
  if (process.env.OSINT_SIDECAR === "1") {
    process.stdin.on("end", () => process.exit(0));
    process.stdin.resume();
  }
}

// Startuj serwer tylko przy bezpośrednim uruchomieniu (nie przy imporcie w teście).
if (require.main === module) start();

module.exports = {
  server, start, buildPayload, estimateAudience, normalizePosts, collectConnections, usersFromResponse, parseUsername,
};
