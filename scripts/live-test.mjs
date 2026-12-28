#!/usr/bin/env node
/* ----------------------------------------------------------------------------
 * Test na żywo: prawdziwe zapytania do Instagrama przez lokalny serwer OSINT-IG,
 * na końcu raport z analizą, co nie działa i czyja to wina (program, Instagram,
 * sesja, sieć).
 *
 *   npm run test:live                        otwiera okno, w którym logujesz się na Instagrama
 *   npm run test:live -- --firefox           sesja z Firefoksa na tym komputerze
 *   npm run test:live -- --extension         sesja z rozszerzenia (kliknij „Połącz”)
 *   npm run test:live -- --cookie-file=PLIK  ciasteczka z pliku (dowolny format z widoku Sesja IG)
 *   npm run test:live -- --anon              tylko zapytania bez sesji
 *
 * Tylko odczyt: nic nie lajkuje, nie obserwuje i nie pisze na Instagramie.
 * Ciasteczka nie trafiają do raportu, logów ani plików. Własna nazwa konta jest
 * maskowana, a z list osób raport podaje tylko liczby.
 * -------------------------------------------------------------------------- */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = `Test na żywo OSINT-IG (prawdziwy Instagram, tylko odczyt)

  npm run test:live                        otwiera okno Chrome albo Edge, w którym logujesz się na Instagrama
  npm run test:live -- --firefox           sesja z Firefoksa na tym komputerze
  npm run test:live -- --extension         sesja z rozszerzenia: kliknij w nim „Połącz z aplikacją OSINT-IG”
  npm run test:live -- --cookie-file=PLIK  ciasteczka z pliku (paczka z rozszerzenia, nagłówek Cookie, JSON, cookies.txt, sam sessionid)
  npm run test:live -- --anon              tylko zapytania bez sesji

Opcje:
  --url=http://127.0.0.1:8000   adres serwera (gdy nie działa, test uruchomi go sam)
  --pause=12                    sekundy przerwy między zapytaniami do IG (ochrona przed limitem)
  --target=instagram            publiczny profil do testu rolek i autotestu
  --limit=50                    ile osób pobrać z list i polubień
  --watch-limit=300             limit list w teście „Zmian obserwujących”
  --keep-report                 zostaw raport testowy „Zmian obserwujących” (domyślnie usuwany)
  --no-mask                     pokaż w raporcie pełną nazwę własnego konta
  --no-copy                     nie kopiuj raportu do schowka`;

/* --------------------------------- Opcje --------------------------------- */

const KNOWN = new Set(["url", "pause", "target", "limit", "watch-limit", "keep-report", "no-mask", "no-copy", "firefox", "extension", "cookie-file", "anon", "help"]);
const opt = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
  if (!m || !KNOWN.has(m[1])) { console.error(`Nieznany argument: ${a}\n\n${USAGE}`); process.exit(64); }
  opt[m[1]] = m[2] === undefined ? true : m[2];
}
if (opt.help) { console.log(USAGE); process.exit(0); }

const int = (v, d) => (Number.isFinite(Number(v)) && v !== true && v !== "" ? Math.round(Number(v)) : d);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
let BASE = String(opt.url || process.env.OSINT_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
const PAUSE_MS = clamp(int(opt.pause, 12), 0, 600) * 1000;
const TARGET = String(opt.target || "instagram").replace(/^@+/, "").toLowerCase();
const LIMIT = clamp(int(opt.limit, 50), 1, 500);
const WATCH_LIMIT = clamp(int(opt["watch-limit"], 300), 50, 2000);
const MASK = !opt["no-mask"];
const KEEP = !!opt["keep-report"];
if (!/^[a-z0-9._]{1,30}$/.test(TARGET)) { console.error(`Niepoprawna nazwa profilu: ${TARGET}`); process.exit(64); }
if ([opt.firefox, opt.extension, opt["cookie-file"], opt.anon].filter(Boolean).length > 1) {
  console.error("Wybierz jedno źródło sesji: --firefox, --extension, --cookie-file albo --anon."); process.exit(64);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TTY = !!process.stdout.isTTY;
const secs = (ms) => `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
const num = (n) => (typeof n === "number" ? n.toLocaleString("pl-PL") : "?");

/* ------------------------------ Serwer i API ------------------------------ */

async function health() {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

/** Wolny port: najpierw wskazany, a gdy zajęty, dowolny inny. */
const freePort = (wanted) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.once("error", () => resolve(freePort(0)));
  probe.listen(wanted, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

let child = null;
/** Działający serwer tej samej wersji co ten folder. Gdy go nie ma (albo działa inna wersja), uruchamia własny. */
async function ensureServer() {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  let h = await health();
  if (h && (h.version === version || opt.url || process.env.OSINT_URL)) return h;
  const u = new URL(BASE);
  if (!/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) throw new Error(`Serwer nie odpowiada pod ${BASE}.`);
  console.log(h ? `Pod ${BASE} działa inna wersja programu (${h.version}). Na czas testu uruchamiam obok wersję ${version}…`
    : "Uruchamiam serwer OSINT-IG na czas testu…");
  const port = await freePort(Number(u.port) || 80);
  BASE = `http://127.0.0.1:${port}`;
  // Zerwane stdin zamyka serwer (OSINT_SIDECAR), więc nie zostaje po zamknięciu okna z testem.
  child = spawn(process.execPath, [path.join(ROOT, "api/server.js")], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), OSINT_SIDECAR: "1" }, stdio: ["pipe", "ignore", "ignore"],
  });
  h = null;
  for (let i = 0; i < 60 && !h; i++) { await sleep(250); h = await health(); }
  if (!h) throw new Error(`Nie udało się uruchomić serwera (port ${port}).`);
  return h;
}

async function getJson(pathname) {
  const r = await fetch(BASE + pathname, { signal: AbortSignal.timeout(30_000) });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}

/** Zadanie serwera (SSE, jak w aplikacji). Zwraca { result } albo { error } oraz zdarzenia trace. */
async function job(pathname, session, onEvent = () => {}) {
  const headers = { Accept: "text/event-stream", "x-osint-bridge": "1" };
  if (session) headers["x-ig-cookies"] = session.cookie;
  let res;
  try {
    res = await fetch(BASE + pathname, { headers, signal: AbortSignal.timeout(15 * 60_000) });
  } catch (e) {
    return { error: { code: "SERVER_UNREACHABLE", message: `Brak połączenia z serwerem OSINT-IG: ${e.message}` }, trace: [] };
  }
  if (!(res.headers.get("content-type") || "").includes("text/event-stream")) {
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.ok === false) {
      return { error: body.error || { code: `HTTP_${res.status}`, message: body.message || res.statusText }, trace: body.trace || [] };
    }
    return { result: body, trace: body.trace || [] };
  }
  const trace = [];
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (!data) continue;
      const payload = JSON.parse(data);
      if (event === "trace") { trace.push(payload); onEvent(payload); }
      else if (event === "result") return { result: payload, trace };
      else if (event === "error") return { error: payload, trace };
    }
  }
  return { error: { code: "STREAM_CLOSED", message: "Serwer zamknął połączenie bez wyniku." }, trace };
}

/* ---------------------------------- Sesja ---------------------------------- */

const COOKIE_NAMES = new Set(["sessionid", "ds_user_id", "csrftoken", "mid", "ig_did", "ig_nrcb", "rur", "datr", "shbid", "shbts", "wd", "dpr"]);

/** Ciasteczka IG z tekstu w formatach, które przyjmuje widok Sesja IG. Zwraca nagłówek „a=b; c=d”. */
function cookieHeaderFrom(text) {
  const t = String(text || "").trim();
  const jar = new Map();
  const add = (name, value, domain) => {
    if (domain && !/(^|\.)instagram\.com$/i.test(String(domain).replace(/^\./, ""))) return;
    if (COOKIE_NAMES.has(name) && value) jar.set(name, String(value).trim());
  };
  const fromList = (list) => { for (const c of Array.isArray(list) ? list : []) if (c && typeof c.name === "string") add(c.name, c.value, c.domain); };
  if (t.startsWith("OSINTIG1:")) {
    fromList(JSON.parse(Buffer.from(t.slice(9), "base64url").toString("utf8")).cookies);
  } else if (/^[[{]/.test(t)) {
    const data = JSON.parse(t);
    fromList(Array.isArray(data) ? data : data.cookies);
  } else if (/^(#|[^\s=]+\t)/m.test(t) && t.includes("\t")) {
    for (const line of t.split(/\r?\n/)) {
      const f = line.split("\t");
      if (f.length >= 7 && !line.startsWith("#")) add(f[5], f[6], f[0]);
      else if (f.length >= 7 && line.startsWith("#HttpOnly_")) add(f[5], f[6], f[0].slice(10));
    }
  } else if (t.includes("=")) {
    for (const part of t.replace(/^cookie:\s*/i, "").split(/;\s*|\r?\n/)) {
      const eq = part.indexOf("=");
      if (eq > 0) add(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
  } else if (t) {
    add("sessionid", t);
  }
  if (!jar.has("sessionid")) throw new Error("W podanych ciasteczkach nie ma sessionid.");
  return [...jar].map(([n, v]) => `${n}=${v}`).join("; ");
}

const EXT_WAIT_MS = clamp(int(process.env.OSINT_TEST_EXT_WAIT_S, 180), 1, 600) * 1000;

/** Okno logowania: użytkownik loguje się na instagram.com, a serwer oddaje gotową sesję. */
async function sessionFromWindow() {
  console.log("\n→ Otwieram okno Instagrama. Zaloguj się w nim na konto pomocnicze, nie główne. Potem samo się zamknie.");
  console.log("  Hasło wpisujesz na stronie Instagrama, program go nie widzi. Nie widzisz okna? Poszukaj go na pasku zadań.");
  const { result, error } = await job("/api/login", null, (ev) => {
    if (ev.type === "step" && ev.stage === "login" && ev.status === "start") console.log(`  … ${ev.label}`);
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code, detail: error.detail });
  return { cookie: result.cookie, source: "okno logowania" };
}

async function sessionFromFirefox() {
  const { body } = await getJson("/api/import/firefox");
  const c = body.candidates && body.candidates[0];
  if (!c) throw new Error(body.error || "W Firefoksie nie znaleziono zalogowanej sesji Instagrama.");
  return { cookie: c.cookie, source: `Firefox (profil ${c.profile})` };
}

/**
 * Odpytywanie mostu rozszerzenia w osobnym wątku. Kliknięcie w okno cmd (zaznaczanie tekstu)
 * wstrzymuje wypisywanie i razem z nim główny wątek, a most po 15 s bez odpytywania
 * odrzuca rozszerzenie.
 */
const POLL_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  for (;;) {
    try {
      const r = await fetch(workerData.url, { headers: { "x-osint-bridge": "1" }, signal: AbortSignal.timeout(5000) });
      const { pending } = r.ok ? await r.json() : {};
      if (pending && pending.text) { parentPort.postMessage(pending); return; }
    } catch { /* serwer chwilowo zajęty, kolejna próba */ }
    await new Promise((done) => setTimeout(done, 1000));
  }
})();`;

async function sessionFromExtension() {
  console.log("\n→ Kliknij ikonę rozszerzenia OSINT-IG Collector → „Połącz z aplikacją OSINT-IG”. Czekam do 3 minut…");
  console.log("  Zamknij na ten czas kartę z aplikacją OSINT-IG, inaczej to ona odbierze sesję.");
  console.log("  Sprawdź też, czy okienko rozszerzenia pokazuje „zalogowano jako @…” (to poprawka wersji 0.3.2).");
  console.log("  Nie klikaj w to okno: zaznaczenie tekstu wstrzymuje test. Jeśli licznik stoi, wciśnij Esc.");
  let pending = null;
  const worker = new Worker(POLL_WORKER, { eval: true, workerData: { url: `${BASE}/api/extension/pending` } });
  worker.on("message", (m) => { pending = m; });
  worker.on("error", (e) => console.log(`  Odbiór z rozszerzenia nie działa: ${e.message}`));
  // Liczymy odczekane sekundy, a nie zegar: czas wstrzymanego okna nie zjada limitu.
  for (let left = EXT_WAIT_MS / 1000; left > 0 && !pending; left--) {
    if (TTY) process.stdout.write(`\r  … czekam na rozszerzenie, zostało ${left} s (Ctrl+C przerywa test) `);
    else if (left % 30 === 0) console.log(`  … czekam na rozszerzenie, zostało ${left} s`);
    await sleep(1000);
  }
  await worker.terminate();
  if (TTY) process.stdout.write("\n");
  return pending && { cookie: cookieHeaderFrom(pending.text), source: "rozszerzenie", transferId: pending.id };
}

async function ackExtension(session, connected) {
  if (!session || !session.transferId) return;
  try {
    await fetch(`${BASE}/api/extension/ack`, { method: "POST", signal: AbortSignal.timeout(5000),
      headers: { "x-osint-bridge": "1", "x-osint-transfer": session.transferId, "x-osint-result": connected ? "connected" : "failed" } });
  } catch { /* rozszerzenie samo pokaże brak potwierdzenia */ }
  session.transferId = null;
}

async function obtainSession() {
  if (opt.anon) return { session: null, note: "pominięto (--anon)" };
  if (opt["cookie-file"]) {
    const file = path.resolve(String(opt["cookie-file"]).replace(/^~(?=$|\/)/, os.homedir()));
    return { session: { cookie: cookieHeaderFrom(fs.readFileSync(file, "utf8")), source: "plik" } };
  }
  if (opt.firefox) return { session: await sessionFromFirefox() };
  if (opt.extension) {
    const s = await sessionFromExtension();
    if (!s) throw new Error("Nie odebrano sesji z rozszerzenia. Kliknij w nim „Połącz z aplikacją OSINT-IG” przy zamkniętej karcie aplikacji.");
    return { session: s };
  }
  try { return { session: await sessionFromWindow() }; } catch (e) {
    if (e.code !== "LOGIN_NO_BROWSER" && e.code !== "LOGIN_WINDOW_FAILED") throw e;
    console.log(`  ${e.message} Szukam sesji w Firefoksie…`);
    try { return { session: await sessionFromFirefox() }; } catch (ff) {
      throw Object.assign(new Error(`${e.message} Firefox też nie pomógł: ${ff.message}`), { detail: e.detail });
    }
  }
}

/* ------------------------------ Kroki testu ------------------------------ */

const ICON = { ok: "✅", warn: "⚠️", fail: "❌", skip: "⏭️" };
// Po tych kodach dalsze zapytania z sesją tylko pogorszyłyby sprawę.
const SESSION_STOP = {
  IG_RATE_LIMITED: "Instagram ograniczył zapytania tej sesji",
  IG_CHECKPOINT: "Instagram wymaga potwierdzenia konta (checkpoint)",
  IG_SESSION_INVALID: "Instagram nie uznał sesji",
  SESSION_MISSING: "brak sesji",
  BAD_REQUEST: "niepoprawne ciasteczka",
};
const ANON_REFUSED = new Set(["IG_RATE_LIMITED", "IG_LOGIN_REQUIRED"]);

const ctx = { session: null, own: null, reel: null, prevReport: null, newReport: null, pdf: "", anonRefused: false };
const results = [];
const selftestRows = [];
let stopReason = null;
let igSteps = 0;
let ownName = "";

const masked = () => (ownName.length > 3 ? `${ownName.slice(0, 2)}***${ownName.slice(-1)}` : "***");
function scrub(text) {
  let s = String(text ?? "");
  if (MASK && ownName) s = s.replace(new RegExp(ownName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), masked());
  return s.replace(/\/challenge\/[^\s"'<>]+/g, "/challenge/…").replace(/(sessionid|csrftoken)=[^;\s"']+/gi, "$1=…");
}

function warningsOf(trace) {
  return trace.filter((e) => e.type === "log" && e.level === "warn").map((e) => scrub(e.message)).slice(0, 3);
}

/** Wynik zadania serwera → wiersz raportu. `ok` zamienia wynik na { status, detail }. */
function fromJob(res, ok, { anonymous = false } = {}) {
  const warnings = warningsOf(res.trace || []);
  if (res.error) {
    const e = res.error;
    const refused = anonymous && ANON_REFUSED.has(e.code);
    return { status: refused ? "warn" : "fail", detail: scrub(e.message), warnings, error: {
      code: e.code, message: scrub(e.message), hint: scrub(e.hint || ""), stage: e.stage || "",
      http: e.upstream && e.upstream.status, body: e.upstream && e.upstream.body ? scrub(String(e.upstream.body).slice(0, 200)) : "",
      detail: scrub(e.detail || ""), anonymous,
    } };
  }
  return { warnings, ...ok(res.result) };
}

async function step(label, { ig = false, session = false, skipIf = null }, run) {
  const skip = (detail, benign) => { results.push({ label, status: "skip", detail, benign }); console.log(`• ${label}: ${ICON.skip} ${detail}`); };
  if (session && !ctx.session) return skip("brak sesji", false);
  if (session && stopReason) return skip(`pominięto: ${stopReason}`, false);
  const why = skipIf && skipIf();
  // Pominięcie wynikające z innego kroku (jego przyczyna jest w raporcie osobno) albo oczekiwane.
  if (why) return skip(why, true);
  if (ig && igSteps++ > 0 && PAUSE_MS) {
    const wait = Math.round(PAUSE_MS * (0.75 + Math.random() * 0.5));
    const line = `  … pauza ${secs(wait)} (ochrona przed limitem IG)`;
    if (TTY) process.stdout.write(`${line}\r`); else console.log(line);
    await sleep(wait);
  }
  if (TTY) process.stdout.write(`• ${label}…`.padEnd(70));
  const t0 = Date.now();
  let r;
  try { r = await run(); } catch (e) { r = { status: "fail", detail: e.message, error: { code: "TEST_SCRIPT", message: e.message } }; }
  r = { label, ms: Date.now() - t0, ...r };
  results.push(r);
  console.log(`${TTY ? "\r" : ""}• ${label}: ${ICON[r.status]} ${scrub(r.detail || "")} (${secs(r.ms)})`);
  if (session && r.status === "fail" && r.error && SESSION_STOP[r.error.code]) stopReason = SESSION_STOP[r.error.code];
}

/* --------------------------------- Analiza -------------------------------- */

function analyse(r) {
  const e = r.error || {};
  const c = e.code || "";
  if (e.anonymous && ANON_REFUSED.has(c)) {
    return ["Instagram", "Instagram nie wpuszcza teraz zapytań bez sesji z Twojego adresu IP. To nie błąd programu: z sesją wszystko idzie dalej. Analiza profilu bez sesji zadziała po przerwie albo z innej sieci."];
  }
  if (c === "IG_RATE_LIMITED") return ["Instagram", "Instagram chwilowo ogranicza zapytania tej sesji. To nie błąd programu. Odczekaj 30–60 minut (albo zmień sieć, np. hotspot) i uruchom test ponownie, z większą pauzą: --pause=30."];
  if (c === "IG_CHECKPOINT") return ["Instagram", "Instagram wymaga potwierdzenia konta (checkpoint). Uruchom test jeszcze raz i potwierdź konto w otwartym oknie albo zrób to w aplikacji Instagrama."];
  if (c === "IG_SESSION_INVALID" || c === "SESSION_MISSING" || c === "BAD_REQUEST") return ["sesja", "Sesja jest nieważna albo niepełna. Uruchom test jeszcze raz i zaloguj się w oknie, które się otworzy."];
  if (c === "NO_SESSION_SOURCE") return ["sesja", "Konto nie zostało połączone. Uruchom test jeszcze raz i zaloguj się w oknie, które się otworzy. Inne sposoby: --firefox, --extension albo --cookie-file=PLIK. Zapytania bez sesji sprawdzono mimo to."];
  if (c === "IG_LOGIN_REQUIRED") return ["Instagram", "Instagram wymaga zalogowania. Uruchom test z sesją."];
  if (["NETWORK_ERROR", "TIMEOUT", "SERVER_UNREACHABLE", "STREAM_CLOSED"].includes(c)) return ["sieć", "Brak połączenia (z Instagramem albo z lokalnym serwerem). Sprawdź internet, VPN i czy serwer OSINT-IG działa."];
  if (c === "NO_PDF") return ["komputer", "Brak przeglądarki do zapisu PDF. Raport HTML powstał. Zainstaluj Chromium (sudo apt install chromium) albo wskaż przeglądarkę zmienną OSINT_BROWSER."];
  if (["IG_BAD_RESPONSE", "IG_HTTP_ERROR", "IG_NOT_FOUND", "EMPTY_RESULT"].includes(c)) return ["program", "Instagram odpowiedział inaczej, niż program oczekuje — najpewniej zmienił zapytanie lub format odpowiedzi. To wymaga poprawki w programie: wklej ten raport."];
  return ["program", "Nieoczekiwany błąd programu. Wklej ten raport, poprawię."];
}

/* ---------------------------------- Raport --------------------------------- */

function buildReport(info, startedAt) {
  const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
  const counted = results.filter((r) => r.status !== "skip");
  const failed = results.filter((r) => r.status === "fail");
  const warned = results.filter((r) => r.status === "warn");
  const skipped = results.filter((r) => r.status === "skip" && !r.benign);
  const L = [];
  L.push("# OSINT-IG — test na żywo", "");
  L.push(`Data: ${startedAt.toLocaleString("pl-PL")} · aplikacja ${info.version || "?"} · Node ${info.node || process.version} · ${info.platform || `${process.platform}-${process.arch}`}`);
  L.push(`Sesja: ${ctx.session ? `${ctx.session.source}${ownName ? `, konto @${MASK ? masked() : ownName}` : ""}` : "brak (tylko zapytania bez sesji)"} · profil testowy: @${TARGET} · pauza ${PAUSE_MS / 1000} s · limit list ${LIMIT}`);
  L.push(`Zapytania IG: ${info.igQueries ? (info.igQueries.source === "file" ? `z pliku ${info.igQueries.path}` : "wartości domyślne") : "?"}`, "");
  L.push("| # | Test | Wynik | Czas | Szczegóły |", "|---|------|-------|------|-----------|");
  results.forEach((r, i) => L.push(`| ${i + 1} | ${cell(r.label)} | ${ICON[r.status]} | ${r.ms != null ? secs(r.ms) : "—"} | ${cell(scrub(r.detail))} |`));
  if (selftestRows.length) {
    L.push("", "## Autotest zapytań (szczegóły)", "");
    for (const c of selftestRows) {
      // Odmowa zapytania bez sesji to ostrzeżenie także w autoteście bez sesji (tam serwer zwraca „fail”).
      const st = c.status === "skipped" ? "skip" : c.id === "public" && ANON_REFUSED.has(c.code) ? "warn" : c.status;
      L.push(`- ${ICON[st] || "•"} ${c.label}${c.configKey ? ` [${c.configKey}]` : ""}: ${scrub(c.message)}${c.code ? ` (${c.code})` : ""}`);
      if (c.hint && c.status !== "ok") L.push(`  - ${scrub(c.hint)}`);
    }
  }
  const notes = results.filter((r) => r.warnings && r.warnings.length);
  if (notes.length) {
    L.push("", "## Ostrzeżenia z przebiegu", "");
    for (const r of notes) for (const w of r.warnings) L.push(`- ${r.label}: ${w}`);
  }
  L.push("", "## Analiza", "");
  if (!failed.length && !warned.length && !skipped.length) {
    L.push(`**WYNIK: DZIAŁA GIT ✅** — wszystkie ${results.length} testów przeszło na prawdziwym Instagramie.`);
  } else if (!failed.length && !skipped.length) {
    L.push(`**WYNIK: DZIAŁA ✅** — ${counted.length - warned.length} z ${counted.length} testów bez uwag, ${warned.length} z ostrzeżeniem (nie są to błędy programu, opis niżej).`);
  } else if (!failed.length) {
    L.push(`**WYNIK: NIEPEŁNY ⏭️** — to, co sprawdzono, działa, ale ${skipped.length} testów pominięto (opis niżej).`);
  } else {
    L.push(`**WYNIK: COŚ SIĘ WYSYPAŁO ❌** — ${failed.length} z ${counted.length} testów nie przeszło.`);
  }
  const problems = [...failed, ...warned];
  problems.forEach((r, i) => {
    const [who, what] = analyse(r);
    const e = r.error || {};
    L.push("", `${i + 1}. ${ICON[r.status]} **${r.label}** — ${e.code ? `\`${e.code}\` ` : ""}${scrub(e.message || r.detail || "")}`);
    const tech = [e.stage && `etap ${e.stage}`, e.http && `HTTP ${e.http}`, e.detail && `szczegół: ${e.detail}`, e.body && `odpowiedź IG: ${e.body}`].filter(Boolean);
    if (tech.length) L.push(`   - ${tech.join(" · ")}`);
    if (e.hint) L.push(`   - wskazówka programu: ${scrub(e.hint)}`);
    L.push(`   - **czyja wina: ${who}.** ${what}`);
  });
  if (skipped.length && !ctx.session) {
    L.push("", "Pominięte: wszystkie testy z sesją (test szedł bez sesji). Pełny wynik da dopiero test z sesją.");
  } else if (skipped.length) {
    L.push("", `Pominięte: ${skipped.map((r) => `${r.label} (${scrub(r.detail)})`).join("; ")}.`);
  }
  L.push("", "Ręcznie zostaje: w aplikacji przycisk „Zaloguj się” oraz „Zmiany obserwujących” → Automatyczne sprawdzanie i powiadomienia.");
  return { text: L.join("\n"), failed: failed.length };
}

/* --------------------------------- Przebieg -------------------------------- */

const startedAt = new Date();
let info = {};
let finished = false;

/** Kopiuje raport do schowka, jeśli system ma do tego narzędzie. Raport nie zawiera ciasteczek. */
function copyToClipboard(text) {
  if (opt["no-copy"]) return false;
  const env = process.env;
  const tools = process.platform === "darwin" ? [["pbcopy"]]
    : process.platform === "win32" ? [["clip"]]
    : [...(env.WAYLAND_DISPLAY ? [["wl-copy"]] : []), ...(env.DISPLAY ? [["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]] : [])];
  // clip.exe czyta polskie znaki poprawnie tylko w UTF-16LE.
  const input = process.platform === "win32" ? Buffer.from(`\ufeff${text}`, "utf16le") : text;
  return tools.some(([cmd, ...args]) => spawnSync(cmd, args, { input, stdio: ["pipe", "ignore", "ignore"], timeout: 3000 }).status === 0);
}

function finish(interrupted) {
  if (finished) return;
  finished = true;
  if (ctx.session) void ackExtension(ctx.session, false);
  if (interrupted) results.push({ label: "Test przerwany (Ctrl+C)", status: "skip", detail: "przerwano ręcznie" });
  const { text, failed } = buildReport(info, startedAt);
  const dir = path.join(os.homedir(), ".osint-ig", "test-na-zywo");
  let file = "";
  try {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = startedAt.toISOString().slice(0, 16).replace("T", "_").replace(":", "-");
    file = path.join(dir, `raport-${stamp}.md`);
    fs.writeFileSync(file, text + "\n");
  } catch { file = ""; }
  console.log(`\n${"=".repeat(72)}\n${text}\n${"=".repeat(72)}`);
  if (file) console.log(`\nRaport zapisany: ${file}`);
  console.log(copyToClipboard(text)
    ? "Raport jest już w schowku: przejdź do rozmowy z Claude'em i wciśnij Ctrl+V."
    : "Wklej go Claude'owi do analizy (w terminalu kopiuje Ctrl+Shift+C, samo Ctrl+C przerywa program).");
  if (child) child.kill();
  process.exitCode = interrupted ? 130 : failed ? 1 : 0;
}
process.on("SIGINT", () => { finish(true); process.exit(130); });

async function main() {
  console.log(`Test na żywo OSINT-IG: tylko odczyt, ok. 30 zapytań do Instagrama, ${PAUSE_MS / 1000} s przerwy między krokami.\n`);
  info = await ensureServer();

  await step("Serwer i konfiguracja zapytań", {}, async () => {
    const errs = (info.igQueries && info.igQueries.errors) || [];
    const detail = `wersja ${info.version} · ${info.platform} · zapytania IG: ${info.igQueries && info.igQueries.source === "file" ? "z pliku" : "domyślne"}`;
    return errs.length ? { status: "warn", detail: `${detail}; błędy pliku: ${errs.join("; ")}` } : { status: "ok", detail };
  });

  await step("Odbiór sesji IG", {}, async () => {
    let got;
    try { got = await obtainSession(); } catch (e) {
      return { status: "fail", detail: e.message, error: { code: "NO_SESSION_SOURCE", message: e.message, detail: e.detail } };
    }
    ctx.session = got.session;
    if (!ctx.session) return { status: "skip", detail: got.note };
    const names = ctx.session.cookie.split(";").map((p) => p.split("=")[0].trim());
    return { status: "ok", detail: `${ctx.session.source} · ciasteczka: ${names.join(", ")}` };
  });

  await step("Konto sesji (whoami)", { ig: true, session: true }, async () => {
    const res = await job("/api/whoami", ctx.session);
    await ackExtension(ctx.session, !res.error);
    return fromJob(res, (w) => {
      ownName = String(w.username || "").toLowerCase();
      ctx.own = ownName;
      return { status: "ok", detail: `zalogowano jako @${ownName} (metoda: ${w.via})` };
    });
  });

  await step(`Autotest zapytań na @${TARGET}`, { ig: true }, async () => {
    const res = await job(`/api/selftest?username=${TARGET}`, ctx.session && !stopReason ? ctx.session : null);
    return fromJob(res, (r) => {
      selftestRows.push(...r.checks);
      // Odmowa zapytania bez sesji (limit IP) to nie błąd programu — także gdy test idzie bez sesji.
      const anonRefused = (c) => c.id === "public" && (c.status === "warn" || c.status === "fail") && ANON_REFUSED.has(c.code);
      ctx.anonRefused = r.checks.some(anonRefused);
      const bad = r.checks.filter((c) => c.status === "fail" && !anonRefused(c));
      const warn = r.checks.filter(anonRefused);
      const summary = r.checks.map((c) => `${c.id} ${c.status === "ok" ? "ok" : c.status === "skipped" ? "pominięty" : c.code || c.status}`).join(", ");
      if (bad.length) {
        const first = bad[0];
        // Limit albo checkpoint sesji w autoteście wstrzymuje też dalsze kroki z sesją.
        if (first.id !== "public" && SESSION_STOP[first.code]) stopReason = SESSION_STOP[first.code];
        return { status: "fail", detail: summary, error: { code: first.code, message: `${first.label}: ${first.message}`, hint: first.hint || "" } };
      }
      return { status: warn.length ? "warn" : "ok", detail: summary,
        error: warn.length ? { code: warn[0].code, message: `${warn[0].label}: ${warn[0].message}`, anonymous: true } : undefined };
    });
  });

  const noOwn = () => !ctx.own && "nie ustalono konta sesji";
  await step("Analiza własnego profilu (z sesją)", { ig: true, session: true, skipIf: noOwn }, async () => {
    const res = await job(`/api/profile?username=${ctx.own}&fresh=1`, ctx.session);
    return fromJob(res, (p) => ({ status: "ok", detail:
      `obserwujący ${num(p.profile.followers)}, obserwowani ${num(p.profile.following)}, posty ${num(p.profile.posts)} · wczytano ${p.posts.length} postów · konto ${p.profile.private ? "prywatne" : "publiczne"}` }));
  });

  await step(`Analiza @${TARGET} bez sesji`, { ig: true,
    skipIf: () => ctx.anonRefused && "Instagram już odmówił zapytaniu bez sesji w autoteście — kolejne tylko przedłużyłoby blokadę" }, async () => {
    const res = await job(`/api/profile?username=${TARGET}&fresh=1`, null);
    return fromJob(res, (p) => ({ status: "ok", detail: `obserwujący ${num(p.profile.followers)}, posty ${num(p.profile.posts)} · wczytano ${p.posts.length} postów` }), { anonymous: true });
  });

  for (const [type, label] of [["followers", "Lista obserwujących"], ["following", "Lista obserwowanych"]]) {
    await step(`${label} (limit ${LIMIT})`, { ig: true, session: true, skipIf: noOwn }, async () => {
      const res = await job(`/api/list?username=${ctx.own}&type=${type}&limit=${LIMIT}`, ctx.session);
      return fromJob(res, (l) => {
        const detail = `pobrano ${l.count} kont na ${l.pages} str.${l.truncated ? " (ucięte limitem)" : ""}${l.stopReason ? ` · ${l.stopReason}` : ""}`;
        return { status: "ok", detail };
      });
    });
  }

  await step(`Rolki @${TARGET}`, { ig: true, session: true }, async () => {
    const res = await job(`/api/reels/user?username=${TARGET}&limit=3`, ctx.session);
    return fromJob(res, (r) => {
      ctx.reel = r.reels[0] || null;
      if (!ctx.reel) return { status: "fail", detail: "Instagram nie zwrócił żadnej rolki", error: { code: "EMPTY_RESULT", message: `Brak rolek @${TARGET} w odpowiedzi.` } };
      return { status: "ok", detail: `${r.reels.length} rolek; najnowsza ${ctx.reel.code} · ${num(ctx.reel.likeCount)} polubień` };
    });
  });

  await step(`Polubienia rolki (limit ${LIMIT})`, { ig: true, session: true, skipIf: () => !ctx.reel && "brak rolki z poprzedniego kroku" }, async () => {
    const res = await job(`/api/reels/likers?reel=${ctx.reel.code}&limit=${LIMIT}`, ctx.session);
    return fromJob(res, (r) => {
      const n = r.likers.length;
      if (!n && (r.likerCount || 0) > 0) {
        return { status: "fail", detail: `0 osób, choć IG podaje ${num(r.likerCount)}`, error: { code: "EMPTY_RESULT", message: "Lista polubień jest pusta mimo polubień." } };
      }
      return { status: "ok", detail: `pobrano ${n} osób${r.truncated ? " (ucięte limitem)" : ""} · IG podaje łącznie ${num(r.likerCount)}` };
    });
  });

  await step(`Zmiany obserwujących: sprawdzenie (limit ${WATCH_LIMIT})`, { ig: true, session: true, skipIf: noOwn }, async () => {
    const before = await getJson(`/api/watch/reports?username=${ctx.own}`);
    ctx.prevReport = (before.body.reports || [])[0] || null;
    const res = await job(`/api/watch/check?username=${ctx.own}&lists=followers,following&limit=${WATCH_LIMIT}&account=${ctx.own}`, ctx.session);
    return fromJob(res, (w) => {
      ctx.newReport = w.report.html;
      ctx.pdf = w.report.pdf;
      const ch = (k) => (w.diff[k] ? `+${w.diff[k].added.length}/−${w.diff[k].removed.length}` : "—");
      const detail = `raport zapisany · zmiany od poprzedniego: obserwujący ${ch("followers")}, obserwowani ${ch("following")}` +
        `${w.previous ? "" : " (pierwszy raport)"} · PDF ${w.report.pdf ? "jest" : "brak"}`;
      if (!w.report.pdf) return { status: "warn", detail, error: { code: "NO_PDF", message: w.report.pdfError || "PDF nie powstał." } };
      return { status: "ok", detail };
    });
  });

  const noReport = () => !ctx.newReport && "brak raportu z poprzedniego kroku";
  await step("Zmiany obserwujących: pliki raportu", { session: true, skipIf: noReport }, async () => {
    const list = await getJson(`/api/watch/reports?username=${ctx.own}`);
    if (!(list.body.reports || []).some((r) => r.name === ctx.newReport)) {
      return { status: "fail", detail: "nowego raportu nie ma na liście", error: { code: "EMPTY_RESULT", message: "Raport nie pojawił się w /api/watch/reports." } };
    }
    const html = await fetch(`${BASE}/api/watch/file?name=${encodeURIComponent(ctx.newReport)}`);
    const size = (await html.arrayBuffer()).byteLength;
    if (html.status !== 200 || size < 500) {
      return { status: "fail", detail: `HTML: HTTP ${html.status}, ${size} B`, error: { code: "EMPTY_RESULT", message: "Plik HTML raportu jest pusty lub niedostępny." } };
    }
    let pdf = "";
    if (ctx.pdf) {
      const r = await fetch(`${BASE}/api/watch/file?name=${encodeURIComponent(ctx.pdf)}`);
      const head = Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString();
      if (head !== "%PDF-") return { status: "fail", detail: "PDF uszkodzony", error: { code: "EMPTY_RESULT", message: "Plik PDF nie zaczyna się od %PDF-." } };
      pdf = " · PDF poprawny";
    }
    return { status: "ok", detail: `na liście raportów · HTML ${Math.round(size / 1024)} KB${pdf}` };
  });

  await step("Zmiany obserwujących: porównanie z poprzednim raportem", { session: true,
    skipIf: () => noReport() || (!ctx.prevReport && "to pierwszy raport tego konta") }, async () => {
    const r = await getJson(`/api/watch/compare?a=${encodeURIComponent(ctx.prevReport.name)}&b=${encodeURIComponent(ctx.newReport)}`);
    if (!r.body.ok) return { status: "fail", detail: r.body.error && r.body.error.message, error: { code: "EMPTY_RESULT", message: (r.body.error && r.body.error.message) || "Porównanie nie działa." } };
    const d = r.body.diff;
    const ch = (k) => (d[k] ? `+${d[k].added.length}/−${d[k].removed.length}${d[k].truncated ? " (w porównanym zakresie)" : ""}` : "—");
    return { status: "ok", detail: `od ${new Date(r.body.from).toLocaleString("pl-PL")}: obserwujący ${ch("followers")}, obserwowani ${ch("following")}` };
  });

  if (ctx.newReport && !KEEP) {
    await step("Sprzątanie raportu testowego", { session: true }, async () => {
      await getJson(`/api/watch/delete?name=${encodeURIComponent(ctx.newReport)}`);
      const list = await getJson(`/api/watch/reports?username=${ctx.own}`);
      const left = (list.body.reports || []).some((r) => r.name === ctx.newReport);
      return left ? { status: "fail", detail: "raport nadal jest na liście", error: { code: "EMPTY_RESULT", message: "Usuwanie raportu nie działa." } }
        : { status: "ok", detail: "raport testowy usunięty (zostaw go opcją --keep-report)" };
    });
  }

  await step("Magazyn danych", {}, async () => {
    const r = await getJson("/api/db/info");
    if (!r.body.ok) return { status: "fail", detail: "brak odpowiedzi", error: { code: "EMPTY_RESULT", message: "/api/db/info nie działa." } };
    return { status: "ok", detail: `${r.body.mode || "baza"}${r.body.file ? ` · ${path.basename(r.body.file)}` : ""} · ${Math.round((r.body.size || 0) / 1024)} KB` };
  });
}

main().then(() => finish(false), (e) => {
  results.push({ label: "Uruchomienie testu", status: "fail", detail: e.message, error: { code: "TEST_SCRIPT", message: e.message } });
  finish(false);
});
