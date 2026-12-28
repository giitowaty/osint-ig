"use strict";

/* ----------------------------------------------------------------------------
 * Przeglądarki z rodziny Chromium na tym komputerze (Edge, Chrome, Chromium,
 * Brave). Używają ich zapis PDF (api/watch.js) i okno logowania
 * (api/login-window.js). Inną wskazuje zmienna OSINT_BROWSER.
 * -------------------------------------------------------------------------- */

const fs = require("node:fs");
const path = require("node:path");

/** Gdzie szukać: pełne ścieżki, a na Linuksie nazwy poleceń. */
function browserCandidates() {
  const env = process.env.OSINT_BROWSER ? [process.env.OSINT_BROWSER] : [];
  if (process.platform === "win32") {
    const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    return [...env, ...roots.flatMap((r) => [path.join(r, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(r, "Google", "Chrome", "Application", "chrome.exe")])];
  }
  if (process.platform === "darwin") {
    return [...env, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"];
  }
  return [...env, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];
}

const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

/** Tylko te, które naprawdę są na dysku, jako pełne ścieżki (nazwy poleceń szukane w PATH). */
function installedBrowsers() {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const seen = new Set();
  return browserCandidates()
    .map((b) => (path.isAbsolute(b) ? [b] : dirs.map((d) => path.join(d, b))).find(isFile))
    .filter((file) => {
      // google-chrome i google-chrome-stable to zwykle ten sam plik.
      const real = file && fs.realpathSync(file);
      return real && !seen.has(real) && seen.add(real);
    });
}

const NAMES = [[/edge/i, "Microsoft Edge"], [/brave/i, "Brave"], [/chromium/i, "Chromium"], [/chrome/i, "Google Chrome"]];

/** Nazwa do pokazania użytkownikowi. */
function browserName(file) {
  const known = NAMES.find(([re]) => re.test(path.basename(file)));
  return known ? known[1] : path.basename(file);
}

module.exports = { browserCandidates, installedBrowsers, browserName };
