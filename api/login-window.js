"use strict";

/* ----------------------------------------------------------------------------
 * Okno logowania: otwiera Chrome albo Edge na stronie logowania Instagrama,
 * czeka, aż użytkownik się zaloguje, i odbiera sesję. Nie trzeba niczego
 * kopiować ani instalować.
 *
 *  • Hasło wpisuje się na instagram.com i program go nie widzi: czyta tylko
 *    ciasteczka z białej listy i adresy stron otwartych w tym oknie.
 *  • Okno jest prywatne i ma jednorazowy profil. Ciasteczka są tylko w jego
 *    pamięci, a zwykła przeglądarka użytkownika zostaje nietknięta.
 *  • Sterowanie idzie rurą (--remote-debugging-pipe), nie portem, więc inny
 *    program nie podłączy się do okna. Gdy serwer padnie, rura się zrywa
 *    i przeglądarka sama się zamyka.
 *  • Gdy Instagram każe potwierdzić konto, okno czeka, aż to się uda.
 * -------------------------------------------------------------------------- */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ApiError, toApiError } = require("./errors");
const { VALUE_RE, sessionFromHeaders } = require("./cookies");
const { browserName, installedBrowsers } = require("./browsers");

const PROFILE_PREFIX = "osint-ig-okno-";
// Strony, na których Instagram każe coś potwierdzić, zanim wpuści na konto.
const CONFIRM_PAGE = /^\/(challenge|checkpoint|auth_platform|consent|accounts\/(suspended|disabled))\b/;

const DEFAULTS = {
  url: "https://www.instagram.com/accounts/login/",
  home: "https://www.instagram.com/",
  domain: "instagram.com",
  args: [], // dodatkowe flagi przeglądarki (testy)
  timeoutMs: 10 * 60_000, // na zalogowanie
  startMs: 30_000, // na uruchomienie przeglądarki
  pollMs: 700,
  settleMs: 1500, // po zalogowaniu: chwila na resztę ciasteczek
  confirmMs: 20_000, // co ile pytać o konto, gdy nie widać strony z potwierdzeniem
  confirmTries: 10,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** true, gdy obietnica spełni się w czasie `ms`; false, gdy nie zdąży. */
function doneWithin(promise, ms) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, false); });
  return Promise.race([promise.then(() => true), late]).finally(() => clearTimeout(timer));
}

/* ------------------------------ Przeglądarka ------------------------------ */

/** Rozmowa z przeglądarką: komunikaty JSON rozdzielone bajtem 0 (deskryptor 3 to zapis, 4 odczyt). */
function connect(child) {
  const [, , , input, output] = child.stdio;
  const waiting = new Map();
  let seq = 0;
  let rest = Buffer.alloc(0);
  let gone = false;
  const end = () => {
    gone = true;
    for (const w of waiting.values()) w.reject(new Error("przeglądarka się zamknęła"));
    waiting.clear();
  };
  output.on("data", (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    for (let i = rest.indexOf(0); i >= 0; i = rest.indexOf(0)) {
      let msg;
      try { msg = JSON.parse(rest.subarray(0, i).toString("utf8")); } catch { return end(); }
      rest = rest.subarray(i + 1);
      const w = waiting.get(msg.id);
      if (!w) continue; // zdarzenie, nie odpowiedź
      waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message));
      else w.resolve(msg.result);
    }
  });
  for (const stream of [input, output]) { stream.on("error", end); stream.on("close", end); }
  child.on("error", end);
  return (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    if (gone) return reject(new Error("przeglądarka się zamknęła"));
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });
}

function browserArgs(profile, extra) {
  const root = process.platform === "linux" && process.getuid() === 0;
  return [
    `--user-data-dir=${profile}`, "--remote-debugging-pipe", "--no-startup-window", "--window-size=900,760",
    "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-extensions", "--disable-background-mode",
    "--disable-features=msForceBrowserSignIn", // Edge: bez logowania do konta Microsoft
    "--password-store=basic", "--use-mock-keychain", // bez pytania o systemowy pęk kluczy
    // Windows: Edge i Chrome z konsoli administratora potrafią uruchomić się ponownie i zgubić rurę.
    "--edge-skip-compat-layer-relaunch", "--do-not-de-elevate",
    ...(root ? ["--no-sandbox"] : []), // na koncie root przeglądarka inaczej nie ruszy
    ...extra,
  ];
}

/** Kasuje profil. Procesy potomne dogasają chwilę po przeglądarce i potrafią go odtworzyć, stąd pętla. */
async function removeDir(dir) {
  for (let i = 0; i < 5; i++) {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    await sleep(200);
    if (!fs.existsSync(dir)) return;
  }
}

/** Uruchamia przeglądarkę i otwiera w niej prywatne okno ze stroną logowania. */
async function openWindow(file, o) {
  const name = browserName(file);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `${PROFILE_PREFIX}${process.pid}-`));
  let child;
  let send;
  let stderr = "";
  let spawnError = null;
  try {
    child = spawn(file, browserArgs(profile, o.args), { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    child.on("error", (e) => { spawnError = e; });
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-1500); });
    send = connect(child);
  } catch (e) {
    await removeDir(profile);
    throw new Error(`${name}: ${e.message}`);
  }
  const exited = new Promise((resolve) => { child.once("exit", resolve); child.once("error", resolve); });

  let closing = null;
  const close = () => {
    closing ??= (async () => {
      send("Browser.close").catch(() => {});
      if (!(await doneWithin(exited, 4000))) {
        child.kill("SIGKILL");
        await doneWithin(exited, 3000);
      }
      await removeDir(profile);
    })();
    return closing;
  };

  try {
    if (!(await doneWithin(send("Browser.getVersion"), o.startMs))) throw new Error("nie odpowiada");
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url: o.url, browserContextId, newWindow: true });
    return {
      name,
      close,
      /** Adresy stron otwartych w oknie. Pusta lista: użytkownik je zamknął. */
      async pages() {
        const { targetInfos } = await send("Target.getTargets");
        return targetInfos.filter((t) => t.type === "page" && t.browserContextId === browserContextId).map((t) => t.url);
      },
      /** Zalogowana sesja albo null. */
      async session() {
        const { cookies } = await send("Storage.getCookies", { browserContextId });
        const own = cookies.filter((c) => VALUE_RE.test(c.value) && `.${c.domain}`.endsWith(`.${o.domain}`));
        const sid = own.find((c) => c.name === "sessionid");
        if (!sid) return null;
        // Tu też odpadają ciasteczka spoza białej listy.
        const session = sessionFromHeaders({ "x-ig-cookies": own.map((c) => `${c.name}=${c.value}`).join("; ") });
        return { ...session, expires: sid.expires > 0 ? Math.round(sid.expires * 1000) : null };
      },
      async open(url) {
        const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
        await send("Page.navigate", { url }, sessionId);
        await send("Target.detachFromTarget", { sessionId });
      },
    };
  } catch (e) {
    await close();
    const why = (spawnError || e).message;
    const last = stderr.trim().split("\n").pop().slice(0, 160);
    throw new Error(`${name}: ${why}${last ? ` (${last})` : ""}`);
  }
}

/** Otwiera okno w pierwszej przeglądarce, która ruszy. */
async function openAnyWindow(o) {
  // Najpierw wskazana przez użytkownika, potem Chrome: Edge częściej gubi rurę (patrz browserArgs).
  const rank = (file) => (file === process.env.OSINT_BROWSER ? 0 : browserName(file) === "Google Chrome" ? 1 : 2);
  const browsers = o.browsers || installedBrowsers().sort((a, b) => rank(a) - rank(b));
  if (!browsers.length) throw new ApiError("LOGIN_NO_BROWSER");
  const errors = [];
  for (const file of browsers) {
    try { return await openWindow(file, o); } catch (e) { errors.push(e.message); }
  }
  throw new ApiError("LOGIN_WINDOW_FAILED", { detail: errors.join("; ").slice(0, 500) });
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Kasuje profile, które zostały po poprzednich oknach (np. gdy serwer zamknięto w trakcie logowania). */
function removeLeftovers() {
  let names;
  try { names = fs.readdirSync(os.tmpdir()); } catch { return; }
  for (const name of names) {
    const pid = name.startsWith(PROFILE_PREFIX) && parseInt(name.slice(PROFILE_PREFIX.length), 10);
    if (pid && (pid === process.pid || !alive(pid))) fs.rm(path.join(os.tmpdir(), name), { recursive: true, force: true }, () => {});
  }
}

/* -------------------------------- Logowanie ------------------------------- */

/** Czeka na sesję w oknie. Zamknięte okno, przerwanie i koniec czasu to błędy. */
async function waitForLogin(win, trace, deadline, o) {
  for (let empty = 0; ; ) {
    let session;
    try {
      session = await win.session();
      empty = session || (await win.pages()).length ? 0 : empty + 1;
    } catch { empty = 2; }
    if (session) {
      await sleep(o.settleMs);
      return (await win.session().catch(() => null)) || session;
    }
    if (trace.cancelled || empty > 1) throw new ApiError("LOGIN_CLOSED");
    if (Date.now() > deadline) throw new ApiError("LOGIN_TIMEOUT");
    await sleep(o.pollMs);
  }
}

/** Czeka, aż użytkownik potwierdzi konto na stronie Instagrama. null, gdy zrezygnował. */
async function waitForConfirmation(win, trace, deadline, o) {
  const confirming = (urls) => urls.some((u) => { try { return CONFIRM_PAGE.test(new URL(u).pathname); } catch { return false; } });
  try {
    let seen = confirming(await win.pages());
    if (!seen) await win.open(o.home); // strona główna sama przeniesie do potwierdzenia
    for (const until = Date.now() + o.confirmMs; ; ) {
      await sleep(o.pollMs);
      const urls = await win.pages();
      if (!urls.length || trace.cancelled || Date.now() > deadline) return null;
      if (confirming(urls)) seen = true;
      else if (seen || Date.now() > until) break;
    }
    await sleep(o.settleMs);
    return await win.session();
  } catch { return null; }
}

let busy = false;

/**
 * Całe logowanie: okno → sesja → sprawdzenie konta (`whoami` wstrzykuje serwer).
 * Zwraca sesję także wtedy, gdy konta nie udało się sprawdzić: powód jest w `error`.
 */
async function loginWithWindow(trace, { whoami, ...opts }) {
  if (busy) throw new ApiError("LOGIN_BUSY", { stage: "login" });
  busy = true;
  const o = { ...DEFAULTS, ...opts };
  let win = null;
  try {
    removeLeftovers();
    win = await trace.step("login", "Otwieram okno logowania", async (s) => {
      const opened = await openAnyWindow(o);
      s.detail(opened.name);
      return opened;
    });
    const deadline = Date.now() + o.timeoutMs;
    let session = await trace.step("login", "Czekam, aż zalogujesz się w otwartym oknie", () => waitForLogin(win, trace, deadline, o));
    for (let i = 0; ; i++) {
      const found = { ok: true, cookie: session.cookie, names: session.names, userId: session.userId, expires: session.expires };
      try {
        return { ...found, who: await whoami(trace, session), error: null };
      } catch (e) {
        const error = toApiError(e, "session");
        const next = error.code === "IG_CHECKPOINT" && i < o.confirmTries
          ? await trace.step("login", "Instagram prosi o potwierdzenie konta. Zrób to w otwartym oknie", () => waitForConfirmation(win, trace, deadline, o))
          : null;
        if (!next) return { ...found, who: null, error: error.toJSON() };
        session = next;
      }
    }
  } finally {
    if (win) await win.close();
    busy = false;
  }
}

module.exports = { loginWithWindow };
