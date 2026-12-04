"use strict";

/* ----------------------------------------------------------------------------
 * Harmonogram modułu emulatora: przeglądanie Rolki → Znajomi co N minut,
 * tylko w wybranych godzinach, z dziennym limitem rolek.
 *
 * Każde uruchomienie: (opcjonalnie) start emulatora z AVD i czekanie na
 * system → przeglądanie (android.start) → (opcjonalnie) zamknięcie emulatora,
 * jeśli to harmonogram go uruchomił. Kolejny termin z losowym rozrzutem ±15%,
 * żeby nie było stałego wzorca. Konfiguracja i historia w
 * ~/.osint-ig/emulator/schedule.json — harmonogram wraca po restarcie serwera.
 * Działa, dopóki działa serwer OSINT-IG (npm start / aplikacja desktop).
 * -------------------------------------------------------------------------- */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const android = require("./android");

const DATA_DIR = process.env.OSINT_DATA_DIR || path.join(os.homedir(), ".osint-ig");
const FILE = path.join(DATA_DIR, "emulator", "schedule.json");
const TICK_MS = Number(process.env.OSINT_SCHEDULE_TICK_MS) || 20000;
const SERIAL = /^[A-Za-z0-9._:-]{0,64}$/;
const AVD = /^[A-Za-z0-9._-]{0,80}$/;

const DEFAULTS = {
  enabled: false,
  everyMinutes: 180,
  fromHour: 8,
  toHour: 23,
  serial: "",
  avd: "",
  closeAfter: true,
  max: 40,
  minWait: 4,
  maxWait: 11,
  openTab: true,
  copyLinks: true,
  readComments: true,
  commentPages: 2,
  dailyMaxReels: 300,
};

const state = { config: { ...DEFAULTS }, nextAt: null, phase: "", day: "", todayScanned: 0, history: [] };
try {
  const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
  Object.assign(state.config, j.config || {});
  Object.assign(state, { nextAt: j.nextAt || null, day: j.day || "", todayScanned: j.todayScanned || 0, history: Array.isArray(j.history) ? j.history : [] });
} catch { /* brak pliku */ }

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const { config, nextAt, day, todayScanned, history } = state;
    fs.writeFileSync(FILE + ".tmp", JSON.stringify({ config, nextAt, day, todayScanned, history }, null, 1));
    fs.renameSync(FILE + ".tmp", FILE);
  } catch { /* zapis nieistotny dla działania */ }
}

const int = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const bool = (v, d) => (v === undefined || v === null ? d : v === true || v === "1" || v === "true");

/** Walidacja i zapis ustawień (z parametrów zapytania). */
function configure(input) {
  const c = state.config;
  const serial = input.serial ?? c.serial;
  const avd = input.avd ?? c.avd;
  if (!SERIAL.test(serial)) throw new Error("Niepoprawny identyfikator urządzenia.");
  if (!AVD.test(avd)) throw new Error("Niepoprawna nazwa emulatora (AVD).");
  const next = {
    enabled: bool(input.enabled, c.enabled),
    everyMinutes: int(input.everyMinutes, 15, 24 * 60, c.everyMinutes),
    fromHour: int(input.fromHour, 0, 23, c.fromHour),
    toHour: int(input.toHour, 0, 24, c.toHour),
    serial, avd,
    closeAfter: bool(input.closeAfter, c.closeAfter),
    max: int(input.max, 1, 1000, c.max),
    minWait: int(input.minWait, 2, 60, c.minWait),
    maxWait: int(input.maxWait, 3, 120, c.maxWait),
    openTab: bool(input.openTab, c.openTab),
    copyLinks: bool(input.copyLinks, c.copyLinks),
    readComments: bool(input.readComments, c.readComments ?? true),
    commentPages: int(input.commentPages, 1, 6, c.commentPages ?? 2),
    dailyMaxReels: int(input.dailyMaxReels, 1, 5000, c.dailyMaxReels),
  };
  if (next.maxWait <= next.minWait) next.maxWait = next.minWait + 1;
  const turnedOn = next.enabled && !c.enabled;
  state.config = next;
  if (!next.enabled) state.nextAt = null;
  else if (turnedOn || !state.nextAt) state.nextAt = new Date(Date.now() + 5000).toISOString();
  save();
  return status();
}

function inWindow(c, d = new Date()) {
  if (c.fromHour === c.toHour || (c.fromHour === 0 && c.toHour === 24)) return true;
  const h = d.getHours();
  return c.fromHour < c.toHour ? h >= c.fromHour && h < c.toHour : h >= c.fromHour || h < c.toHour;
}

const today = () => new Date().toLocaleDateString("sv-SE");

function plan(fromMs = Date.now()) {
  const jitter = 1 + (Math.random() * 0.3 - 0.15);
  state.nextAt = new Date(fromMs + state.config.everyMinutes * 60000 * jitter).toISOString();
}

let busy = false;

async function runOnce(reason) {
  if (busy || android.status().running) return { skipped: "przeglądanie już trwa" };
  busy = true;
  const c = state.config;
  if (state.day !== today()) { state.day = today(); state.todayScanned = 0; }
  const entry = { startedAt: new Date().toISOString(), reason, scanned: 0, found: 0, withFriends: 0, stopReason: "", error: "", device: "", launchedEmulator: false };
  try {
    const left = c.dailyMaxReels - state.todayScanned;
    if (left <= 0) { entry.stopReason = `dzienny limit ${c.dailyMaxReels} rolek`; return entry; }

    state.phase = "szukam urządzenia";
    const devices = (await android.listDevices()).filter((d) => d.state === "device");
    let serial = c.serial && devices.some((d) => d.serial === c.serial) ? c.serial : c.serial ? "" : devices[0]?.serial || "";
    if (!serial && c.avd) {
      state.phase = `uruchamiam emulator ${c.avd}`;
      android.launchAvd(c.avd);
      entry.launchedEmulator = true;
      serial = await android.waitForBoot(240000, c.serial || undefined);
      state.phase = "system gotowy, chwila na start usług";
      await new Promise((r) => setTimeout(r, 15000));
    }
    if (!serial) throw new Error(c.serial ? `Urządzenie ${c.serial} nie jest podłączone.` : "Brak podłączonego urządzenia i nie wybrano emulatora (AVD) do uruchomienia.");
    entry.device = serial;

    state.phase = "przeglądanie";
    android.start({ serial, max: Math.min(c.max, left), openTab: c.openTab, copyLinks: c.copyLinks, readComments: c.readComments, commentPages: c.commentPages, minWait: c.minWait * 1000, maxWait: c.maxWait * 1000 });
    await android.waitIdle();
    const r = android.status();
    Object.assign(entry, { scanned: r.scanned, found: r.found, withFriends: r.withFriends, stopReason: r.stopReason, error: r.error });
    state.todayScanned += r.scanned;
  } catch (e) {
    entry.error = e.message;
    entry.stopReason = "błąd";
  } finally {
    if (entry.launchedEmulator && c.closeAfter && entry.device) {
      state.phase = "zamykam emulator";
      await android.killEmulator(entry.device);
    }
    entry.endedAt = new Date().toISOString();
    state.history.unshift(entry);
    state.history = state.history.slice(0, 50);
    state.phase = "";
    if (state.config.enabled) plan();
    busy = false;
    save();
  }
  return entry;
}

async function tick() {
  const c = state.config;
  if (!c.enabled || busy || !state.nextAt) return;
  if (Date.now() < Date.parse(state.nextAt)) return;
  // Trwa analiza AI — przeglądanie poczeka, żeby nie dusić komputera.
  if (require("./reel-ai").busy()) return;
  if (!inWindow(c)) {
    // Poza godzinami: sprawdzimy ponownie za kwadrans, bez nadrabiania zaległych uruchomień.
    state.nextAt = new Date(Date.now() + 15 * 60000).toISOString();
    return;
  }
  await runOnce("harmonogram");
}

let timer = null;
function startScheduler() {
  if (timer) return;
  timer = setInterval(() => void tick().catch(() => {}), TICK_MS);
  timer.unref();
}

function runNow() {
  if (busy || android.status().running) throw new Error("Przeglądanie już trwa.");
  void runOnce("ręcznie (teraz)");
  return status();
}

function status() {
  return { ...state, busy, inWindow: inWindow(state.config), history: state.history.slice(0, 20) };
}

module.exports = { configure, status, runNow, startScheduler, tick, runOnce, inWindow, DEFAULTS };
