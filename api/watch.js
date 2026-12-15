"use strict";

/* ----------------------------------------------------------------------------
 * Zmiany obserwujących: ile osób przybyło / ubyło od ostatniego sprawdzenia
 * profilu i kto to jest.
 *
 * Bez bazy danych — jedynym zapisem są raporty w ~/.osint-ig/raporty/<konto>/:
 *   obserwujacy-<konto>-<data>.pdf   — do czytania (gdy jest Edge/Chrome),
 *   obserwujacy-<konto>-<data>.html  — ten sam raport; w środku zaszyta lista
 *                                     kont (JSON), z której liczy się różnica.
 * Przy kolejnym sprawdzeniu program czyta najnowszy raport tego konta
 * i porównuje z nową listą. Raporty można kopiować, archiwizować i usuwać
 * jak zwykłe pliki; porównać da się też dowolne dwa z nich.
 * -------------------------------------------------------------------------- */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const DATA_DIR = process.env.OSINT_DATA_DIR || path.join(os.homedir(), ".osint-ig");
const REPORTS_DIR = path.join(DATA_DIR, "raporty");
const USERNAME = /^[a-z0-9._]{1,30}$/;
const SNAP_RE = /<script type="application\/json" id="osint-ig-snapshot">([\s\S]*?)<\/script>/;
const LISTS = { followers: "obserwujący", following: "obserwowani" };

let runFile = (file, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: opts.timeout || 90000, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => {
    if (err) { err.stderr = String(stderr || "").slice(-400); return reject(err); }
    resolve(String(stdout || ""));
  });
});
function setRunner(fn) { runFile = fn; }

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const stamp = (d) => d.toISOString().replace(/[:T]/g, "-").replace(/\..*$/, "").slice(0, 16);
const dt = (s) => new Date(s).toLocaleString("pl-PL", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

function checkUsername(u) {
  const v = String(u || "").replace(/^@/, "").trim().toLowerCase();
  if (!USERNAME.test(v)) throw new Error("Niepoprawna nazwa konta.");
  return v;
}

/* --------------------------------- Raporty na dysku --------------------------------- */

/** Odczyt listy kont zaszytej w raporcie HTML. */
function readSnapshot(file) {
  try {
    const m = fs.readFileSync(file, "utf8").match(SNAP_RE);
    if (!m) return null;
    const s = JSON.parse(m[1]);
    return s && s.format === "osint-ig-obserwujacy" && USERNAME.test(s.username) ? s : null;
  } catch { return null; }
}

const metaCache = new Map(); // plik → { mtime, meta }

/** Raporty (najnowsze pierwsze): jednego konta albo wszystkich. */
function listReports(username) {
  const users = username ? [checkUsername(username)] : (() => {
    try { return fs.readdirSync(REPORTS_DIR).filter((d) => USERNAME.test(d)); } catch { return []; }
  })();
  const out = [];
  for (const u of users) {
    const dir = path.join(REPORTS_DIR, u);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".html")); } catch { continue; }
    for (const f of files) {
      const file = path.join(dir, f);
      const mtime = fs.statSync(file).mtimeMs;
      let c = metaCache.get(file);
      if (!c || c.mtime !== mtime) {
        const s = readSnapshot(file);
        c = { mtime, meta: s && {
          username: s.username, takenAt: s.takenAt,
          counts: s.counts || {}, fetched: Object.fromEntries(Object.keys(LISTS).filter((k) => s[k]).map((k) => [k, s[k].users.length])),
          truncated: Object.fromEntries(Object.keys(LISTS).filter((k) => s[k]).map((k) => [k, !!s[k].truncated])),
          change: s.change || null,
        } };
        metaCache.set(file, c);
      }
      if (!c.meta) continue;
      const pdf = file.replace(/\.html$/, ".pdf");
      out.push({ ...c.meta, name: `${u}/${f}`, pdf: fs.existsSync(pdf) ? `${u}/${path.basename(pdf)}` : "" });
    }
  }
  return out.sort((a, b) => String(b.takenAt).localeCompare(String(a.takenAt)));
}

/** Konta, które były sprawdzane: ostatni raport i ostatnia zmiana. */
function watched() {
  const by = new Map();
  for (const r of listReports()) {
    const e = by.get(r.username) || { username: r.username, reports: 0, last: r };
    e.reports++;
    by.set(r.username, e);
  }
  return [...by.values()].sort((a, b) => String(b.last.takenAt).localeCompare(String(a.last.takenAt)));
}

/** Ścieżka pliku raportu z nazwy „konto/plik.html|pdf” (bez wychodzenia poza folder raportów). */
function reportPath(name) {
  const m = String(name || "").match(/^([a-z0-9._]{1,30})\/(obserwujacy-[a-z0-9._]{1,30}-[\d-]{16}(?:-\d+)?\.(html|pdf))$/);
  if (!m) return null;
  const f = path.join(REPORTS_DIR, m[1], m[2]);
  return fs.existsSync(f) ? f : null;
}

function deleteReport(name) {
  const f = reportPath(name);
  if (!f || !f.endsWith(".html")) throw new Error("Nie ma takiego raportu.");
  fs.rmSync(f, { force: true });
  fs.rmSync(f.replace(/\.html$/, ".pdf"), { force: true });
  metaCache.delete(f);
}

/* --------------------------------- Porównanie --------------------------------- */

/**
 * Różnica dwóch list. Instagram podaje listy od najnowszych, a lista ucięta
 * limitem obejmuje tylko najnowsze osoby, więc obie strony liczymy wyłącznie
 * w zakresie, który na pewno porównano:
 *  - „przybyło”: gdy poprzednia lista była ucięta, nowa jest tylko osoba stojąca
 *    przed najstarszą osobą znaną z poprzedniej listy. Dalsze mogły po prostu nie
 *    zmieścić się w poprzednim limicie (limit podniesiony z 300 na 1000 albo
 *    starsza osoba, która wskoczyła na koniec listy, gdy ktoś inny odszedł);
 *  - „ubyło”: gdy obecna lista jest ucięta, tylko w zakresie, który objęła
 *    (reszta mogła wypaść poza limit). Pełna obecna lista rozstrzyga wszystko.
 */
function diffList(prev, cur) {
  if (!prev || !cur) return null;
  const old = new Set(prev.users);
  const now = new Set(cur.users);
  let cutoff = cur.users.length;
  if (prev.truncated) {
    let last = -1;
    for (let i = cur.users.length - 1; i >= 0; i--) if (old.has(cur.users[i])) { last = i; break; }
    // Brak części wspólnej: ucięta obecna lista jest w całości nowsza od poprzedniej;
    // przy pełnej nie da się odróżnić nowych osób od starszych, więc nie zgłaszamy żadnej.
    cutoff = last >= 0 ? last : cur.truncated ? cur.users.length : 0;
  }
  const added = cur.users.filter((u, i) => i < cutoff && !old.has(u));
  const truncated = !!(prev.truncated || cur.truncated);
  const window = cur.truncated ? Math.max(0, cur.users.length - added.length) : Infinity;
  const removed = prev.users.filter((u, i) => !now.has(u) && i < window);
  const names = { ...(prev.fullNames || {}), ...(cur.fullNames || {}) };
  const person = (u) => ({ username: u, fullName: names[u] || "" });
  return {
    added: added.map(person), removed: removed.map(person), truncated,
    before: prev.users.length, after: cur.users.length,
    countBefore: prev.count ?? null, countAfter: cur.count ?? null,
  };
}

function diffSnapshots(prev, cur) {
  const out = {};
  for (const k of Object.keys(LISTS)) out[k] = diffList(prev && prev[k], cur[k]);
  return out;
}

/** Krótki opis zmiany do listy raportów. */
function summarize(diff) {
  const c = {};
  for (const k of Object.keys(LISTS)) if (diff[k]) c[k] = { added: diff[k].added.length, removed: diff[k].removed.length };
  return c;
}

/* --------------------------------- Raport HTML / PDF --------------------------------- */

function peopleTable(list, cur, other) {
  if (!list.length) return `<p class="muted">brak</p>`;
  return `<table class="list"><tr><th>#</th><th>Konto</th><th>Imię i nazwisko</th><th></th></tr>${list.map((p, i) => {
    const mutual = other && other.has(p.username);
    return `<tr><td class="muted">${i + 1}</td><td><a href="https://www.instagram.com/${esc(encodeURIComponent(p.username))}/">@${esc(p.username)}</a></td><td>${esc(p.fullName || "—")}</td><td class="muted">${mutual ? "obserwują się nawzajem" : ""}</td></tr>`;
  }).join("")}</table>`;
}

function renderReport(snap, prev, diff) {
  const blocks = Object.keys(LISTS).filter((k) => snap[k]).map((k) => {
    const d = diff[k];
    const otherKey = k === "followers" ? "following" : "followers";
    const other = snap[otherKey] ? new Set(snap[otherKey].users) : null;
    const s = snap[k];
    const count = s.count != null ? s.count.toLocaleString("pl-PL") : "?";
    const head = `<h2>${k === "followers" ? "Obserwujący" : "Obserwowani"} <span class="muted">· ${count} na profilu, pobrano ${s.users.length.toLocaleString("pl-PL")}${s.truncated ? ` (limit ${s.users.length})` : ""}</span></h2>`;
    if (!d) return `<section>${head}<p>To pierwszy raport z tą listą — kolejne sprawdzenie pokaże zmiany względem tego stanu.</p></section>`;
    const delta = d.countBefore != null && d.countAfter != null ? d.countAfter - d.countBefore : null;
    return `<section>${head}
      <div class="stats">
        <div class="plus"><b>+${d.added.length}</b><span>${k === "followers" ? "nowych obserwujących" : "nowo obserwowanych"}</span></div>
        <div class="minus"><b>−${d.removed.length}</b><span>${k === "followers" ? "przestało obserwować" : "już nieobserwowanych"}${d.truncated ? "*" : ""}</span></div>
        ${delta != null ? `<div><b>${delta > 0 ? "+" : ""}${delta.toLocaleString("pl-PL")}</b><span>zmiana licznika na profilu</span></div>` : ""}
      </div>
      ${d.truncated ? `<p class="muted small">* Lista była ucięta limitem — „ubyło” liczone tylko w porównanym zakresie; nowe osoby są pewne (Instagram podaje listę od najnowszych).</p>` : ""}
      <h3>Przybyło (${d.added.length})</h3>${peopleTable(d.added, k, other)}
      <h3>Ubyło (${d.removed.length})</h3>${peopleTable(d.removed, k, null)}
    </section>`;
  }).join("\n");
  const json = JSON.stringify(snap).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="pl"><head><meta charset="utf-8"><title>Obserwujący @${esc(snap.username)} — ${esc(dt(snap.takenAt))}</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  body { font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1c1917; max-width: 900px; margin: 0 auto; padding: 24px; }
  header { border-bottom: 3px solid #1c1917; padding-bottom: 10px; }
  h1 { font: 700 28px Georgia, serif; margin: 0; }
  h2 { font: 700 16px Georgia, serif; border-top: 1px solid #d6d3d1; padding-top: 12px; margin: 22px 0 8px; }
  h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .07em; color: #57534e; margin: 14px 0 4px; }
  .muted { color: #78716c; font-weight: 400; } .small { font-size: 11px; }
  .stats { display: flex; gap: 10px; flex-wrap: wrap; }
  .stats div { border: 1px solid #d6d3d1; padding: 8px 14px; min-width: 120px; }
  .stats b { display: block; font: 700 24px Georgia, serif; } .stats span { font-size: 11px; color: #78716c; }
  .plus b { color: #15803d; } .minus b { color: #b91c1c; }
  table.list { border-collapse: collapse; width: 100%; } .list th { text-align: left; font-size: 11px; color: #78716c; border-bottom: 1px solid #1c1917; padding: 3px 6px; }
  .list td { border-bottom: 1px solid #e7e5e4; padding: 3px 6px; } .list tr { break-inside: avoid; }
  a { color: #9a3412; } footer { margin-top: 24px; font-size: 10px; color: #a8a29e; }
</style></head><body>
<header><h1>@${esc(snap.username)} — zmiany obserwujących</h1>
<div class="muted">Sprawdzenie: <b>${esc(dt(snap.takenAt))}</b>${prev ? ` · porównanie z raportem z ${esc(dt(prev.takenAt))}` : " · pierwszy raport tego konta"}${snap.sessionAccount ? ` · sesja @${esc(snap.sessionAccount)}` : ""}</div></header>
${blocks}
<footer>OSINT-IG · raport wygenerowany lokalnie. Listy pochodzą z Instagrama (przez sesję); konto prywatne pokazuje listy tylko obserwującym. Ten plik zawiera też dane do kolejnego porównania — nie edytuj go.</footer>
<script type="application/json" id="osint-ig-snapshot">${json}</script>
</body></html>`;
}

/** Edge/Chrome/Chromium do zapisu PDF (bez dodatkowych bibliotek). */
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

async function htmlToPdf(htmlFile) {
  const pdf = htmlFile.replace(/\.html$/, ".pdf");
  const errors = [];
  for (const b of browserCandidates()) {
    if (path.isAbsolute(b) && !fs.existsSync(b)) continue;
    try {
      await runFile(b, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        "--no-pdf-header-footer", `--print-to-pdf=${pdf}`, pathToFileURL(htmlFile).href], { timeout: 90000 });
      if (fs.existsSync(pdf) && fs.statSync(pdf).size > 0) return { pdf, browser: b };
    } catch (e) { errors.push(`${path.basename(b)}: ${e.code === "ENOENT" ? "brak" : (e.stderr || e.message || "").slice(0, 100)}`); }
  }
  return { pdf: "", browser: "", error: errors.length ? `PDF nie powstał (${errors.slice(0, 3).join("; ")})` : "Nie znaleziono Edge/Chrome do zapisu PDF — jest raport HTML (otwórz i wydrukuj do PDF)." };
}

/* --------------------------------- Sprawdzenie --------------------------------- */

/**
 * Pobiera listy przez sesję IG, porównuje z ostatnim raportem i zapisuje nowy raport.
 * `fetchList(type, limit, user)` i `fetchUser()` wstrzykuje serwer (api/instagram.js).
 */
async function check({ username, lists = ["followers", "following"], limit = 1000, fetchUser, fetchList, sessionAccount = "", log = () => {} }) {
  const u = checkUsername(username);
  const types = lists.filter((k) => LISTS[k]);
  if (!types.length) throw new Error("Wybierz obserwujących lub obserwowanych.");
  const user = await fetchUser();
  const counts = {
    followers: user.edge_followed_by ? user.edge_followed_by.count : user.follower_count ?? null,
    following: user.edge_follow ? user.edge_follow.count : user.following_count ?? null,
  };
  const snap = { format: "osint-ig-obserwujacy", version: 1, username: u, takenAt: new Date().toISOString(), sessionAccount, counts, isPrivate: !!user.is_private };
  for (const k of types) {
    log(`Pobieram listę: ${LISTS[k]} @${u} (limit ${limit})…`);
    const r = await fetchList(k, limit, user);
    snap[k] = { users: r.users.map((x) => String(x).toLowerCase()), fullNames: r.fullNames || {}, truncated: !!r.truncated, count: counts[k], stopReason: r.stopReason || "" };
  }
  // Poprzedni raport z tymi listami (najnowszy).
  const prevMeta = listReports(u).find((r) => types.some((k) => r.fetched[k] != null));
  const prev = prevMeta ? readSnapshot(path.join(REPORTS_DIR, prevMeta.name)) : null;
  const diff = diffSnapshots(prev, snap);
  snap.change = summarize(diff);
  snap.previous = prev ? { takenAt: prev.takenAt, name: prevMeta.name } : null;

  const dir = path.join(REPORTS_DIR, u);
  fs.mkdirSync(dir, { recursive: true });
  let base = `obserwujacy-${u}-${stamp(new Date(snap.takenAt))}`;
  for (let n = 2; fs.existsSync(path.join(dir, `${base}.html`)); n++) base = `obserwujacy-${u}-${stamp(new Date(snap.takenAt))}-${n}`;
  const html = path.join(dir, `${base}.html`);
  fs.writeFileSync(html, renderReport(snap, prev, diff));
  log("Zapisuję PDF…");
  const pdf = await htmlToPdf(html);
  return {
    username: u, takenAt: snap.takenAt, counts, previous: snap.previous, diff, change: snap.change,
    report: { html: `${u}/${base}.html`, pdf: pdf.pdf ? `${u}/${base}.pdf` : "", pdfError: pdf.error || "", dir },
  };
}

/** Porównanie dwóch dowolnych raportów tego samego konta (starszy → nowszy). */
function compare(nameA, nameB) {
  const fa = reportPath(nameA), fb = reportPath(nameB);
  if (!fa || !fb || !fa.endsWith(".html") || !fb.endsWith(".html")) throw new Error("Nie ma takiego raportu.");
  let a = readSnapshot(fa), b = readSnapshot(fb);
  if (!a || !b) throw new Error("Raport nie zawiera danych do porównania.");
  if (a.username !== b.username) throw new Error("Raporty dotyczą różnych kont.");
  if (a.takenAt > b.takenAt) [a, b] = [b, a];
  return { username: a.username, from: a.takenAt, to: b.takenAt, diff: diffSnapshots(a, b) };
}

module.exports = { check, compare, listReports, watched, reportPath, deleteReport, diffList, diffSnapshots, renderReport, readSnapshot, htmlToPdf, setRunner, REPORTS_DIR };
