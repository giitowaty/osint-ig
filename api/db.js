"use strict";

/* ----------------------------------------------------------------------------
 * Magazyn danych: jedna baza SQLite (~/.osint-ig/osint.db) zamiast dużych JSON-ów.
 *
 * Używa wbudowanego w Node modułu `node:sqlite` (Node ≥ 22.13) — bez żadnej
 * zależności. Na starszym Node (albo z OSINT_STORAGE=json) działa jak dawniej:
 * każdy zbiór to plik JSON zapisywany w całości.
 *
 * Zbiór (collection) to lista wpisów z kluczem: wiersz = jeden wpis jako JSON.
 * Zapis jest przyrostowy (jedna rolka, jeden komentarz-wątek), więc baza
 * z dziesiątkami tysięcy wpisów nie jest przepisywana przy każdej zmianie.
 *
 * Przy pierwszym uruchomieniu z SQLite stare pliki JSON są importowane,
 * a potem przemianowane na *.json.zaimportowano (zostają jako kopia).
 * -------------------------------------------------------------------------- */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DATA_DIR = process.env.OSINT_DATA_DIR || path.join(os.homedir(), ".osint-ig");
const DB_FILE = path.join(DATA_DIR, "osint.db");
const BACKUP_DIR = path.join(DATA_DIR, "kopie");

/** Ładuje node:sqlite bez ostrzeżenia „ExperimentalWarning” w konsoli. */
function loadSqlite() {
  if (process.env.OSINT_STORAGE === "json") return { mod: null, why: "wymuszone OSINT_STORAGE=json" };
  const orig = process.emitWarning;
  process.emitWarning = (w, ...rest) => {
    if (/SQLite/i.test(String(w && w.message ? w.message : w))) return;
    return orig.call(process, w, ...rest);
  };
  try {
    return { mod: require("node:sqlite"), why: "" };
  } catch {
    return { mod: null, why: `Node ${process.version} nie ma wbudowanego SQLite (potrzebny ≥ 22.13) — dane w plikach JSON` };
  } finally {
    process.emitWarning = orig;
  }
}

const { mod: sqlite, why: jsonReason } = loadSqlite();
const MODE = sqlite ? "sqlite" : "json";

let db = null;
function open() {
  if (db || !sqlite) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new sqlite.DatabaseSync(DB_FILE);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS docs (
      coll TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL,
      UNIQUE (coll, key)
    );
    CREATE TABLE IF NOT EXISTS imports (coll TEXT PRIMARY KEY, file TEXT, rows INTEGER, at TEXT);
  `);
  return db;
}

function tx(fn) {
  const d = open();
  d.exec("BEGIN");
  try { const r = fn(d); d.exec("COMMIT"); return r; } catch (e) { d.exec("ROLLBACK"); throw e; }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, v) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(v));
  fs.renameSync(`${file}.tmp`, file);
}

const registry = new Map();

/**
 * Zbiór wpisów.
 *  name     — nazwa w bazie (np. "emu_items"),
 *  file     — plik JSON (tryb JSON i źródło importu),
 *  shape    — "array" (lista, klucz z keyOf) albo "map" (obiekt {klucz: wartość}),
 *  keyOf    — klucz wpisu dla shape "array",
 *  snapshot — () => cały bieżący stan (w trybie JSON zapisywany w całości).
 */
function collection(name, { file, shape = "map", keyOf = (v) => v.id, setKey, snapshot }) {
  /** Wpisy [klucz, wartość]; w liście powtórzony lub pusty klucz dostaje przyrostek (setKey poprawia go we wpisie). */
  const toEntries = (all) => {
    if (shape !== "array") return Object.entries(all || {});
    const seen = new Set();
    return (all || []).map((v, i) => {
      let k = String(keyOf(v) ?? "");
      if (!k || seen.has(k)) {
        const baseKey = k || `${name}-${i}`;
        let n = 2;
        while (seen.has(`${baseKey}~${n}`)) n++;
        k = `${baseKey}~${n}`;
        if (setKey) setKey(v, k);
      }
      seen.add(k);
      return [k, v];
    });
  };
  const fromRows = (rows) => (shape === "array" ? rows.map((r) => JSON.parse(r.data)) : Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.data)])));
  const empty = () => (shape === "array" ? [] : {});
  const saveJson = () => writeJson(file, snapshot ? snapshot() : empty());

  function importJson() {
    const d = open();
    if (d.prepare("SELECT 1 FROM imports WHERE coll = ?").get(name)) return;
    let rows = 0;
    if (fs.existsSync(file)) {
      const data = readJson(file, null);
      if (data && (shape === "array" ? Array.isArray(data) : typeof data === "object")) {
        const entries = toEntries(data);
        tx((dd) => {
          const st = dd.prepare("INSERT INTO docs (coll, key, data, updated) VALUES (?, ?, ?, ?) ON CONFLICT (coll, key) DO UPDATE SET data = excluded.data, updated = excluded.updated");
          const now = new Date().toISOString();
          for (const [k, v] of entries) st.run(name, k, JSON.stringify(v), now);
        });
        rows = entries.length;
        try { fs.renameSync(file, `${file}.zaimportowano`); } catch { /* zostaje — import i tak jest zapisany */ }
      }
    }
    d.prepare("INSERT OR REPLACE INTO imports (coll, file, rows, at) VALUES (?, ?, ?, ?)").run(name, file, rows, new Date().toISOString());
  }

  const api = {
    name,
    /** Cały zbiór (lista albo obiekt — jak shape). */
    load() {
      if (MODE === "json") {
        const v = readJson(file, null);
        return shape === "array" ? (Array.isArray(v) ? v : []) : v && typeof v === "object" && !Array.isArray(v) ? v : {};
      }
      importJson();
      return fromRows(open().prepare("SELECT key, data FROM docs WHERE coll = ? ORDER BY rowid").all(name));
    },
    /** Zapis jednego lub kilku wpisów: put(klucz, wartość) albo put([[k, v], …]). */
    put(key, value) {
      if (MODE === "json") return saveJson();
      const entries = Array.isArray(key) ? key : [[key, value]];
      if (!entries.length) return;
      tx((d) => {
        const st = d.prepare("INSERT INTO docs (coll, key, data, updated) VALUES (?, ?, ?, ?) ON CONFLICT (coll, key) DO UPDATE SET data = excluded.data, updated = excluded.updated");
        const now = new Date().toISOString();
        for (const [k, v] of entries) st.run(name, String(k), JSON.stringify(v), now);
      });
    },
    del(key) {
      if (MODE === "json") return saveJson();
      open().prepare("DELETE FROM docs WHERE coll = ? AND key = ?").run(name, String(key));
    },
    /** Zastępuje cały zbiór (np. po wyczyszczeniu albo ponownym dopasowaniu wszystkich wpisów). */
    replace(all) {
      if (MODE === "json") return writeJson(file, all);
      const entries = toEntries(all);
      tx((d) => {
        d.prepare("DELETE FROM docs WHERE coll = ?").run(name);
        const st = d.prepare("INSERT INTO docs (coll, key, data, updated) VALUES (?, ?, ?, ?) ON CONFLICT (coll, key) DO UPDATE SET data = excluded.data, updated = excluded.updated");
        const now = new Date().toISOString();
        for (const [k, v] of entries) st.run(name, k, JSON.stringify(v), now);
      });
    },
    count() {
      if (MODE === "json") { const v = api.load(); return shape === "array" ? v.length : Object.keys(v).length; }
      return open().prepare("SELECT COUNT(*) AS n FROM docs WHERE coll = ?").get(name).n;
    },
    file,
  };
  registry.set(name, api);
  return api;
}

const LABELS = {
  emu_items: "aktywność znajomych (emulator)",
  emu_comments: "komentarze (rolki z komentarzami)",
  ai_analyses: "analizy AI rolek",
  ai_profiles: "profile osób (AI)",
  ai_vectors: "wektory treści (grupy rolek)",
};

function sizeOf(f) { try { return fs.statSync(f).size; } catch { return 0; } }

/** Stan magazynu do panelu „Baza danych”. */
function info() {
  const colls = [...registry.values()].map((c) => ({ name: c.name, label: LABELS[c.name] || c.name, rows: c.count() }));
  let size = 0;
  if (MODE === "sqlite") size = sizeOf(DB_FILE) + sizeOf(`${DB_FILE}-wal`);
  else for (const c of registry.values()) size += sizeOf(c.file);
  return {
    mode: MODE, reason: MODE === "json" ? jsonReason : "", file: MODE === "sqlite" ? DB_FILE : DATA_DIR, size, dataDir: DATA_DIR,
    sqliteVersion: MODE === "sqlite" ? open().prepare("SELECT sqlite_version() AS v").get().v : "",
    collections: colls, backups: listBackups(),
  };
}

function listBackups() {
  try {
    return fs.readdirSync(BACKUP_DIR).filter((f) => /^osint-.*\.(db|json)$/.test(f)).sort().reverse()
      .map((f) => ({ name: f, size: sizeOf(path.join(BACKUP_DIR, f)), at: fs.statSync(path.join(BACKUP_DIR, f)).mtime.toISOString() }));
  } catch { return []; }
}

/** Wszystkie zbiory jako jeden obiekt JSON (eksport / kopia w trybie JSON). */
function exportAll() {
  const out = { format: "osint-ig", version: 1, exportedAt: new Date().toISOString(), mode: MODE, collections: {} };
  for (const c of registry.values()) out.collections[c.name] = c.load();
  return out;
}

/**
 * Kopia zapasowa do ~/.osint-ig/kopie/: w SQLite spójna kopia całej bazy
 * (VACUUM INTO), w trybie JSON — eksport wszystkich zbiorów. Zostaje `keep` najnowszych.
 */
function backup({ keep = 10, tag = "" } = {}) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").replace(/\..*$/, "");
  const name = `osint-${stamp}${tag ? `-${tag}` : ""}.${MODE === "sqlite" ? "db" : "json"}`;
  const file = path.join(BACKUP_DIR, name);
  if (MODE === "sqlite") {
    fs.rmSync(file, { force: true });
    open().prepare("VACUUM INTO ?").run(file);
  } else {
    writeJson(file, exportAll());
  }
  const all = listBackups();
  for (const b of all.slice(keep)) fs.rmSync(path.join(BACKUP_DIR, b.name), { force: true });
  return { name, file, size: sizeOf(file) };
}

/** Automatyczna kopia raz na dobę (wołane przy starcie serwera i co godzinę). */
function autoBackup() {
  try {
    const last = listBackups().find((b) => b.name.includes("-auto"));
    if (last && Date.now() - Date.parse(last.at) < 24 * 3600e3) return null;
    if (![...registry.values()].some((c) => c.count() > 0)) return null;
    return backup({ keep: 10, tag: "auto" });
  } catch { return null; }
}

function backupPath(name) {
  if (!/^osint-[\w-]+\.(db|json)$/.test(String(name || ""))) return null;
  const f = path.join(BACKUP_DIR, name);
  return fs.existsSync(f) ? f : null;
}

function close() { if (db) { db.close(); db = null; } }

module.exports = { MODE, DB_FILE, BACKUP_DIR, collection, info, exportAll, backup, autoBackup, backupPath, close };
