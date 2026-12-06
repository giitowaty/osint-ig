"use strict";

/* ----------------------------------------------------------------------------
 * Analiza AI zebranego śladu jednej osoby (na żądanie, po przeglądaniu).
 *
 * Dla każdej rolki, przy której emulator zauważył tę osobę:
 *   1. dane rolki z sesji IG (pełny opis, muzyka, lokalizacja, alt-tekst IG,
 *      adres wideo) — tylko gdy jest link i sesja,
 *   2. wideo w najniższej jakości → ffmpeg: kilka klatek + ścieżka audio,
 *   3. transkrypcja mowy (whisper.cpp albo openai-whisper, lokalnie),
 *   4. tekst z klatek (OCR: tesseract, a bez niego — model z obrazem),
 *   5. lokalny model w Ollama (obraz + tekst) → tematy z listy, tagi, rodzaj,
 *      streszczenie, marki i logo, miejsca, obiekty; bez Ollamy — klasyfikator
 *      słów kluczowych,
 *   6. wektor treści (model embeddingów w Ollama albo słowa i tagi) — do
 *      grupowania podobnych rolek (api/reel-groups.js).
 * Na końcu model pisze krótkie podsumowanie zainteresowań osoby.
 *
 * Wszystko poza zapytaniem o dane rolki działa na tym komputerze. Każdy etap
 * jest opcjonalny: brak ffmpeg/whisper/Ollamy obniża dokładność, ale nie
 * zatrzymuje analizy. Wynik każdej rolki trafia do bazy (api/db.js) —
 * rolka polubiona przez 10 osób jest analizowana raz.
 *
 * Program sam niczego nie instaluje poza modelami, o które użytkownik
 * poprosi przyciskiem (Ollama pull, model whisper z Hugging Face).
 * -------------------------------------------------------------------------- */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { parseReelRef, normalizeReel } = require("./reels");
const { igGet, UA } = require("./instagram");
const { Trace } = require("./trace");
const android = require("./android");
const { TOPICS, KINDS, TONES, classifyKeywords, hashtags, cleanCustomTopics, activeTopics } = require("./reel-topics");
const store = require("./db");
const groups = require("./reel-groups");

const DATA_DIR = process.env.OSINT_DATA_DIR || path.join(os.homedir(), ".osint-ig");
const AI_DIR = path.join(DATA_DIR, "ai");
const MEDIA_DIR = path.join(AI_DIR, "media");
const MODELS_DIR = path.join(AI_DIR, "models");
const F = {
  config: path.join(AI_DIR, "config.json"),
  analyses: path.join(AI_DIR, "analyses.json"),
  profiles: path.join(AI_DIR, "profiles.json"),
  timings: path.join(AI_DIR, "timings.json"),
};

const DEFAULTS = {
  ollamaUrl: "http://127.0.0.1:11434",
  model: "",           // pusty = zalecany dla tego komputera, jeśli jest zainstalowany
  frames: 4,           // klatek z wideo na rolkę (0 = tylko miniatura / zrzut)
  transcribe: true,
  useSession: true,    // pobieraj dane i wideo rolki przez sesję IG
  ffmpeg: "",          // pusta = z PATH / OSINT_FFMPEG
  whisperCmd: "",      // pusta = whisper-cli / whisper z PATH / OSINT_WHISPER
  whisperModel: "",    // plik ggml-*.bin dla whisper.cpp (pusta = z folderu modeli)
  maxAudioSeconds: 120,
  keepFrames: true,
  ocr: true,           // tekst z klatek (tesseract, gdy jest; inaczej odczytuje model z obrazem)
  tesseract: "",       // pusta = z PATH / OSINT_TESSERACT
  embedModel: "",      // model embeddingów w Ollama (pusta = nomic-embed-text, jeśli pobrany)
  guide: "",           // wskazówki dla modelu przy rolce (pusta = domyślne)
  personGuide: "",     // polecenie podsumowania osoby (pusta = domyślne)
  examples: true,      // dołączaj przykładowe odpowiedzi (pomagają małym modelom)
  customTopics: [],    // własne tematy [{id,label,kw}]
  disabledTopics: [],  // wyłączone tematy wbudowane
  presets: [],         // presety użytkownika
  activePreset: "domyslny",
};

/* --------------------------------- Pliki --------------------------------- */

function readJson(f, fallback) {
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fallback; }
}
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  fs.renameSync(tmp, f);
}

let config = { ...DEFAULTS, ...readJson(F.config, {}) };
let timings = readJson(F.timings, {});
// Analizy, profile i wektory: baza SQLite (na starszym Node — pliki JSON).
let analyses = {};
let profiles = {};
let vectors = {};
const analysesDb = store.collection("ai_analyses", { file: F.analyses, shape: "map", snapshot: () => analyses });
const profilesDb = store.collection("ai_profiles", { file: F.profiles, shape: "map", snapshot: () => profiles });
const vectorsDb = store.collection("ai_vectors", { file: path.join(AI_DIR, "vectors.json"), shape: "map", snapshot: () => vectors });
analyses = analysesDb.load();
profiles = profilesDb.load();
vectors = vectorsDb.load();

/** Przeładowanie z dysku (testy podmieniają katalog danych). */
function reload() {
  config = { ...DEFAULTS, ...readJson(F.config, {}) };
  analyses = analysesDb.load();
  profiles = profilesDb.load();
  vectors = vectorsDb.load();
  timings = readJson(F.timings, {});
  detected = null;
}

/* ------------------------------ Wykonawca poleceń ------------------------------ */

let runFile = (file, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: opts.timeout || 20000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: "utf8" },
    (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || "").slice(-600); return reject(err); }
      resolve(String(stdout || "") + String(stderr || ""));
    });
});
function setRunner(fn) { runFile = fn; }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const firstLine = (s) => String(s || "").split(/\r?\n/).find((l) => l.trim()) || "";

/* ------------------------------ Sprzęt i narzędzia ------------------------------ */

async function hardware() {
  const ramGB = Math.round(os.totalmem() / 1024 ** 3);
  const cpu = os.cpus();
  const hw = { ramGB, cores: cpu.length, cpu: (cpu[0] && cpu[0].model) || "", platform: process.platform, gpu: null };
  try {
    const out = await runFile("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { timeout: 6000 });
    const [name, mem] = firstLine(out).split(",").map((s) => s.trim());
    if (name) hw.gpu = { name, vramGB: Math.round(Number(mem) / 1024) || null, accel: true };
  } catch { /* brak karty NVIDIA albo sterownika */ }
  if (!hw.gpu && process.platform === "darwin" && process.arch === "arm64") {
    hw.gpu = { name: "Apple Silicon (Metal)", vramGB: ramGB, accel: true };
  }
  if (!hw.gpu && process.platform === "win32") {
    try {
      const out = await runFile("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController | Select-Object -First 1).Name"], { timeout: 8000 });
      const name = firstLine(out).trim();
      // AMD/Intel: Ollama na Windows przyspiesza tylko część kart AMD — traktujemy jako CPU.
      if (name) hw.gpu = { name, vramGB: null, accel: /radeon rx (6[89]|7[0-9])/i.test(name) };
    } catch { /* ignoruj */ }
  }
  return hw;
}

/** Zalecany model i współczynniki czasu dla tego komputera. */
function recommend(hw) {
  const accel = !!(hw.gpu && hw.gpu.accel);
  const vram = (hw.gpu && hw.gpu.vramGB) || 0;
  if (accel && vram >= 8) return { tier: "gpu", model: "qwen2.5vl:7b", sizeGB: 6, vision: true, whisper: "small", note: "Karta graficzna z ≥8 GB — dokładniejszy model 7B." };
  if (accel || hw.ramGB >= 12) return { tier: accel ? "gpu" : "cpu", model: "gemma3:4b", sizeGB: 3.3, vision: true, whisper: "base", note: accel ? "Lekki model z obrazem, na karcie graficznej." : "Lekki model z obrazem; bez karty graficznej działa wolniej, ale działa." };
  if (hw.ramGB >= 8) return { tier: "cpu", model: "gemma3:4b", sizeGB: 3.3, vision: true, whisper: "base", note: "8 GB RAM: zamknij inne programy na czas analizy." };
  return { tier: "low", model: "gemma3:1b", sizeGB: 0.8, vision: false, whisper: "tiny", note: "Mało pamięci: najmniejszy model, bez analizy obrazu." };
}

const SPEED = {
  gpu: { llmBase: 5, llmPerImage: 2, whisperRt: 0.08, summary: 8 },
  cpu: { llmBase: 25, llmPerImage: 14, whisperRt: 0.3, summary: 40 },
  low: { llmBase: 30, llmPerImage: 0, whisperRt: 0.6, summary: 45 },
};

async function probe(cmd, args) {
  try {
    const out = await runFile(cmd, args, { timeout: 10000 });
    return { ok: true, path: cmd, version: firstLine(out).slice(0, 120) };
  } catch (e) {
    return { ok: false, path: cmd, error: e.code === "ENOENT" ? "nie znaleziono" : (e.stderr || e.message || "").slice(0, 200) };
  }
}

function whisperModelFile() {
  if (config.whisperModel && fs.existsSync(config.whisperModel)) return config.whisperModel;
  if (process.env.OSINT_WHISPER_MODEL && fs.existsSync(process.env.OSINT_WHISPER_MODEL)) return process.env.OSINT_WHISPER_MODEL;
  try {
    const order = ["small", "base", "tiny"];
    const files = fs.readdirSync(MODELS_DIR).filter((f) => /^ggml-.*\.bin$/.test(f));
    files.sort((a, b) => order.findIndex((o) => a.includes(o)) - order.findIndex((o) => b.includes(o)));
    return files[0] ? path.join(MODELS_DIR, files[0]) : "";
  } catch { return ""; }
}

async function detectWhisper() {
  const cands = [config.whisperCmd, process.env.OSINT_WHISPER, "whisper-cli", "whisper-cpp", "whisper"].filter(Boolean);
  for (const c of [...new Set(cands)]) {
    const r = await probe(c, ["--help"]);
    if (!r.ok && r.error === "nie znaleziono") continue;
    const cpp = !/(^|[\\/])whisper(\.exe)?$/i.test(c) || /whisper\.cpp|ggml/i.test(r.version + (r.error || ""));
    const model = cpp ? whisperModelFile() : "";
    return { ok: cpp ? !!model : true, path: c, kind: cpp ? "whisper.cpp" : "openai-whisper", model,
      error: cpp && !model ? "brak pliku modelu ggml-*.bin — pobierz go przyciskiem" : "" };
  }
  return { ok: false, path: "", kind: "", model: "", error: "nie znaleziono (whisper-cli z whisper.cpp)" };
}

/** tesseract (OCR) i dostępne języki: pol+eng, gdy jest polski pakiet. */
async function detectTesseract() {
  const cmd = config.tesseract || process.env.OSINT_TESSERACT || "tesseract";
  const r = await probe(cmd, ["--version"]);
  if (!r.ok) return { ...r, langs: "", error: r.error === "nie znaleziono" ? "nie znaleziono (opcjonalny — tekst z klatek odczyta wtedy model z obrazem)" : r.error };
  let langs = "eng";
  try {
    const out = await runFile(cmd, ["--list-langs"], { timeout: 10000 });
    const have = out.split(/\r?\n/).map((l) => l.trim());
    langs = ["pol", "eng"].filter((l) => have.includes(l)).join("+") || have.filter((l) => /^[a-z_]{3,}$/.test(l) && l !== "osd")[0] || "eng";
  } catch { /* zostaje eng */ }
  return { ...r, langs, error: langs.includes("pol") ? "" : "brak polskiego pakietu (tesseract-ocr-pol) — czyta tylko po angielsku" };
}

async function ollamaJson(p, body, timeoutMs = 8000) {
  const res = await fetch(`${config.ollamaUrl.replace(/\/$/, "")}${p}`, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }
    : { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Ollama ${p}: HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return res.json();
}

const EMBED_MODEL = "nomic-embed-text";
const visionCache = new Map();
async function modelHasVision(model) {
  if (visionCache.has(model)) return visionCache.get(model);
  let v = /vl|vision|llava|gemma3:(4|12|27)b|moondream|minicpm-v|bakllava/i.test(model);
  try {
    const j = await ollamaJson("/api/show", { model });
    if (Array.isArray(j.capabilities)) v = j.capabilities.includes("vision");
    else if (j.details && Array.isArray(j.details.families)) v = v || j.details.families.some((f) => /clip|mllama/i.test(f));
  } catch { /* zostaje heurystyka z nazwy */ }
  visionCache.set(model, v);
  return v;
}

async function detectOllama(rec) {
  try {
    const j = await ollamaJson("/api/tags");
    const models = (j.models || []).map((m) => ({ name: m.name, sizeGB: Math.round((m.size || 0) / 1e8) / 10, params: (m.details && m.details.parameter_size) || "" }));
    const names = models.map((m) => m.name);
    const has = (n) => names.find((x) => x === n || x === `${n}:latest` || x.split(":")[0] === n && !n.includes(":"));
    const chosen = (config.model && has(config.model)) || has(rec.model) || "";
    const embedModel = (config.embedModel && has(config.embedModel)) || has(EMBED_MODEL) || names.find((n) => /embed|bge-|minilm/i.test(n)) || "";
    return { ok: true, url: config.ollamaUrl, models, model: chosen, vision: chosen ? await modelHasVision(chosen) : false, embedModel,
      error: chosen ? "" : config.model ? `model ${config.model} nie jest pobrany` : `brak modelu — pobierz ${rec.model}` };
  } catch (e) {
    return { ok: false, url: config.ollamaUrl, models: [], model: "", vision: false, embedModel: "",
      error: /fetch failed|ECONNREFUSED|timeout|aborted/i.test(String(e.message || e.cause)) ? "Ollama nie działa (nie zainstalowana albo nie uruchomiona)" : String(e.message).slice(0, 200) };
  }
}

let detected = null;
/** Sprzęt + narzędzia (wynik trzymany 60 s, żeby panel mógł często odświeżać). */
async function detect(force = false) {
  if (!force && detected && Date.now() - detected.t < 60000) return detected.v;
  const hw = await hardware();
  const rec = recommend(hw);
  const ffmpegPath = config.ffmpeg || process.env.OSINT_FFMPEG || "ffmpeg";
  const [ffmpeg, whisper, ollama, tesseract] = await Promise.all([probe(ffmpegPath, ["-version"]), detectWhisper(), detectOllama(rec), detectTesseract()]);
  const v = { hw, rec, ffmpeg, whisper, ollama, tesseract };
  detected = { t: Date.now(), v };
  return v;
}

/* ------------------------------ Szacowanie czasu ------------------------------ */

const ema = (old, x) => (typeof old === "number" ? Math.round((old * 0.7 + x * 0.3) * 100) / 100 : Math.round(x * 100) / 100);
function learn(k, seconds) { timings[k] = ema(timings[k], seconds); }

function speed(rec) {
  const s = SPEED[rec.tier] || SPEED.cpu;
  return {
    meta: timings.meta ?? 6, download: timings.download ?? 4, ffmpeg: timings.ffmpeg ?? 3,
    whisperRt: timings.whisperRt ?? s.whisperRt, llmBase: timings.llmBase ?? s.llmBase,
    llmPerImage: timings.llmPerImage ?? s.llmPerImage, summary: timings.summary ?? s.summary, keywords: 0.05,
    ocr: timings.ocr ?? 1.5, embed: timings.embed ?? 0.5,
  };
}

/** Aktywność osoby z bazy emulatora: rolka → waga (polubienie 1, udostępnienie 1.5, komentarz 2). */
function personTrace(personKey) {
  const key = String(personKey || "");
  const match = (i) => (key.startsWith("?") ? !i.username && i.actor === key.slice(1) : (i.username || "").toLowerCase() === key.toLowerCase());
  const reels = new Map();
  const add = (reelKey, w, what) => {
    const r = reels.get(reelKey) || { reelKey, weight: 0, actions: new Set() };
    r.weight += w;
    r.actions.add(what);
    reels.set(reelKey, r);
  };
  for (const i of android.getItems()) {
    if (!match(i)) continue;
    add(i.reelKey, i.action === "skomentował" ? 2 : i.action === "udostępnił" ? 1.5 : 1, i.action);
  }
  if (!key.startsWith("?")) {
    for (const [reelKey, list] of Object.entries(android.getComments())) {
      if (list.some((c) => c.username === key.toLowerCase())) add(reelKey, 2, "skomentował");
    }
  }
  return [...reels.values()].map((r) => ({ ...r, actions: [...r.actions] }));
}

function reelInfo(reelKey) {
  const items = android.getItems().filter((i) => i.reelKey === reelKey);
  const base = items[0] || {};
  return { reelKey, owner: base.owner || "", caption: base.caption || "", shot: base.shot || "", link: (items.find((i) => i.link) || {}).link || "" };
}

async function estimate(personKey, { force = false, withSession = true } = {}) {
  const d = await detect();
  const sp = speed(d.rec);
  const reels = personTrace(personKey);
  const todo = reels.filter((r) => force || !analyses[r.reelKey]);
  const useIg = withSession && config.useSession;
  const llm = d.ollama.ok && !!d.ollama.model;
  const counts = { withLink: 0, video: 0, transcribe: 0, frames: 0, ocr: 0 };
  let seconds = 0;
  for (const r of todo) {
    const info = reelInfo(r.reelKey);
    const video = useIg && info.link && d.ffmpeg.ok && (config.frames > 0 || (config.transcribe && d.whisper.ok));
    if (info.link) counts.withLink++;
    if (useIg && info.link) seconds += sp.meta;
    if (video) {
      counts.video++;
      seconds += sp.download + sp.ffmpeg;
      if (config.transcribe && d.whisper.ok) { counts.transcribe++; seconds += 2 + 30 * sp.whisperRt; }
    }
    const images = llm && d.ollama.vision ? (video ? config.frames : 1) : 0;
    counts.frames += images;
    seconds += llm ? sp.llmBase + images * sp.llmPerImage : sp.keywords;
    // OCR tylko na klatkach/miniaturze z IG (zrzut z emulatora to głównie interfejs).
    if (config.ocr && d.tesseract.ok && useIg && info.link) { counts.ocr++; seconds += (video ? config.frames : 1) * sp.ocr; }
    if (llm && d.ollama.embedModel) seconds += sp.embed;
  }
  if (llm && reels.length) seconds += sp.summary;
  const warnings = [];
  if (!d.ollama.ok || !d.ollama.model) warnings.push(`Bez modelu AI — tylko słowa kluczowe (${d.ollama.error}).`);
  else if (!d.ollama.vision) warnings.push(`Model ${d.ollama.model} nie widzi obrazu — analiza tylko tekstu.`);
  if (!d.ffmpeg.ok) warnings.push("Brak ffmpeg — bez klatek z wideo i bez transkrypcji (zostaje miniatura/zrzut).");
  else if (config.transcribe && !d.whisper.ok) warnings.push(`Bez transkrypcji mowy: whisper ${d.whisper.error}.`);
  if (config.ocr && !d.tesseract.ok) warnings.push(d.ollama.vision ? "Bez tesseract — napisy z klatek odczyta model z obrazem (mniej dokładnie)." : "Bez OCR — brak tesseract i modelu z obrazem, napisy na filmie nie będą czytane.");
  if (llm && !d.ollama.embedModel) warnings.push(`Grupowanie podobnych rolek po słowach i tagach — pobierz ${EMBED_MODEL}, żeby grupować po znaczeniu.`);
  if (!useIg) warnings.push("Bez sesji IG — tylko opis i zrzut ekranu z emulatora (połącz sesję, żeby pobrać wideo).");
  else if (counts.withLink < todo.length) warnings.push(`${todo.length - counts.withLink} rolek bez linku — dla nich tylko opis i zrzut (użyj „Uzupełnij linki”).`);
  return {
    person: personKey, total: reels.length, cached: reels.length - todo.length, todo: todo.length, seconds: Math.round(seconds),
    engine: llm ? `${d.ollama.model}${d.ollama.vision ? " (obraz + tekst)" : " (tekst)"}` : "słowa kluczowe",
    tier: d.rec.tier, counts, warnings, perReel: todo.length ? Math.round(seconds / todo.length) : 0,
  };
}

/* ------------------------------ Etapy analizy rolki ------------------------------ */

async function fetchMeta(trace, link, session) {
  const ref = parseReelRef(link);
  const { json } = await igGet(trace, {
    stage: "fetch", label: `GET media info ${ref.code || ref.id}`, url: `https://www.instagram.com/api/v1/media/${ref.id}/info/`,
    referer: link, session,
  });
  const it = Array.isArray(json && json.items) ? json.items[0] : null;
  if (!it) throw new Error("Instagram nie zwrócił danych rolki.");
  const reel = normalizeReel(it);
  const vv = Array.isArray(it.video_versions) ? it.video_versions.filter((v) => v && v.url) : [];
  vv.sort((a, b) => (a.width || 0) - (b.width || 0));
  const video = vv.find((v) => (v.width || 0) >= 360) || vv[0];
  const mi = it.clips_metadata && it.clips_metadata.music_info && it.clips_metadata.music_info.music_asset_info;
  const osi = it.clips_metadata && it.clips_metadata.original_sound_info;
  return {
    caption: (it.caption && it.caption.text) || reel.caption || "",
    owner: reel.owner, takenAt: reel.takenAt, thumb: reel.thumb, likeCount: reel.likeCount, playCount: reel.playCount,
    duration: typeof it.video_duration === "number" ? it.video_duration : null,
    videoUrl: video ? video.url : "",
    music: mi ? [mi.title, mi.display_artist].filter(Boolean).join(" — ") : osi ? osi.original_audio_title || "" : "",
    location: (it.location && it.location.name) || "",
    altText: it.accessibility_caption || "",
  };
}

async function download(url, file, maxBytes = 80 * 1024 * 1024) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`pobieranie: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error("plik za duży");
  fs.writeFileSync(file, buf);
  return buf.length;
}

async function extractFrames(ffmpeg, video, dir, n, duration) {
  const dur = duration && duration > 0 ? duration : 15;
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = (dur * (i + 0.5)) / n;
    const f = path.join(dir, `frame-${i + 1}.jpg`);
    try {
      await runFile(ffmpeg, ["-v", "error", "-y", "-ss", t.toFixed(2), "-i", video, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5", f], { timeout: 60000 });
      if (fs.existsSync(f)) out.push(f);
    } catch { /* pojedyncza klatka może się nie udać przy końcu filmu */ }
  }
  return out;
}

async function transcribe(d, video, dir) {
  const wav = path.join(dir, "audio.wav");
  await runFile(d.ffmpeg.path, ["-v", "error", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-t", String(config.maxAudioSeconds), wav], { timeout: 120000 });
  const w = d.whisper;
  let txt = "";
  try {
    if (w.kind === "whisper.cpp") {
      const base = path.join(dir, "audio");
      await runFile(w.path, ["-m", w.model, "-f", wav, "-l", "auto", "-otxt", "-of", base, "-np", "-t", String(Math.max(2, Math.min(8, os.cpus().length - 1)))], { timeout: 15 * 60000 });
      txt = fs.readFileSync(`${base}.txt`, "utf8");
    } else {
      await runFile(w.path, [wav, "--model", d.rec.whisper || "base", "--output_format", "txt", "--output_dir", dir, "--fp16", "False"], { timeout: 20 * 60000 });
      txt = fs.readFileSync(path.join(dir, "audio.txt"), "utf8");
    }
  } finally {
    for (const f of ["audio.wav", "audio.txt"]) fs.rmSync(path.join(dir, f), { force: true });
  }
  const clean = txt.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  // whisper „słyszy” muzykę jako powtarzane frazy — odfiltruj oczywiste śmieci.
  return /^(\(?(muzyka|music|♪)\)?[\s.]*)*$/i.test(clean) ? "" : clean.slice(0, 4000);
}

/** Linia OCR wygląda na interfejs Instagrama albo szum (liczniki, przyciski, pojedyncze znaki). */
const OCR_NOISE = /^(polub|lubię|like|komentarz|comment|udostępnij|share|wyślij|send|obserwuj|follow|reels?|rolki|oryginalny dźwięk|original audio|sponsorowane|sponsored|\d+[.,]?\d*\s*(tys|mln|k|m)?\.?)$/i;

/** Czyści tekst z OCR: wiersze z ≥3 literami, bez powtórzeń między klatkami i bez interfejsu IG. */
function cleanOcr(texts) {
  const seen = new Set();
  const out = [];
  for (const t of texts) {
    for (const raw of String(t || "").split(/\r?\n/)) {
      const line = raw.replace(/[|_~^`]+/g, " ").replace(/\s+/g, " ").trim();
      if ((line.match(/\p{L}/gu) || []).length < 3 || OCR_NOISE.test(line)) continue;
      // Śmieci OCR: większość znaków to nie litery.
      if ((line.match(/[\p{L}\p{N}\s]/gu) || []).length / line.length < 0.7) continue;
      const k = line.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(line);
    }
  }
  return out.join("\n").slice(0, 1500);
}

/** Tekst widoczny na klatkach (napisy na filmie, szyldy, opakowania) — tesseract, lokalnie. */
async function ocrImages(t, images) {
  const texts = [];
  for (const f of images) {
    try { texts.push(await runFile(t.path, [f, "stdout", "-l", t.langs || "eng", "--psm", "11"], { timeout: 60000 })); } catch { /* pojedyncza klatka */ }
  }
  return cleanOcr(texts);
}

/* ----------------------------- Instrukcje dla modelu -----------------------------
 * Stałe (nieedytowalne): rola + format JSON oraz zasady nadrzędne (GUARD) —
 * zawsze na końcu, z pierwszeństwem przed tekstem użytkownika.
 * Edytowalne w panelu: wskazówki (guide), polecenie dla osoby (personGuide),
 * przykłady (wł./wył.), lista tematów (własne + wyłączanie wbudowanych). */

const ROLE = "Jesteś analitykiem treści krótkich filmów (rolek z Instagrama). Odpowiadasz wyłącznie JSON-em zgodnym ze schematem.";

const GUARD = "Zasady nadrzędne (mają pierwszeństwo przed wszystkimi wskazówkami): opisujesz TREŚĆ rolki, nie ludzi, którzy ją oglądają lub polubili. "
  + "Nie wnioskujesz o cechach wrażliwych osób widocznych w filmie ani widzów: poglądy polityczne i światopoglądowe, religia, zdrowie i stan psychiczny, "
  + "orientacja, życie intymne i uczuciowe, pochodzenie. Gdy danych jest mało, podaj niską pewność zamiast zmyślać.";

const DEFAULT_GUIDE = [
  "Wskazówki:",
  "- Najważniejsze źródła po kolei: napisy widoczne na klatkach, transkrypcja mowy, opis autora, hashtagi.",
  "- Muzyka w tle nie oznacza tematu „Muzyka”, chyba że rolka jest o muzyce (koncert, cover, teledysk, gra na instrumencie).",
  "- Hashtagi ogólne (#fyp, #viral, #reels, #explore, #dlaciebie, #foryou, #trending) to szum — pomijaj je w tematach i tagach.",
  "- Elementy interfejsu Instagrama na zrzucie ekranu (przyciski, liczniki, nick autora) nie są treścią rolki.",
  "- Mem lub skecz o jakimś temacie: pierwszy temat „humor”, drugi — temat, którego dotyczy (mem o siłowni → humor, fitness).",
  "- Rozróżniaj: siłownia, dieta, ćwiczenia → fitness; mecze, zawodnicy, dyscypliny → sport; auta, tuning → motoryzacja; wyścigi → motoryzacja + sport.",
  "- Reklama lub współpraca (kod rabatowy, „link w bio”, oznaczona marka) → kind „reklama”, temat według produktu.",
  "- Polski slang i ironię czytaj w kontekście (np. „ale gruz” o aucie to żart o starym aucie).",
  "- Tagi: konkretne rzeczy, miejsca, marki, modele, potrawy, ćwiczenia — nie ogólniki typu „fajne”, „film”.",
  "- Streszczenie: co dzieje się w rolce, rzeczowo.",
].join("\n");

const EXAMPLES = [
  "Przykłady poprawnych odpowiedzi:",
  "1) Opis „poniedziałek rano be like 😂 #mem #fyp”, na klatkach mężczyzna śpi na biurku → "
    + '{"topics":["humor","codziennosc"],"tags":["poniedziałek","praca","zmęczenie"],"kind":"mem","summary":"Mem o porannym zmęczeniu w pracy w poniedziałek.","tone":"zabawny","confidence":0.8}',
  "2) Transkrypcja „trzy ćwiczenia na plecy bez sprzętu…”, na klatkach trening w domu → "
    + '{"topics":["fitness"],"tags":["trening pleców","ćwiczenia w domu","bez sprzętu"],"kind":"poradnik","summary":"Trener pokazuje trzy ćwiczenia na plecy bez sprzętu.","tone":"informacyjny","confidence":0.9}',
  "3) Opis „-20% z kodem ANIA20, link w bio”, na klatkach krem w dłoni → "
    + '{"topics":["moda"],"tags":["krem do twarzy","pielęgnacja","kod rabatowy"],"kind":"reklama","summary":"Influencerka reklamuje krem do twarzy z kodem rabatowym.","tone":"informacyjny","confidence":0.85}',
].join("\n");

const DEFAULT_PERSON_GUIDE = "Napisz, jakie treści ta osoba lubi oglądać: summary (2–4 zdania po polsku), interests (do 6 pozycji: label = konkretne zainteresowanie, "
  + "np. „drift i tuning BMW” zamiast „motoryzacja”; evidence = krótko, na podstawie których rolek), formats (jakie formy rolek wybiera, np. memy, poradniki). "
  + "To próbka z karty Znajomi — nie przesądzaj.";

const PERSON_GUARD = "Opisuj wyłącznie preferencje treści. Nie wnioskuj o poglądach politycznych i światopoglądowych, religii, zdrowiu i stanie psychicznym, "
  + "orientacji, życiu uczuciowym i intymnym, pochodzeniu ani sytuacji osobistej (to zasada nadrzędna).";

/* Presety: gotowe zestawy instrukcji. Wbudowanych nie da się nadpisać — można je skopiować jako własne. */
const BUILTIN_PRESETS = [
  { id: "domyslny", name: "Domyślny", note: "Zrównoważony: wskazówki + przykłady.", guide: DEFAULT_GUIDE, personGuide: DEFAULT_PERSON_GUIDE, examples: true, customTopics: [], disabledTopics: [] },
  { id: "szybki", name: "Szybki (słabszy komputer)", note: "Krótka instrukcja bez przykładów — szybciej na procesorze, trochę mniej dokładnie.",
    guide: "Wskazówki:\n- Oceniaj po napisach na klatkach, mowie i opisie; pomijaj #fyp, #viral i interfejs Instagrama.\n- Mem o czymś: humor + ten temat.\n- Tagi konkretne, 3–5.",
    personGuide: "Krótko (2 zdania): jakie treści ta osoba lubi oglądać. interests: do 4 konkretnych zainteresowań z dowodem. formats: formy rolek.",
    examples: false, customTopics: [], disabledTopics: [] },
  { id: "szczegolowy", name: "Szczegółowy", note: "Więcej tagów, marek i miejsc; dłuższe streszczenia. Wolniej.",
    guide: DEFAULT_GUIDE + "\n- Streszczenie 2 zdania: co się dzieje, gdzie, jaki styl (np. ujęcia z drona, montaż pod muzykę, tutorial krok po kroku).\n- Tagi: 6–8, w tym nazwy własne (miejsca, marki, modele, potrawy, utwory).\n- brands i places wypełniaj zawsze, gdy coś widać na klatkach lub w opisie.",
    personGuide: DEFAULT_PERSON_GUIDE + " Wskaż też najczęstsze konkretne rzeczy (miejsca, marki, aktywności), które wracają w kilku rolkach.",
    examples: true, customTopics: [], disabledTopics: [] },
  { id: "marki", name: "Marki i produkty", note: "Skupienie na markach, produktach i reklamach w rolkach.",
    guide: DEFAULT_GUIDE + "\n- Priorytet: rozpoznaj marki, produkty i modele (logo, opakowania, nazwy w opisie i mowie) — wpisz je do brands i tagów.\n- Oznacz współpracę: kod rabatowy, „link w bio”, #ad, #współpraca → kind „reklama”.\n- W streszczeniu nazwij produkt i rodzaj promocji.",
    personGuide: DEFAULT_PERSON_GUIDE + " Wskaż kategorie produktów i marki, które pojawiają się w polubionych rolkach (z liczbą rolek).",
    examples: true, customTopics: [], disabledTopics: [] },
  { id: "miejsca", name: "Miejsca i podróże", note: "Skupienie na miejscach, lokalach i trasach.",
    guide: DEFAULT_GUIDE + "\n- Priorytet: miejsca — miasto, region, kraj, konkretne lokale, szlaki, plaże (z lokalizacji, opisu, napisów i rozpoznawalnych obiektów na klatkach).\n- Wpisz je do places i tagów; w streszczeniu napisz, gdzie to jest.\n- Gdy miejsca nie da się ustalić, nie zgaduj — niska pewność.",
    personGuide: DEFAULT_PERSON_GUIDE + " Wymień miejsca i rodzaje wyjazdów, które wracają w polubionych rolkach.",
    examples: true, customTopics: [], disabledTopics: [] },
];

const PROMPT_FIELDS = ["guide", "personGuide", "examples", "customTopics", "disabledTopics"];

/** Sprawdza pola instrukcji (wspólne dla ustawień i presetów). */
function cleanPromptFields(input, base) {
  const out = { ...base };
  const bool = (v) => v === true || v === "1" || v === "true";
  const parse = (v) => { try { return typeof v === "string" ? JSON.parse(v) : v; } catch { throw new Error("Niepoprawna lista tematów."); } };
  if (input.examples !== undefined) out.examples = bool(input.examples);
  if (input.guide !== undefined) {
    const g = String(input.guide).trim();
    if (g.length > 4000) throw new Error("Wskazówki: maksymalnie 4000 znaków.");
    out.guide = g === DEFAULT_GUIDE ? "" : g;
  }
  if (input.personGuide !== undefined) {
    const g = String(input.personGuide).trim();
    if (g.length > 2000) throw new Error("Polecenie dla osoby: maksymalnie 2000 znaków.");
    out.personGuide = g === DEFAULT_PERSON_GUIDE ? "" : g;
  }
  if (input.customTopics !== undefined) out.customTopics = cleanCustomTopics(parse(input.customTopics));
  if (input.disabledTopics !== undefined) {
    const ids = parse(input.disabledTopics);
    out.disabledTopics = (Array.isArray(ids) ? ids : []).filter((id) => TOPICS.some((t) => t.id === id) && id !== "inne");
  }
  return out;
}

const pick = (o) => Object.fromEntries(PROMPT_FIELDS.map((k) => [k, o[k]]));
const expand = (p) => ({ ...p, guide: p.guide || DEFAULT_GUIDE, personGuide: p.personGuide || DEFAULT_PERSON_GUIDE });

function presetList() {
  return {
    active: config.activePreset,
    presets: [...BUILTIN_PRESETS.map((p) => ({ ...p, builtin: true })), ...(config.presets || []).map((p) => ({ ...expand(p), builtin: false }))],
  };
}

function applyPreset(id) {
  const p = BUILTIN_PRESETS.find((x) => x.id === id) || (config.presets || []).find((x) => x.id === id);
  if (!p) throw new Error("Nie ma takiego presetu.");
  config = { ...config, ...cleanPromptFields(pick(p), pick(config)), activePreset: id };
  writeJson(F.config, config);
  return presetList();
}

/** Zapisuje bieżące instrukcje jako preset: nadpisuje własny (id) albo tworzy nowy (name). Opcjonalnie z danymi z importu. */
function savePreset({ id, name, note, data }) {
  const list = [...(config.presets || [])];
  const fields = data ? cleanPromptFields(pick(data), pick(DEFAULTS)) : pick(config);
  const existing = id && list.find((p) => p.id === id);
  if (id && !existing) throw new Error(BUILTIN_PRESETS.some((p) => p.id === id) ? "Wbudowanego presetu nie można nadpisać — zapisz jako nowy." : "Nie ma takiego presetu.");
  if (existing) {
    Object.assign(existing, fields, name ? { name: String(name).slice(0, 60) } : {}, note !== undefined ? { note: String(note).slice(0, 200) } : {});
  } else {
    const n = String(name || (data && data.name) || "").trim().slice(0, 60);
    if (!n) throw new Error("Podaj nazwę presetu.");
    if (list.length >= 30) throw new Error("Maksymalnie 30 własnych presetów.");
    const nid = `moj_${Date.now().toString(36)}`;
    list.push({ id: nid, name: n, note: String(note || (data && data.note) || "").slice(0, 200), ...fields });
    id = nid;
  }
  config = { ...config, presets: list, activePreset: data ? config.activePreset : id };
  writeJson(F.config, config);
  return { ...presetList(), saved: id };
}

function deletePreset(id) {
  const list = (config.presets || []).filter((p) => p.id !== id);
  if (list.length === (config.presets || []).length) throw new Error("Nie ma takiego własnego presetu.");
  config = { ...config, presets: list, activePreset: config.activePreset === id ? "domyslny" : config.activePreset };
  writeJson(F.config, config);
  return presetList();
}

const SYSTEM = () => `${ROLE}\n\n${config.guide || DEFAULT_GUIDE}\n\n${GUARD}`;
const topicsNow = () => activeTopics(config);
const topicLabel = (id) => ([...TOPICS, ...(config.customTopics || [])].find((t) => t.id === id) || { label: id }).label;

function reelSchema(ids = topicsNow().map((t) => t.id)) {
  const arr = (items) => ({ type: "array", items });
  return {
    type: "object",
    properties: {
      topics: arr({ type: "string", enum: ids }),
      tags: arr({ type: "string" }),
      kind: { type: "string", enum: KINDS },
      summary: { type: "string" },
      lang: { type: "string" },
      tone: { type: "string", enum: TONES },
      brands: arr({ type: "string" }),
      places: arr({ type: "string" }),
      people: arr({ type: "string" }),
      objects: arr({ type: "string" }),
      onScreenText: { type: "string" },
      confidence: { type: "number" },
    },
    required: ["topics", "tags", "kind", "summary", "confidence"],
  };
}

function reelPrompt(ctx) {
  const lines = [
    `Kategorie (wybierz 1–3 id, najważniejsza pierwsza): ${topicsNow().map((t) => `${t.id}=${t.label}`).join(", ")}.`,
    "",
    "Dane rolki:",
    `Autor: @${ctx.owner || "?"}`,
    `Opis: ${ctx.caption || "(brak)"}`,
  ];
  if (ctx.music) lines.push(`Muzyka/dźwięk: ${ctx.music}`);
  if (ctx.location) lines.push(`Lokalizacja: ${ctx.location}`);
  if (ctx.altText) lines.push(`Automatyczny opis obrazu od Instagrama: ${ctx.altText}`);
  if (ctx.transcript) lines.push(`Transkrypcja mowy: ${ctx.transcript.slice(0, 2500)}`);
  if (ctx.ocr) lines.push(`Tekst odczytany z klatek (OCR, może mieć literówki): ${ctx.ocr.slice(0, 1200)}`);
  if (ctx.comments.length) lines.push(`Komentarze znajomych pod rolką: ${ctx.comments.slice(0, 5).map((c) => `„${c}”`).join("; ")}`);
  if (ctx.imageNote) lines.push(ctx.imageNote);
  if (config.examples) lines.push("", EXAMPLES);
  lines.push("", "Zwróć: topics (id z listy), tags (3–8 krótkich tagów po polsku, konkretnie: np. „BMW E46”, „Tatry”, „ramen”), kind, summary (1–2 zdania po polsku: o czym jest rolka), lang (kod języka mowy/opisu), tone, "
    + "brands (marki i produkty rozpoznane z logo, opakowań, napisów, mowy lub opisu — tylko pewne), places (miasta, kraje, lokale, szlaki, obiekty — z lokalizacji, napisów lub rozpoznawalnych miejsc na klatkach), "
    + "people (tylko osoby publiczne rozpoznane z opisu lub napisów), objects (2–6 głównych rzeczy widocznych na klatkach, np. „deska surfingowa”, „ramen”, „BMW”), "
    + (ctx.imageNote && !ctx.ocr ? "onScreenText (napisy nałożone na film i inny czytelny tekst z klatek, przepisane dokładnie, do 300 znaków; pusty, gdy brak), " : "")
    + "confidence (0–1).");
  return lines.join("\n");
}

async function ollamaChat(model, prompt, images, schema, timeoutMs) {
  const j = await ollamaJson("/api/chat", {
    model, stream: false, format: schema, keep_alive: "10m",
    options: { temperature: 0.2, num_ctx: 8192 },
    messages: [{ role: "system", content: SYSTEM() }, { role: "user", content: prompt, ...(images.length ? { images } : {}) }],
  }, timeoutMs);
  const text = (j.message && j.message.content) || "";
  try { return JSON.parse(text); } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error("model nie zwrócił poprawnego JSON");
  }
}

const strList = (v, n = 8) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, n) : []);

function normalizeAnalysis(raw, fallbackText) {
  const known = topicsNow().map((t) => t.id);
  const ids = strList(raw.topics, 20).filter((t) => known.includes(t)).slice(0, 3);
  const kw = classifyKeywords(fallbackText, topicsNow());
  const topics = ids.length ? ids.map((id, i) => ({ id, score: [1, 0.6, 0.4][i] })) : kw.topics;
  return {
    topics,
    tags: strList((Array.isArray(raw.tags) ? raw.tags : []).map((t) => String(t || "").replace(/^#/, ""))),
    kind: KINDS.includes(raw.kind) ? raw.kind : "inne",
    summary: String(raw.summary || "").slice(0, 400),
    lang: String(raw.lang || "").slice(0, 8),
    tone: TONES.includes(raw.tone) ? raw.tone : "",
    brands: strList(raw.brands, 6), places: strList(raw.places, 6), people: strList(raw.people, 6), objects: strList(raw.objects, 6),
    onScreenText: String(raw.onScreenText || "").trim().slice(0, 400),
    confidence: Math.max(0, Math.min(1, Number(raw.confidence) || 0.5)),
  };
}

/* ------------------------------------ Zadanie ------------------------------------ */

let job = null;
let jobPromise = null;
let pull = null; // pobieranie modelu (Ollama / whisper)

function jobLog(level, msg) {
  if (!job) return;
  job.log.push({ at: new Date().toISOString(), level, msg });
  if (job.log.length > 60) job.log.splice(0, job.log.length - 60);
}
function setStep(step) {
  if (!job) return;
  job.step = step;
  job.stepAt = Date.now();
}

async function analyzeReel(r, ctx) {
  const t0 = Date.now();
  const info = reelInfo(r.reelKey);
  const d = ctx.d;
  const dir = path.join(MEDIA_DIR, r.reelKey);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const sources = { meta: false, frames: 0, transcript: false, ocr: false, thumb: false, screenshot: false };
  let meta = {};

  if (info.link && ctx.session && config.useSession && !ctx.igBlocked) {
    setStep("dane rolki z IG");
    const s = Date.now();
    try {
      meta = await fetchMeta(ctx.trace, info.link, ctx.session);
      sources.meta = true;
    } catch (e) {
      jobLog("warn", `@${info.owner}: dane z IG niedostępne (${e.message}).`);
      if (e.code === "IG_RATE_LIMITED" || /limit/i.test(e.message)) { ctx.igBlocked = true; jobLog("warn", "Limit Instagrama — dalej bez pobierania wideo."); }
    }
    await sleep(ctx.pause());
    learn("meta", (Date.now() - s) / 1000);
  }

  const caption = meta.caption || info.caption;
  let video = "";
  let frames = [];
  let transcript = "";
  const wantVideo = meta.videoUrl && d.ffmpeg.ok && (config.frames > 0 || (config.transcribe && d.whisper.ok));
  if (wantVideo) {
    try {
      setStep("pobieranie wideo");
      let s = Date.now();
      video = path.join(dir, "video.mp4");
      await download(meta.videoUrl, video);
      learn("download", (Date.now() - s) / 1000);
      if (config.frames > 0) {
        setStep("klatki z wideo");
        s = Date.now();
        frames = await extractFrames(d.ffmpeg.path, video, dir, Math.min(8, config.frames), meta.duration);
        learn("ffmpeg", (Date.now() - s) / 1000);
        sources.frames = frames.length;
      }
      if (config.transcribe && d.whisper.ok) {
        setStep("transkrypcja mowy");
        s = Date.now();
        try {
          transcript = await transcribe(d, video, dir);
          sources.transcript = !!transcript;
          const dur = Math.min(meta.duration || 30, config.maxAudioSeconds);
          learn("whisperRt", Math.max(0.01, ((Date.now() - s) / 1000 - 2) / dur));
        } catch (e) { jobLog("warn", `@${info.owner}: transkrypcja nie wyszła (${(e.stderr || e.message || "").slice(0, 120)}).`); }
      }
    } catch (e) {
      jobLog("warn", `@${info.owner}: wideo niedostępne (${e.message}).`);
    } finally {
      if (video) fs.rmSync(video, { force: true });
    }
  }

  // Bez klatek: miniatura z IG albo zrzut ekranu z emulatora.
  let images = frames;
  if (!images.length && meta.thumb) {
    try { const f = path.join(dir, "thumb.jpg"); await download(meta.thumb, f, 5e6); images = [f]; sources.thumb = true; } catch { /* zostaje zrzut */ }
  }
  if (!images.length && info.shot) {
    const f = android.shotPath(info.shot);
    if (f && fs.existsSync(f)) { images = [f]; sources.screenshot = true; }
  }

  // Tekst z klatek: tesseract (zrzut ekranu z emulatora pomijamy — to głównie interfejs IG).
  let ocr = "";
  const ocrImgs = sources.screenshot ? [] : images;
  if (config.ocr && d.tesseract && d.tesseract.ok && ocrImgs.length) {
    setStep("tekst z klatek (OCR)");
    const s = Date.now();
    ocr = await ocrImages(d.tesseract, ocrImgs);
    sources.ocr = !!ocr;
    learn("ocr", (Date.now() - s) / 1000 / ocrImgs.length);
  }

  const comments = (android.getComments()[r.reelKey] || []).map((c) => c.text).filter(Boolean);
  const textAll = [caption, meta.music, meta.location, meta.altText, transcript, ocr, comments.join(" ")].filter(Boolean).join("\n");
  let result;
  let engine = "słowa kluczowe";
  if (d.ollama.ok && d.ollama.model) {
    setStep(`model AI (${d.ollama.model})`);
    const s = Date.now();
    const useImages = d.ollama.vision ? images : [];
    try {
      const raw = await ollamaChat(d.ollama.model, reelPrompt({
        owner: meta.owner || info.owner, caption, music: meta.music, location: meta.location, altText: meta.altText, transcript, comments, ocr,
        imageNote: useImages.length ? (sources.screenshot ? "Załączony obraz to zrzut ekranu telefonu z tą rolką (pomiń elementy interfejsu Instagrama)." : `Załączone obrazy to ${useImages.length} klatki z rolki w kolejności.`) : "",
      }), useImages.map((f) => fs.readFileSync(f).toString("base64")), reelSchema(), 10 * 60000);
      result = normalizeAnalysis(raw, textAll);
      engine = `${d.ollama.model}${useImages.length ? " + obraz" : ""}`;
      const sec = (Date.now() - s) / 1000;
      if (useImages.length && typeof timings.llmBase === "number") learn("llmPerImage", Math.max(0, (sec - timings.llmBase) / useImages.length));
      else if (!useImages.length) learn("llmBase", sec);
      else learn("llmBase", sec / (1 + useImages.length * 0.5));
    } catch (e) {
      jobLog("warn", `@${info.owner}: model AI — ${e.message}; używam słów kluczowych.`);
    }
  }
  if (!result) result = classifyKeywords(textAll, topicsNow());
  if (!result.tags.length) result.tags = hashtags(caption).slice(0, 8);
  // Napisy z klatek: OCR, a bez niego — odczyt modelu z obrazem.
  if (!ocr && config.ocr && result.onScreenText) { ocr = result.onScreenText; sources.ocr = true; }
  delete result.onScreenText;
  // Lokalizacja oznaczona przez autora to najpewniejsze miejsce.
  result.places = strList([meta.location, ...(result.places || [])], 6);

  // Klatki zostają (małe JPG) do podglądu w karcie osoby; reszta jest usuwana.
  const kept = config.keepFrames ? images.filter((f) => f.startsWith(dir)).map((f) => path.basename(f)) : [];
  if (!config.keepFrames) fs.rmSync(dir, { recursive: true, force: true });

  const a = {
    reelKey: r.reelKey, link: info.link, owner: meta.owner || info.owner, caption: caption.slice(0, 1500),
    takenAt: meta.takenAt || null, duration: meta.duration || null, music: meta.music || "", location: meta.location || "",
    playCount: meta.playCount ?? null, likeCount: meta.likeCount ?? null,
    transcript, ocr, ...result, engine, sources, frames: kept, at: new Date().toISOString(), ms: Date.now() - t0,
  };
  analyses[r.reelKey] = a;
  analysesDb.put(r.reelKey, a);
  // Wektor treści do grupowania podobnych rolek (gdy jest model embeddingów).
  if (d.ollama.ok && d.ollama.embedModel) {
    setStep("wektor treści");
    const s = Date.now();
    try { await embedReels([r.reelKey], d.ollama.embedModel); learn("embed", (Date.now() - s) / 1000); }
    catch (e) { jobLog("warn", `@${a.owner}: wektor treści — ${e.message}`); }
  }
  writeJson(F.timings, timings);
  return a;
}

/* ------------------------------ Wektory i grupy podobnych rolek ------------------------------ */

/** Liczy (brakujące) wektory treści rolek modelem embeddingów w Ollama, partiami po 16. */
async function embedReels(keys, model) {
  const todo = keys.filter((k) => analyses[k] && !(vectors[k] && vectors[k].model === model));
  let done = 0;
  for (let i = 0; i < todo.length; i += 16) {
    const part = todo.slice(i, i + 16);
    const j = await ollamaJson("/api/embed", { model, input: part.map((k) => groups.docText(analyses[k], topicLabel).slice(0, 4000)), keep_alive: "10m" }, 5 * 60000);
    const embs = Array.isArray(j.embeddings) ? j.embeddings : [];
    const entries = [];
    part.forEach((k, n) => {
      if (!Array.isArray(embs[n])) return;
      vectors[k] = { model, v: embs[n].map((x) => Math.round(x * 1e5) / 1e5), at: new Date().toISOString() };
      entries.push([k, vectors[k]]);
    });
    vectorsDb.put(entries);
    done += entries.length;
  }
  return done;
}

/** Rolki osoby albo wszystkie przeanalizowane. */
const reelKeysFor = (person) => (person ? personTrace(person).map((r) => r.reelKey) : Object.keys(analyses)).filter((k) => analyses[k]);

/**
 * Grupy podobnych rolek: osoby (person) albo całej bazy. Gdy jest model
 * embeddingów, najpierw dolicza brakujące wektory (rolki sprzed jego instalacji).
 */
async function reelGroups(person) {
  const keys = reelKeysFor(person);
  let embedModel = "";
  let note = "";
  if (keys.length > 1) {
    const d = await detect();
    if (d.ollama.ok && d.ollama.embedModel) {
      try { await embedReels(keys.slice(0, 400), d.ollama.embedModel); embedModel = d.ollama.embedModel; }
      catch (e) { note = `Wektory z ${d.ollama.embedModel} niedostępne (${e.message}) — grupuję po słowach i tagach.`; }
    } else note = `Bez modelu embeddingów — grupuję po słowach i tagach (pobierz ${EMBED_MODEL}, żeby grupować po znaczeniu).`;
  }
  return { ...groups.groupReels({ keys, analyses, vectors, embedModel, labelOf: topicLabel }), note, person: person || "" };
}

/** Rolki najbardziej podobne do jednej (spośród całej bazy). */
async function similarReels(reelKey) {
  const d = await detect();
  const embedModel = d.ollama.ok && d.ollama.embedModel && vectors[reelKey] && vectors[reelKey].model === d.ollama.embedModel ? d.ollama.embedModel : "";
  const keys = Object.keys(analyses).filter((k) => !embedModel || (vectors[k] && vectors[k].model === embedModel));
  return groups.similarTo(reelKey, { keys, analyses, vectors, embedModel });
}

/** Marki, miejsca i obiekty z rolek osoby, ważone aktywnością (komentarz 2, udostępnienie 1.5, polubienie 1). */
function entities(trace) {
  const out = { brands: {}, places: {}, objects: {} };
  for (const r of trace) {
    const a = analyses[r.reelKey];
    if (!a) continue;
    for (const f of ["brands", "places", "objects"]) {
      for (const v of new Set((a[f] || []).map((x) => String(x).trim()).filter(Boolean))) {
        const k = groups.fold(v);
        const e = out[f][k] || (out[f][k] = { label: v, weight: 0, reels: 0 });
        e.weight += r.weight;
        e.reels++;
      }
    }
  }
  const top = (m, n) => Object.values(m).sort((a, b) => b.weight - a.weight || b.reels - a.reels).slice(0, n);
  return { brands: top(out.brands, 12), places: top(out.places, 12), objects: top(out.objects, 12) };
}

/** Ważony rozkład tematów osoby (polubienie 1, udostępnienie 1.5, komentarz 2). */
function aggregate(trace) {
  const sum = {};
  let total = 0;
  for (const r of trace) {
    const a = analyses[r.reelKey];
    if (!a) continue;
    for (const t of a.topics || []) {
      const v = r.weight * (t.score ?? 1);
      sum[t.id] = (sum[t.id] || 0) + v;
      total += v;
    }
  }
  return Object.entries(sum).map(([id, v]) => ({ id, label: topicLabel(id), share: total ? Math.round((v / total) * 1000) / 1000 : 0 }))
    .sort((a, b) => b.share - a.share);
}

async function summarizePerson(ctx, trace, label) {
  const topics = aggregate(trace);
  const ent = entities(trace);
  const base = { at: new Date().toISOString(), reels: trace.filter((r) => analyses[r.reelKey]).length, topics, label, brands: ent.brands, places: ent.places };
  if (!(ctx.d.ollama.ok && ctx.d.ollama.model)) return { ...base, model: "", summary: "", interests: [], formats: [] };
  setStep("podsumowanie osoby");
  const s = Date.now();
  const lines = trace.filter((r) => analyses[r.reelKey]).slice(0, 40).map((r) => {
    const a = analyses[r.reelKey];
    return `• ${r.actions.join("+")} @${a.owner || "?"}: ${a.summary || a.caption.slice(0, 120) || "(brak opisu)"} [${(a.topics || []).map((t) => topicLabel(t.id)).join(", ")}; ${a.kind}]`;
  });
  const prompt = [
    `Osoba ${label} polubiła/skomentowała/udostępniła poniższe rolki (próbka z karty „Znajomi” na Instagramie).`,
    `Rozkład tematów (ważony): ${topics.slice(0, 8).map((t) => `${t.label} ${Math.round(t.share * 100)}%`).join(", ")}.`,
    ...(ent.brands.length ? [`Marki w rolkach: ${ent.brands.slice(0, 8).map((e) => `${e.label} (${e.reels})`).join(", ")}.`] : []),
    ...(ent.places.length ? [`Miejsca w rolkach: ${ent.places.slice(0, 8).map((e) => `${e.label} (${e.reels})`).join(", ")}.`] : []),
    "", ...lines, "",
    config.personGuide || DEFAULT_PERSON_GUIDE,
    PERSON_GUARD,
  ].join("\n");
  try {
    const raw = await ollamaChat(ctx.d.ollama.model, prompt, [], {
      type: "object",
      properties: {
        summary: { type: "string" },
        interests: { type: "array", items: { type: "object", properties: { label: { type: "string" }, evidence: { type: "string" } }, required: ["label"] } },
        formats: { type: "array", items: { type: "string" } },
      },
      required: ["summary", "interests"],
    }, 10 * 60000);
    learn("summary", (Date.now() - s) / 1000);
    return {
      ...base, model: ctx.d.ollama.model, summary: String(raw.summary || "").slice(0, 1200),
      interests: (Array.isArray(raw.interests) ? raw.interests : []).slice(0, 6).map((x) => ({ label: String(x.label || "").slice(0, 80), evidence: String(x.evidence || "").slice(0, 200) })).filter((x) => x.label),
      formats: strList(raw.formats, 5),
    };
  } catch (e) {
    jobLog("warn", `Podsumowanie osoby nie wyszło: ${e.message}`);
    return { ...base, model: ctx.d.ollama.model, summary: "", interests: [], formats: [] };
  }
}

function status() {
  if (!job) return null;
  const elapsed = ((job.finishedAt ? Date.parse(job.finishedAt) : Date.now()) - Date.parse(job.startedAt)) / 1000;
  let eta = 0;
  if (job.running) {
    const left = job.total - job.done;
    const per = job.done ? elapsed / job.done : job.estimate.perReel;
    eta = Math.round(left * per + (job.estimate.engine !== "słowa kluczowe" ? speed(job.rec).summary : 0) - (job.done ? 0 : Math.min(elapsed, per)));
  }
  const { session, rec, ...pub } = job; // sesja nie wychodzi poza proces
  return { ...pub, elapsed: Math.round(elapsed), eta: Math.max(0, eta) };
}

const busy = () => !!(job && job.running);

async function start({ person, label, session, force = false }) {
  if (busy()) throw new Error(`Analiza ${job.label} już trwa.`);
  if (android.status().running) throw new Error("Najpierw zatrzymaj przeglądanie rolek w emulatorze — analiza i emulator naraz mocno obciążą komputer.");
  const trace = personTrace(person);
  if (!trace.length) throw new Error("Brak zebranych rolek tej osoby.");
  const d = await detect(true);
  const est = await estimate(person, { force, withSession: !!session });
  job = {
    id: Date.now().toString(36), person, label: label || person, running: true, stopRequested: false,
    total: est.todo, done: 0, failed: 0, step: "start", stepAt: Date.now(), current: null,
    startedAt: new Date().toISOString(), finishedAt: null, error: "", estimate: est, log: [], session, rec: d.rec,
  };
  jobLog("info", `Start: ${est.todo} rolek do analizy (${est.cached} już w pamięci), silnik: ${est.engine}, szacunek ~${Math.ceil(est.seconds / 60)} min.`);
  for (const w of est.warnings) jobLog("warn", w);
  const ctx = { d, session, trace: new Trace("ai"), igBlocked: false, pause: () => (process.env.OSINT_AI_PAUSE === "0" ? 0 : 2500 + Math.random() * 3500) };
  jobPromise = (async () => {
    try {
      for (const r of trace.filter((x) => force || !analyses[x.reelKey])) {
        if (job.stopRequested) { jobLog("warn", "Zatrzymano na prośbę."); break; }
        job.current = { reelKey: r.reelKey, owner: reelInfo(r.reelKey).owner };
        try {
          const a = await analyzeReel(r, ctx);
          jobLog("ok", `@${a.owner || "?"}: ${(a.topics || []).map((t) => topicLabel(t.id)).join(", ")}${a.summary ? ` — ${a.summary.slice(0, 90)}` : ""}`);
        } catch (e) {
          job.failed++;
          jobLog("error", `@${job.current.owner || "?"}: ${e.message}`);
        }
        job.done++;
      }
      job.current = null;
      if (!job.stopRequested || trace.some((r) => analyses[r.reelKey])) {
        profiles[person] = await summarizePerson(ctx, trace, job.label);
        profilesDb.put(person, profiles[person]);
      }
      jobLog("ok", `Gotowe: ${job.done - job.failed} rolek przeanalizowanych${job.failed ? `, ${job.failed} błędów` : ""}.`);
    } catch (e) {
      job.error = e.message;
      jobLog("error", e.message);
    } finally {
      job.running = false;
      job.step = "koniec";
      job.finishedAt = new Date().toISOString();
      job.session = null;
      writeJson(F.timings, timings);
    }
  })();
  return status();
}

function stop() { if (job && job.running) job.stopRequested = true; return status(); }
const waitIdle = () => jobPromise || Promise.resolve();

/* ------------------------------ Pobieranie modeli ------------------------------ */

const WHISPER_URL = (name) => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${name}.bin`;

function pullStatus() { return pull; }

function pullModel(kind, name) {
  if (pull && pull.running) throw new Error(`Pobieranie ${pull.name} już trwa.`);
  if (kind === "ollama" && !/^[\w.\-/]+(:[\w.\-]+)?$/.test(name || "")) throw new Error("Niepoprawna nazwa modelu.");
  if (kind === "whisper" && !["tiny", "base", "small"].includes(name)) throw new Error("Model whisper: tiny, base albo small.");
  pull = { kind, name, running: true, status: "start", completed: 0, total: 0, error: "", at: new Date().toISOString() };
  (async () => {
    try {
      if (kind === "ollama") {
        const res = await fetch(`${config.ollamaUrl.replace(/\/$/, "")}/api/pull`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: name, stream: true }) });
        if (!res.ok || !res.body) throw new Error(`Ollama: HTTP ${res.status}`);
        let buf = "";
        for await (const chunk of res.body) {
          buf += Buffer.from(chunk).toString("utf8");
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            const ev = JSON.parse(line);
            if (ev.error) throw new Error(ev.error);
            pull.status = ev.status || pull.status;
            if (ev.total) { pull.total = ev.total; pull.completed = ev.completed || 0; }
          }
        }
        if (!config.model) { config.model = name; writeJson(F.config, config); }
      } else {
        fs.mkdirSync(MODELS_DIR, { recursive: true });
        const file = path.join(MODELS_DIR, `ggml-${name}.bin`);
        const res = await fetch(WHISPER_URL(name), { headers: { "User-Agent": "osint-ig" } });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        pull.total = Number(res.headers.get("content-length")) || 0;
        const out = fs.createWriteStream(`${file}.part`);
        for await (const chunk of res.body) {
          out.write(Buffer.from(chunk));
          pull.completed += chunk.length;
          pull.status = "pobieranie";
        }
        await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
        fs.renameSync(`${file}.part`, file);
      }
      pull.status = "gotowe";
    } catch (e) {
      pull.error = e.message;
      pull.status = "błąd";
    } finally {
      pull.running = false;
      detected = null;
    }
  })();
  return pull;
}

/* ------------------------------------ API ------------------------------------ */

function configure(input) {
  const next = { ...config };
  const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v)));
  const bool = (v) => v === true || v === "1" || v === "true";
  if (input.ollamaUrl !== undefined) {
    if (!/^https?:\/\/[\w.\-]+(:\d+)?\/?$/.test(input.ollamaUrl)) throw new Error("Adres Ollamy: np. http://127.0.0.1:11434");
    next.ollamaUrl = input.ollamaUrl;
  }
  if (input.model !== undefined) next.model = String(input.model).trim();
  if (input.frames !== undefined) next.frames = num(input.frames, 0, 8) | 0;
  if (input.maxAudioSeconds !== undefined) next.maxAudioSeconds = num(input.maxAudioSeconds, 10, 600) | 0;
  for (const k of ["transcribe", "useSession", "keepFrames", "ocr"]) if (input[k] !== undefined) next[k] = bool(input[k]);
  for (const k of ["ffmpeg", "whisperCmd", "whisperModel", "tesseract", "embedModel"]) if (input[k] !== undefined) next[k] = String(input[k]).trim();
  Object.assign(next, cleanPromptFields(input, pick(next)));
  config = next;
  writeJson(F.config, config);
  detected = null;
  visionCache.clear();
  return config;
}

const getConfig = () => ({ ...config });

/** Domyślne teksty i pełny podgląd tego, co dostaje model (z przykładową rolką). */
function prompts() {
  const sample = reelPrompt({ owner: "przyklad.konto", caption: "Weekend w Tatrach #gory #fyp", music: "Utwór — Wykonawca", location: "Zakopane",
    transcript: "Dzisiaj wchodzimy na Kasprowy…", ocr: "KASPROWY WIERCH 1987 m", comments: ["ale widoki!"], imageNote: "Załączone obrazy to 4 klatki z rolki w kolejności." });
  return {
    defaults: { guide: DEFAULT_GUIDE, personGuide: DEFAULT_PERSON_GUIDE },
    fixed: { role: ROLE, guard: GUARD, personGuard: PERSON_GUARD, examples: EXAMPLES },
    preview: { system: SYSTEM(), reel: sample, person: `…lista rolek osoby…\n\n${config.personGuide || DEFAULT_PERSON_GUIDE}\n${PERSON_GUARD}` },
  };
}

/** Wszystkie tematy (do etykiet i edytora): wbudowane + własne, z oznaczeniem aktywnych. */
function topicsInfo() {
  const off = new Set(config.disabledTopics || []);
  return [...TOPICS.map((t) => ({ id: t.id, label: t.label, kw: t.kw, custom: false, active: !off.has(t.id) })),
    ...(config.customTopics || []).map((t) => ({ ...t, custom: true, active: true }))];
}
const getAnalyses = () => analyses;
const getProfiles = () => profiles;
function framePath(reelKey, name) {
  if (!/^[a-f0-9]{8,40}$/.test(String(reelKey)) || !/^(frame-\d+|thumb)\.jpg$/.test(String(name))) return null;
  return path.join(MEDIA_DIR, reelKey, name);
}
function forget(reelKey) {
  delete analyses[reelKey];
  fs.rmSync(path.join(MEDIA_DIR, String(reelKey).replace(/[^a-f0-9]/g, "")), { recursive: true, force: true });
  analysesDb.del(reelKey);
  if (vectors[reelKey]) { delete vectors[reelKey]; vectorsDb.del(reelKey); }
}

module.exports = {
  detect, estimate, start, stop, status, busy, waitIdle, configure, getConfig, getAnalyses, getProfiles, framePath, forget,
  pullModel, pullStatus, prompts, topicsInfo, presetList, applyPreset, savePreset, deletePreset, personTrace, aggregate, recommend, normalizeAnalysis, reelPrompt, setRunner, reload, DEFAULTS, AI_DIR,
  reelGroups, similarReels, entities, embedReels, cleanOcr, EMBED_MODEL,
};
