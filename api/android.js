"use strict";

/* ----------------------------------------------------------------------------
 * Emulator Androida / telefon przez ADB: automatyczne przeglądanie
 * Rolki → „Znajomi” w aplikacji Instagram i zapis, kto ze znajomych co
 * polubił / udostępnił / skomentował (tak jak IG pokazuje to nad rolką).
 *
 *  • adb wykrywane z OSINT_ADB, PATH albo domyślnej lokalizacji Android SDK,
 *  • ekran czytany przez `uiautomator dump` (drzewo widoków XML),
 *  • przewijanie `input swipe` z nieregularną pauzą (jak człowiek oglądający),
 *  • link do rolki: Udostępnij → „Kopiuj link” → schowek emulatora
 *    synchronizowany ze schowkiem komputera (domyślnie włączone w emulatorze);
 *    jeśli się nie uda, link można uzupełnić później z sesji IG (po autorze),
 *  • zrzut ekranu każdej rolki ze znajomym jako dowód.
 *
 * Logowanie do IG robisz SAM w oknie emulatora — moduł nie dotyka haseł.
 * Nie wykonuje też żadnych akcji na koncie (bez lajków, bez obserwowania).
 * -------------------------------------------------------------------------- */

const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const directory = require("./emu-directory");

const IG_PACKAGE = "com.instagram.android";
const SERIAL = /^[A-Za-z0-9._:-]{1,64}$/;
const AVD = /^[A-Za-z0-9._-]{1,80}$/;
const USERNAME = /^[a-z0-9._]{1,30}$/i;
const DATA_DIR = process.env.OSINT_DATA_DIR || path.join(os.homedir(), ".osint-ig");
const EMU_DIR = path.join(DATA_DIR, "emulator");
const SHOTS = path.join(EMU_DIR, "shots");
const RESULTS = path.join(EMU_DIR, "results.json");
const META = path.join(EMU_DIR, "meta.json");
const COMMENTS = path.join(EMU_DIR, "comments.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

/* --------------------------------- adb ----------------------------------- */

function sdkCandidates(tool) {
  const exe = process.platform === "win32" ? `${tool}.exe` : tool;
  const sub = tool === "adb" ? "platform-tools" : "emulator";
  const roots = [
    process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Android", "Sdk"),
    path.join(os.homedir(), "Library", "Android", "sdk"),
    path.join(os.homedir(), "Android", "Sdk"),
  ].filter(Boolean);
  return roots.map((r) => path.join(r, sub, exe));
}

function findTool(tool) {
  const env = tool === "adb" ? process.env.OSINT_ADB : process.env.OSINT_EMULATOR;
  if (env) return env;
  for (const c of sdkCandidates(tool)) if (fs.existsSync(c)) return c;
  return tool; // z PATH
}

let runFile = (file, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: opts.timeout || 20000, maxBuffer: 32 * 1024 * 1024, encoding: opts.binary ? "buffer" : "utf8", windowsHide: true },
    (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || "").slice(0, 500);
        return reject(err);
      }
      resolve(stdout);
    });
});

/** Podmiana wykonawcy (testy). */
function setRunner(fn) { runFile = fn; }

function adb(serial, args, opts) {
  return runFile(findTool("adb"), serial ? ["-s", serial, ...args] : args, opts);
}

async function adbInfo() {
  const file = findTool("adb");
  try {
    const v = await runFile(file, ["version"], { timeout: 8000 });
    return { ok: true, path: file, version: String(v).split(/\r?\n/)[0] };
  } catch (e) {
    return { ok: false, path: file, error: e.code === "ENOENT" ? "Nie znaleziono adb" : e.message };
  }
}

async function listDevices() {
  const out = await adb(null, ["devices", "-l"], { timeout: 8000 });
  return String(out).split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [serial, state, ...rest] = l.split(/\s+/);
    const model = (rest.find((x) => x.startsWith("model:")) || "").slice(6);
    return { serial, state, model: model.replace(/_/g, " "), emulator: serial.startsWith("emulator-") };
  });
}

async function listAvds() {
  try {
    const out = await runFile(findTool("emulator"), ["-list-avds"], { timeout: 10000 });
    return String(out).split(/\r?\n/).map((s) => s.trim()).filter((s) => AVD.test(s));
  } catch {
    return [];
  }
}

function launchAvd(name) {
  if (!AVD.test(name || "")) throw new Error("Niepoprawna nazwa AVD.");
  const child = spawn(findTool("emulator"), ["-avd", name], { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", () => {});
  child.unref();
}

/** Czeka, aż emulator wystartuje (adb widzi urządzenie i Android zgłasza boot_completed). */
async function waitForBoot(timeoutMs = 180000, prefer) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const devs = (await listDevices()).filter((d) => d.state === "device" && (!prefer || d.serial === prefer));
      for (const d of devs) {
        const v = String(await adb(d.serial, ["shell", "getprop", "sys.boot_completed"], { timeout: 8000 })).trim();
        if (v === "1") return d.serial;
      }
    } catch { /* adb jeszcze nie gotowe */ }
    await sleep(3000);
  }
  throw new Error(`Emulator nie wystartował w ${Math.round(timeoutMs / 1000)} s.`);
}

/** Zamyka emulator (tylko emulator-XXXX; telefonu nie wyłączamy). */
async function killEmulator(serial) {
  if (!/^emulator-\d+$/.test(serial || "")) return false;
  await adb(serial, ["emu", "kill"], { timeout: 10000 }).catch(() => {});
  return true;
}

function checkSerial(serial) {
  if (!SERIAL.test(serial || "")) throw new Error("Niepoprawny identyfikator urządzenia.");
  return serial;
}

/* ---------------------------- Odczyt ekranu (XML) ---------------------------- */

function decodeXml(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&");
}

/** Węzły drzewa uiautomator (w kolejności dokumentu). */
function parseNodes(xml) {
  const nodes = [];
  const re = /<node\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(String(xml || "")))) {
    const attrs = {};
    for (const a of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = decodeXml(a[2]);
    const b = (attrs.bounds || "").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    nodes.push({
      text: (attrs.text || "").trim(),
      desc: (attrs["content-desc"] || "").trim(),
      id: attrs["resource-id"] || "",
      cls: attrs.class || "",
      clickable: attrs.clickable === "true",
      bounds: b ? [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])] : null,
    });
  }
  return nodes;
}

const VERBS = [
  [/^(polubi\p{L}*|liked|lubi to)$/iu, "polubił"],
  [/^(udostępni\p{L}*|shared|reposted|repostował\p{L}*|opublikował\p{L}* ponownie)$/iu, "udostępnił"],
  [/^(skomentowa\p{L}*|commented)$/iu, "skomentował"],
  [/^(wysła\p{L}*|sent)$/iu, "wysłał"],
];
const VERB_RE = "(polubi\\p{L}*|liked|lubi to|udostępni\\p{L}*|shared|reposted|repostował\\p{L}*|skomentowa\\p{L}*|commented|wysła\\p{L}*|sent)";

function actionOf(verb) {
  for (const [re, a] of VERBS) if (re.test(verb)) return a;
  return "inne";
}

/** Rozbija „ala_k, ola i 2 inne osoby” na osoby + liczbę pozostałych. */
function splitActors(raw) {
  let others = 0;
  let s = raw.replace(/^@/, "").trim();
  const o = s.match(/\s+(?:i|and|oraz)\s+(\d+)\s+(?:inn\w*|others?|osob\w*)(?:\s+os[oó]b\w*)?\s*$/i);
  if (o) { others = Number(o[1]); s = s.slice(0, o.index); }
  const parts = s.split(/\s*,\s*|\s+(?:i|and|oraz)\s+/i).map((x) => x.replace(/^@/, "").trim()).filter(Boolean);
  return { actors: parts.filter((p) => p.length <= 60), others };
}

/**
 * Szuka na ekranie informacji „kto ze znajomych co zrobił” (PL i EN).
 * Zwraca listę { actor, isUsername, action, others, sourceText }.
 */
function parseSocial(texts) {
  const out = [];
  const seen = new Set();
  const push = (raw, verb, src) => {
    const { actors, others } = splitActors(raw);
    for (const a of actors) {
      const key = `${a.toLowerCase()}|${actionOf(verb)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const nick = USERNAME.test(a) && a === a.toLowerCase();
      out.push({ actor: a, isUsername: nick, action: actionOf(verb), others, sourceText: src.slice(0, 200) });
    }
  };
  for (const t of texts) {
    if (!t || t.length > 200) continue;
    let m = t.match(new RegExp(`^(?:polubione przez|liked by|lubi to:?|udostępnione przez|shared by)\\s+(.+?)\\.?$`, "i"));
    if (m) { push(m[1], /^(udostępn|shared)/i.test(t) ? "shared" : "liked", t); continue; }
    m = t.match(new RegExp(`^(.{1,120}?)\\s+${VERB_RE}(?:\\s|\\.|$)`, "iu"));
    if (m && !/^(ty|you|nikt|nobody)$/i.test(m[1].trim())) push(m[1], m[2], t);
  }
  return out;
}

const FOLLOW = /^(obserwuj|follow|obserwujesz|following)$/i;

/** Wyciąga z ekranu rolki: autora, opis, osoby-znajomych i sygnał „koniec listy”. */
function parseScreen(xml) {
  const nodes = parseNodes(xml);
  const texts = [];
  for (const n of nodes) { if (n.text) texts.push(n.text); if (n.desc && n.desc !== n.text) texts.push(n.desc); }

  let owner = "";
  const byId = nodes.find((n) => /(clips_author_username|author_username|row_feed_photo_profile_name|reel_viewer_title|username)/i.test(n.id) && USERNAME.test(n.text || n.desc));
  if (byId) owner = (byId.text || byId.desc).toLowerCase();
  if (!owner) {
    for (let i = 0; i < nodes.length - 1 && !owner; i++) {
      const t = nodes[i].text || nodes[i].desc;
      if (USERNAME.test(t) && nodes.slice(i + 1, i + 4).some((n) => FOLLOW.test(n.text || n.desc))) owner = t.toLowerCase();
    }
  }
  if (!owner) {
    const d = texts.map((t) => t.match(/^(?:zdjęcie profilowe użytkownika|profile picture of|profile picture)\s+@?([a-z0-9._]{1,30})/i)).find(Boolean);
    if (d) owner = d[1].toLowerCase();
  }

  const social = parseSocial(texts).filter((s) => s.actor.toLowerCase() !== owner);
  const capNode = nodes.find((n) => /caption/i.test(n.id) && (n.text || n.desc).length > 0);
  const caption = (capNode ? capNode.text || capNode.desc : texts.filter((t) => t.length > 25 && !social.some((s) => s.sourceText === t))
    .sort((a, b) => b.length - a.length)[0] || "").slice(0, 300);
  const end = texts.some((t) => /(to już wszystko|jesteś na bieżąco|you're all caught up|you've caught up|no more reels)/i.test(t));
  const igForeground = nodes.some((n) => n.id.startsWith(IG_PACKAGE));
  return { owner, caption, social, end, igForeground, nodes };
}

/* ------------------------------ Komentarze (ekran) ------------------------------ */

const REL_TIME = /^(?:(\d+)\s*(s|sek\.?|sekund\p{L}*|m|min\.?|minut\p{L}*|h|godz\.?|godzin\p{L}*|d|dni|dzień|w|tydz\.?|tygodni\p{L}*)|teraz|now|just now)$/iu;
const NOT_COMMENT = /^(odpowiedz|reply|zobacz tłumaczenie|see translation|ukryj odpowiedzi|wyświetl \d+|view \d+|lubię to!?|like|\d+ polubie\p{L}*|\d+ likes?|autor|author|przypięte|pinned|edytowano|edited|komentarze|comments)$/iu;

/** „2 godz.” → przybliżony czas ISO (względem `now`). */
function relativeToIso(t, now = Date.now()) {
  const m = String(t || "").trim().match(REL_TIME);
  if (!m) return null;
  if (!m[1]) return new Date(now).toISOString();
  const n = Number(m[1]);
  const u = m[2].toLowerCase();
  const mult = /^(s|sek)/.test(u) ? 1e3 : /^(m|min)/.test(u) ? 6e4 : /^(h|godz)/.test(u) ? 36e5 : /^(d|dni|dzień)/.test(u) ? 864e5 : 6048e5;
  return new Date(now - n * mult).toISOString();
}

/**
 * Komentarze z otwartego okna komentarzy: [{ username, text, at, approx }].
 * Obsługuje oba układy IG: „nick treść” w jednym polu i nick + treść w osobnych.
 */
function parseComments(xml, now = Date.now()) {
  const nodes = parseNodes(xml).filter((n) => n.text || n.desc);
  const out = [];
  const seen = new Set();
  const timeAfter = (i) => {
    for (const n of nodes.slice(i + 1, i + 5)) { const iso = relativeToIso(n.text || n.desc, now); if (iso) return iso; }
    return null;
  };
  const add = (username, text, i) => {
    const u = username.toLowerCase();
    const t = text.trim().slice(0, 1000);
    if (!t || NOT_COMMENT.test(t) || REL_TIME.test(t)) return;
    const k = `${u}|${t}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ username: u, text: t, at: timeAfter(i), approx: true });
  };
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const t = n.text || n.desc;
    if (/comment/i.test(n.id)) {
      const m = t.match(/^([a-z0-9._]{1,30})\s+([\s\S]+)$/);
      if (m && !/(textview_comment_username|comment_username)/i.test(n.id)) { add(m[1], m[2], i); continue; }
    }
    if (/^[a-z0-9._]{1,30}$/.test(t) && /(comment|username)/i.test(n.id)) {
      const next = nodes.slice(i + 1, i + 3).find((x) => { const v = x.text || x.desc; return v && !REL_TIME.test(v) && !NOT_COMMENT.test(v) && !/^[a-z0-9._]{1,30}$/.test(v); });
      if (next) add(t, next.text || next.desc, i);
    }
  }
  return out;
}

/** Otwiera komentarze rolki, czyta do `pages` ekranów, zamyka. Zwraca komentarze. */
async function readCommentsOnScreen(serial, nodes, size, pages = 2) {
  const btn = nodes.find((n) => n.bounds && /^(komentarz|komentarze|comment|comments)\b/i.test(n.desc || n.text));
  if (!btn) return { opened: false, comments: [] };
  await tap(serial, ...center(btn.bounds));
  await sleep(rand(1400, 2200));
  const all = [];
  const keys = new Set();
  for (let p = 0; p < pages; p++) {
    const xml = await dumpXml(serial);
    if (!parseNodes(xml).some((n) => n.id.startsWith(IG_PACKAGE))) break;
    let fresh = 0;
    for (const c of parseComments(xml)) {
      const k = `${c.username}|${c.text}`;
      if (!keys.has(k)) { keys.add(k); all.push(c); fresh++; }
    }
    if (!fresh || p === pages - 1) break;
    // Przewijanie wewnątrz arkusza komentarzy (dolna część ekranu).
    const x = Math.round(size.w * 0.5);
    await adb(serial, ["shell", "input", "swipe", String(x), String(Math.round(size.h * 0.8)), String(x), String(Math.round(size.h * 0.45)), String(Math.round(rand(250, 400)))]);
    await sleep(rand(900, 1500));
  }
  await back(serial); // zamyka arkusz komentarzy (klawiatura nie jest otwierana)
  await sleep(rand(700, 1100));
  return { opened: true, comments: all };
}

function center(b) { return [Math.round((b[0] + b[2]) / 2), Math.round((b[1] + b[3]) / 2)]; }
function findNode(nodes, re) { return nodes.find((n) => n.bounds && (re.test(n.text) || re.test(n.desc))); }

/* ------------------------------ Akcje na urządzeniu ------------------------------ */

async function dumpXml(serial) {
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try {
      // Odtwarzane wideo bywa „nie-idle” dla uiautomatora — ponawiamy z wersją skompresowaną.
      // Na zmianę: wypis na /dev/tty (szybciej) i zapis do pliku + odczyt (działa wszędzie).
      let xml;
      if (i % 2 === 0) {
        xml = String(await adb(serial, ["exec-out", "uiautomator", "dump", ...(i ? ["--compressed"] : []), "/dev/tty"], { timeout: 25000 }));
      } else {
        await adb(serial, ["shell", "uiautomator", "dump", "--compressed", "/sdcard/osint_ui.xml"], { timeout: 25000 });
        xml = String(await adb(serial, ["exec-out", "cat", "/sdcard/osint_ui.xml"], { timeout: 15000 }));
      }
      const s = xml.indexOf("<?xml");
      const e = xml.lastIndexOf("</hierarchy>");
      if (s >= 0 && e > s) return xml.slice(s, e + 12);
      lastErr = new Error(xml.trim().slice(0, 200) || "pusty zrzut");
    } catch (e) { lastErr = e; }
    await sleep(700 + i * 500);
  }
  throw new Error(`Nie udało się odczytać ekranu (uiautomator): ${lastErr && lastErr.message}`);
}

async function screenSize(serial) {
  const out = String(await adb(serial, ["shell", "wm", "size"], { timeout: 8000 }));
  const m = out.match(/Override size:\s*(\d+)x(\d+)/) || out.match(/Physical size:\s*(\d+)x(\d+)/);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 1080, h: 2340 };
}

const tap = (serial, x, y) => adb(serial, ["shell", "input", "tap", String(x), String(y)]);
const back = (serial) => adb(serial, ["shell", "input", "keyevent", "4"]);

async function swipeUp(serial, size) {
  const x = Math.round(size.w * rand(0.42, 0.58));
  const y1 = Math.round(size.h * rand(0.72, 0.8));
  const y2 = Math.round(size.h * rand(0.18, 0.26));
  await adb(serial, ["shell", "input", "swipe", String(x), String(y1), String(x + Math.round(rand(-30, 30))), String(y2), String(Math.round(rand(220, 420)))]);
}

async function screencap(serial) {
  return adb(serial, ["exec-out", "screencap", "-p"], { binary: true, timeout: 20000 });
}

/** Schowek komputera (emulator synchronizuje go ze schowkiem Androida). */
async function hostClipboard() {
  const tries = process.platform === "win32" ? [["powershell", ["-NoProfile", "-Command", "Get-Clipboard"]]]
    : process.platform === "darwin" ? [["pbpaste", []]]
      : [["wl-paste", ["-n"]], ["xclip", ["-o", "-selection", "clipboard"]], ["xsel", ["-b", "-o"]]];
  for (const [f, a] of tries) {
    try { return String(await runFile(f, a, { timeout: 5000 })).trim(); } catch { /* następny */ }
  }
  return "";
}

const REEL_LINK = /https?:\/\/(?:www\.)?instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:reels?|p)\/[A-Za-z0-9_-]+\/?/;

/** Udostępnij → Kopiuj link → odczyt schowka. Zwraca link albo "". */
async function copyReelLink(serial, nodes) {
  const share = findNode(nodes, /^(udostępnij|share|wyślij|send)\b/i);
  if (!share) return "";
  const before = await hostClipboard();
  await tap(serial, ...center(share.bounds));
  await sleep(rand(900, 1400));
  const sheet = parseNodes(await dumpXml(serial));
  const copy = findNode(sheet, /^(kopiuj link|copy link)$/i);
  if (!copy) { await back(serial); return ""; }
  await tap(serial, ...center(copy.bounds));
  await sleep(rand(700, 1100));
  const after = await hostClipboard();
  // Arkusz zwykle zamyka się sam; gdy nie — cofamy.
  const still = parseNodes(await dumpXml(serial).catch(() => ""));
  if (findNode(still, /^(kopiuj link|copy link)$/i)) await back(serial);
  const m = after && after !== before ? after.match(REEL_LINK) : after.match(REEL_LINK);
  return m ? m[0].replace(/\/?$/, "/").replace(/\/reels\//, "/reel/") : "";
}

/** Uruchamia IG i przechodzi do Rolki → Znajomi. */
async function openFriendsReels(serial, log) {
  await adb(serial, ["shell", "monkey", "-p", IG_PACKAGE, "-c", "android.intent.category.LAUNCHER", "1"]);
  await sleep(4000);
  let nodes = parseNodes(await dumpXml(serial));
  if (!nodes.some((n) => n.id.startsWith(IG_PACKAGE))) throw new Error("Instagram nie jest na ekranie — czy jest zainstalowany w emulatorze?");
  if (findNode(nodes, /^(zaloguj się|log in|utwórz nowe konto|create new account)$/i)) {
    throw new Error("Instagram w emulatorze nie jest zalogowany. Zaloguj się ręcznie w oknie emulatora i uruchom ponownie.");
  }
  const reels = nodes.find((n) => n.bounds && /^(reels|rolki)$/i.test(n.desc || n.text));
  if (!reels) throw new Error("Nie znaleziono przycisku Rolki na dolnym pasku. Otwórz Rolki → Znajomi ręcznie i zaznacz „karta już otwarta”.");
  await tap(serial, ...center(reels.bounds));
  log("Otworzono Rolki.");
  await sleep(2500);
  nodes = parseNodes(await dumpXml(serial));
  const friends = findNode(nodes, /^(znajomi|friends)$/i);
  if (!friends) throw new Error("Nie znaleziono karty „Znajomi” w Rolkach (IG mógł jej nie włączyć temu kontu). Otwórz ją ręcznie i zaznacz „karta już otwarta”.");
  await tap(serial, ...center(friends.bounds));
  log("Otworzono kartę Znajomi.");
  await sleep(3000);
}

/* ---------------------------------- Wyniki ---------------------------------- */

// Wyniki i komentarze: baza SQLite (api/db.js), na starszym Node — pliki JSON jak dawniej.
const store = require("./db");
let items = [];
const itemsDb = store.collection("emu_items", { file: RESULTS, shape: "array", keyOf: (i) => i.id, setKey: (i, k) => { i.id = k; }, snapshot: () => items });
items = itemsDb.load();

let meta = { lastRunEndedAt: null };
try { meta = { ...meta, ...JSON.parse(fs.readFileSync(META, "utf8")) }; } catch { /* brak */ }
function saveMeta() {
  try { fs.mkdirSync(EMU_DIR, { recursive: true }); fs.writeFileSync(META, JSON.stringify(meta)); } catch { /* nieistotne */ }
}

/** Komentarze znajomych per rolka: { [reelKey]: [{ username, text, at, approx, source, firstSeenAt }] }. */
let comments = {};
const commentsDb = store.collection("emu_comments", { file: COMMENTS, shape: "map", snapshot: () => comments });
comments = commentsDb.load();
/** Zapis komentarzy: jednej rolki (reelKey) albo wszystkich. */
function saveComments(reelKey) {
  try {
    if (reelKey) commentsDb.put(reelKey, comments[reelKey]);
    else commentsDb.replace(comments);
  } catch (e) { pushLog(`Nie zapisano komentarzy: ${e.message}`, "warn"); }
}

/**
 * Dopisuje komentarze do rolki. Dokładny czas (z API) zastępuje przybliżony (z ekranu).
 * Zwraca liczbę nowych komentarzy.
 */
function addComments(reelKey, list, source) {
  const cur = comments[reelKey] || (comments[reelKey] = []);
  let added = 0;
  for (const c of list) {
    const ex = cur.find((x) => x.username === c.username && x.text === c.text);
    if (ex) {
      if (c.at && (!ex.at || (ex.approx && !c.approx))) { ex.at = c.at; ex.approx = !!c.approx; ex.source = source; }
      continue;
    }
    cur.push({ username: c.username, text: c.text, at: c.at || null, approx: !!c.approx, source, firstSeenAt: new Date().toISOString() });
    added++;
  }
  saveComments(reelKey);
  return added;
}

/** Czy komentarz jest od znajomego: osoba z tej rolki albo ze słownika obserwowanych. */
function friendFilter(reelKey, extra = []) {
  const actors = new Set(extra);
  for (const it of items) if (it.reelKey === reelKey && it.username) actors.add(it.username);
  return (u) => actors.has(u) || directory.isKnown(u);
}

/** Uzupełnia nick dla nazwy z ekranu (słownik imion + aliasy). */
function applyResolution(it) {
  const r = directory.resolve(it.actor);
  it.username = r.username || "";
  it.resolveMethod = r.method;
  it.candidates = r.candidates;
  return it;
}

/** Ponowne dopasowanie wszystkich wpisów (po zmianie słownika). Zwraca liczbę rozpoznanych. */
function reresolveAll() {
  for (const it of items) applyResolution(it);
  saveItems();
  return items.filter((i) => i.username).length;
}

/** Zapis wyników: podanych wpisów (przyrostowo) albo wszystkich. */
function saveItems(changed) {
  try {
    if (changed) itemsDb.put(changed.map((i) => [i.id, i]));
    else itemsDb.replace(items);
  } catch (e) { pushLog(`Nie zapisano wyników na dysk: ${e.message}`, "warn"); }
}

function shotPath(id) {
  if (!/^[a-f0-9]{16}$/.test(id || "")) return null;
  return path.join(SHOTS, `${id}.png`);
}

function clearItems() {
  items = [];
  saveItems();
  comments = {};
  saveComments();
  try { for (const f of fs.readdirSync(SHOTS)) if (f.endsWith(".png")) fs.unlinkSync(path.join(SHOTS, f)); } catch { /* brak katalogu */ }
}

function setLink(reelKey, link) {
  if (!REEL_LINK.test(link || "")) throw new Error("To nie jest link do rolki.");
  let n = 0;
  const changed = [];
  for (const it of items) if (it.reelKey === reelKey) { it.link = link; it.linkSource = "ręcznie/uzupełniony"; n++; changed.push(it); }
  if (n) saveItems(changed);
  return n;
}

/* --------------------------------- Przebieg --------------------------------- */

const run = { running: false, phase: "bezczynny", serial: "", startedAt: null, scanned: 0, withFriends: 0, found: 0, dupStreak: 0, stopReason: "", error: "", log: [] };
let stopFlag = false;
let runPromise = Promise.resolve();

function pushLog(msg, level = "info") {
  run.log.push({ at: new Date().toISOString(), level, msg });
  if (run.log.length > 300) run.log.splice(0, run.log.length - 300);
}

function status() {
  return { ...run, log: run.log.slice(-80), total: items.length, dataDir: EMU_DIR };
}

/** Czeka na zakończenie bieżącego przeglądania. */
function waitIdle() { return runPromise; }

function stop() { stopFlag = true; if (run.running) run.phase = "zatrzymywanie…"; }

/**
 * Główna pętla. opts: { serial, max, openTab, copyLinks, minWait, maxWait }.
 * Nie czeka na zakończenie — postęp czyta front przez status().
 */
function start(opts) {
  if (run.running) throw new Error("Przeglądanie już trwa.");
  const serial = checkSerial(opts.serial);
  const max = Math.min(Math.max(1, Number(opts.max) || 50), 1000);
  const minWait = Math.min(Math.max(1500, Number(opts.minWait) || 4000), 60000);
  const maxWait = Math.min(Math.max(minWait + 500, Number(opts.maxWait) || 11000), 120000);
  stopFlag = false;
  Object.assign(run, { running: true, phase: "start", serial, startedAt: new Date().toISOString(), scanned: 0, withFriends: 0, found: 0, comments: 0, dupStreak: 0, stopReason: "", error: "", endedAt: null, log: [] });
  pushLog(`Start na ${serial}: do ${max} rolek, pauza ${minWait / 1000}–${maxWait / 1000} s${opts.copyLinks ? ", kopiowanie linków" : ""}${opts.readComments ? ", czytanie komentarzy" : ""}.`);

  const likedAfter = meta.lastRunEndedAt;
  runPromise = (async () => {
    const seen = new Set();
    try {
      const size = await screenSize(serial);
      if (opts.openTab) { run.phase = "otwieranie Rolki → Znajomi"; await openFriendsReels(serial, pushLog); }
      while (!stopFlag && run.scanned < max) {
        run.phase = `czytanie ekranu (rolka ${run.scanned + 1})`;
        const xml = await dumpXml(serial);
        const screen = parseScreen(xml);
        if (!screen.igForeground) throw new Error("Instagram nie jest na pierwszym planie — przerwano, żeby nie klikać w inną aplikację.");
        const reelKey = createHash("sha1").update(`${screen.owner}|${screen.caption.slice(0, 120)}`).digest("hex").slice(0, 16);
        if (seen.has(reelKey) && (screen.owner || screen.caption)) {
          run.dupStreak++;
          if (run.dupStreak >= 4) { run.stopReason = "ta sama rolka kilka razy — koniec listy albo przewijanie nie działa"; break; }
        } else {
          run.dupStreak = 0;
          seen.add(reelKey);
          run.scanned++;
          if (screen.social.length) {
            run.withFriends++;
            let link = "";
            if (opts.copyLinks) {
              run.phase = "kopiowanie linku";
              link = await copyReelLink(serial, screen.nodes).catch((e) => { pushLog(`Link: ${e.message}`, "warn"); return ""; });
            }
            let screenComments = [];
            if (opts.readComments) {
              run.phase = "czytanie komentarzy";
              const actorNicks = screen.social.map((s) => directory.resolve(s.actor).username).filter(Boolean);
              try {
                const r = await readCommentsOnScreen(serial, screen.nodes, size, Math.min(Math.max(1, Number(opts.commentPages) || 2), 6));
                const isFriend = friendFilter(reelKey, actorNicks);
                screenComments = r.comments.filter((c) => isFriend(c.username));
                if (!r.opened) pushLog("Nie znaleziono przycisku komentarzy.", "warn");
                if (r.opened) {
                  const hasReelUi = (sc) => sc.nodes.some((n) => /^(komentarz|komentarze|comment|comments)\b/i.test(n.desc || n.text));
                  let after = await dumpXml(serial).then(parseScreen);
                  if (after.igForeground && !hasReelUi(after) && parseComments(after.nodes.length ? await dumpXml(serial) : "").length) {
                    await back(serial); // arkusz nadal otwarty — drugie cofnięcie
                    await sleep(900);
                    after = await dumpXml(serial).then(parseScreen);
                  }
                  if (!after.igForeground) throw new Error("Po zamknięciu komentarzy Instagram nie jest na ekranie.");
                  if (!hasReelUi(after)) throw new Error("Po zamknięciu komentarzy Instagram nie pokazuje rolki — przerwano, żeby nie przewijać innego ekranu.");
                }
              } catch (e) { if (/Instagram nie (jest|pokazuje)/.test(e.message)) throw e; pushLog(`Komentarze: ${e.message}`, "warn"); }
            }
            const id = reelKey;
            try {
              const png = await screencap(serial);
              fs.mkdirSync(SHOTS, { recursive: true });
              fs.writeFileSync(path.join(SHOTS, `${id}.png`), png);
            } catch (e) { pushLog(`Zrzut ekranu: ${e.message}`, "warn"); }
            const at = new Date().toISOString();
            const changed = [];
            for (const s of screen.social) {
              const dup = items.find((x) => x.reelKey === reelKey && x.actor === s.actor && x.action === s.action);
              if (dup) { dup.lastSeenAt = at; dup.sightings = (dup.sightings || 1) + 1; if (link && !dup.link) dup.link = link; changed.push(dup); continue; }
              items.push(applyResolution({ id: `${reelKey}-${Date.now().toString(36)}-${items.length}`, reelKey, shot: id, seenAt: at, lastSeenAt: at,
                likedAfter, sightings: 1, device: serial,
                actor: s.actor, isUsername: s.isUsername, action: s.action, others: s.others, sourceText: s.sourceText,
                owner: screen.owner, caption: screen.caption, link, linkSource: link ? "kopiuj link" : "" }));
              changed.push(items[items.length - 1]);
              run.found++;
            }
            saveItems(changed);
            if (screenComments.length) {
              addComments(reelKey, screenComments, "ekran");
              run.comments = (run.comments || 0) + screenComments.length;
              pushLog(`Komentarze znajomych: ${screenComments.map((c) => `@${c.username}: „${c.text.slice(0, 60)}”`).join("; ")}`, "ok");
            }
            pushLog(`@${screen.owner || "?"}: ${screen.social.map((s) => { const u = directory.resolve(s.actor).username; return `${s.actor}${u && u !== s.actor ? ` (@${u})` : ""} ${s.action}`; }).join(", ")}${link ? ` · ${link}` : ""}`, "ok");
          } else {
            pushLog(`@${screen.owner || "?"}: brak informacji o znajomych na ekranie.`);
          }
        }
        if (screen.end) { run.stopReason = "Instagram: koniec rolek od znajomych"; break; }
        if (stopFlag || run.scanned >= max) break;
        const wait = rand(minWait, maxWait);
        run.phase = `oglądanie ${Math.round(wait / 1000)} s`;
        const until = Date.now() + wait;
        while (!stopFlag && Date.now() < until) await sleep(250);
        if (stopFlag) break;
        run.phase = "przewijanie";
        await swipeUp(serial, size);
        await sleep(rand(1200, 2000));
      }
      if (!run.stopReason) run.stopReason = stopFlag ? "zatrzymano ręcznie" : `osiągnięto limit ${max} rolek`;
    } catch (e) {
      run.error = e.message;
      run.stopReason = "błąd";
      pushLog(e.message, "error");
    } finally {
      run.running = false;
      run.phase = "bezczynny";
      run.endedAt = new Date().toISOString();
      if (run.scanned > 0) { meta.lastRunEndedAt = run.endedAt; saveMeta(); }
      pushLog(`Koniec: ${run.scanned} rolek, ${run.withFriends} ze znajomymi, ${run.found} nowych wpisów (${run.stopReason}).`);
    }
  })();
  return status();
}

/** Diagnostyka: teksty z bieżącego ekranu i wynik parsera (do dostrajania pod wersję IG). */
async function diagnose(serial) {
  const xml = await dumpXml(checkSerial(serial));
  const s = parseScreen(xml);
  return {
    owner: s.owner, caption: s.caption, social: s.social, end: s.end, igForeground: s.igForeground,
    nodes: s.nodes.filter((n) => n.text || n.desc).map((n) => ({ text: n.text, desc: n.desc, id: n.id.replace(`${IG_PACKAGE}:id/`, "") })).slice(0, 400),
  };
}

module.exports = {
  adbInfo, listDevices, listAvds, launchAvd, checkSerial, screencap, start, stop, status, diagnose,
  getItems: () => items, getComments: () => comments, addComments, friendFilter, clearItems, setLink, shotPath, waitIdle, waitForBoot, killEmulator, reresolveAll, directory,
  // testy
  parseNodes, parseSocial, parseScreen, parseComments, relativeToIso, splitActors, setRunner, REEL_LINK,
};
