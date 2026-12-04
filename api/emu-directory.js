"use strict";

/* ----------------------------------------------------------------------------
 * Słownik „imię i nazwisko → nick” dla modułu emulatora.
 *
 * Instagram nad rolką pisze czasem imię („Ola Nowak polubiła”) zamiast nazwy
 * konta. Słownik budujemy z listy obserwowanych konta sesji (IG podaje przy
 * każdym koncie full_name) + ręczne przypisania (aliasy), które mają
 * pierwszeństwo. Dopasowanie:
 *   1) alias ręczny,
 *   2) dokładne imię i nazwisko (bez wielkości liter i polskich znaków),
 *   3) samo imię / pierwszy człon — tylko gdy jednoznaczne,
 *   4) nazwa wyglądająca jak nick, która jest na liście obserwowanych.
 * Gdy kandydatów jest kilku — nie zgadujemy, zwracamy listę do wyboru.
 * -------------------------------------------------------------------------- */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const USERNAME = /^[a-z0-9._]{1,30}$/;
const DATA_DIR = process.env.OSINT_DATA_DIR || path.join(os.homedir(), ".osint-ig");
const FILE = path.join(DATA_DIR, "emulator", "directory.json");

/** Bez wielkości liter, polskich znaków, emoji i nadmiarowych spacji. */
function norm(s) {
  return String(s || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/Ł/g, "l")
    .toLowerCase().replace(/[^\p{L}\p{N}\s.'-]/gu, " ").replace(/\s+/g, " ").trim();
}

let dir = { people: {}, aliases: {}, source: "", updatedAt: null };
try {
  const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
  if (j && typeof j.people === "object") dir = { people: j.people || {}, aliases: j.aliases || {}, source: j.source || "", updatedAt: j.updatedAt || null };
} catch { /* brak pliku */ }

function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE + ".tmp", JSON.stringify(dir));
  fs.renameSync(FILE + ".tmp", FILE);
}

/** Dodaje/aktualizuje osoby: { username: fullName }. Zwraca liczbę wpisów w słowniku. */
function addPeople(map, source) {
  for (const [u, name] of Object.entries(map || {})) {
    const k = String(u).toLowerCase();
    if (USERNAME.test(k)) dir.people[k] = String(name || "").slice(0, 120);
  }
  dir.source = source || dir.source;
  dir.updatedAt = new Date().toISOString();
  save();
  return Object.keys(dir.people).length;
}

/** Ręczne przypisanie: „Ola Nowak” → ola_n. Pusty username usuwa alias. */
function setAlias(name, username) {
  const k = norm(name);
  if (!k) throw new Error("Brak imienia do przypisania.");
  const u = String(username || "").replace(/^@/, "").trim().toLowerCase();
  if (!u) delete dir.aliases[k];
  else if (!USERNAME.test(u)) throw new Error("Niepoprawny nick Instagram.");
  else dir.aliases[k] = u;
  save();
}

function clearPeople() {
  dir.people = {};
  dir.source = "";
  dir.updatedAt = new Date().toISOString();
  save();
}

/**
 * Zamienia nazwę z ekranu na nick.
 * @returns {{ username: string|null, method: string, candidates: string[] }}
 */
function resolve(name) {
  const raw = String(name || "").replace(/^@/, "").trim();
  const k = norm(raw);
  if (!k) return { username: null, method: "", candidates: [] };
  if (dir.aliases[k]) return { username: dir.aliases[k], method: "ręcznie", candidates: [] };
  const lower = raw.toLowerCase();
  if (USERNAME.test(lower) && dir.people[lower] !== undefined) return { username: lower, method: "nick", candidates: [] };

  const full = [];
  const first = [];
  for (const [u, fullName] of Object.entries(dir.people)) {
    const n = norm(fullName);
    if (!n) continue;
    if (n === k) full.push(u);
    else if (!k.includes(" ") && n.split(" ")[0] === k) first.push(u);
  }
  if (full.length === 1) return { username: full[0], method: "imię i nazwisko", candidates: [] };
  if (full.length > 1) return { username: null, method: "niejednoznaczne", candidates: full.slice(0, 10) };
  if (first.length === 1) return { username: first[0], method: "samo imię", candidates: [] };
  if (first.length > 1) return { username: null, method: "niejednoznaczne", candidates: first.slice(0, 10) };
  if (USERNAME.test(raw)) return { username: lower, method: "wygląda jak nick", candidates: [] };
  return { username: null, method: "nie znaleziono", candidates: [] };
}

function summary() {
  return { count: Object.keys(dir.people).length, aliases: { ...dir.aliases }, source: dir.source, updatedAt: dir.updatedAt };
}

/** Czy nick jest na liście obserwowanych (słownik) albo ma ręczne przypisanie. */
function isKnown(u) {
  const k = String(u || "").toLowerCase();
  return Object.hasOwn(dir.people, k) || Object.values(dir.aliases).includes(k);
}

module.exports = { norm, resolve, addPeople, setAlias, clearPeople, summary, isKnown, people: () => ({ ...dir.people }), fullNameOf: (u) => dir.people[u] || "" };
