"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ApiError } = require("./errors");
const { Trace } = require("./trace");
const { browserName, installedBrowsers } = require("./browsers");
const { loginWithWindow } = require("./login-window");

const browsers = installedBrowsers();
const skip = browsers.length ? false : "brak Chrome/Edge na tym komputerze";
// Zwykły Chromium na Ubuntu (CI) nie rusza bez --no-sandbox. Tutaj otwiera tylko lokalną stronę.
const args = ["--headless=new", ...(process.platform === "linux" ? ["--no-sandbox"] : [])];
const go = (to, ms = 200) => `<script>setTimeout(() => { location = ${JSON.stringify(to)} }, ${ms})</script>`;
const loggedIn = (location) => [302, "", { location, "set-cookie": [
  "sessionid=42%3Atajne%3A7; HttpOnly; Path=/; Max-Age=31536000", "ds_user_id=42; Path=/", "csrftoken=abc; Path=/", "inne=x; Path=/"] }];
/** Atrapa strony logowania Instagrama. Po drodze obca domena (localhost) też ustawia sessionid. */
const PAGES = {
  "/accounts/login/": [200, "<script>setTimeout(() => { location = `http://localhost:${location.port}/obca` }, 200)</script>"],
  "/obca": [200, "<script>setTimeout(() => { location = `http://127.0.0.1:${location.port}/zalogowano` }, 600)</script>", { "set-cookie": "sessionid=99%3Aobce; Path=/" }],
  "/zalogowano": loggedIn("/"),
  "/": [200, "feed"],
  "/czekaj": [200, "formularz"],
  "/zamknij": [200, "<script>setTimeout(() => window.close(), 300)</script>"],
  "/podejrzane": [200, go("/zalogowano-z-potwierdzeniem")],
  "/zalogowano-z-potwierdzeniem": loggedIn("/challenge/"),
  "/challenge/": [200, go("/", 1500)],
  // Konto do potwierdzenia, ale strona z potwierdzeniem pokazuje się dopiero z głównej.
  "/podejrzane-cicho": [200, go("/zalogowano-cicho")],
  "/zalogowano-cicho": loggedIn("/czekaj"),
  "/dom": [302, "", { location: "/challenge/" }],
};

let base;
const visits = [];
const site = http.createServer((req, res) => {
  visits.push(req.url);
  const [status, body, headers = {}] = PAGES[req.url] || [404, ""];
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  res.end(body);
});
before(() => new Promise((resolve) => site.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${site.address().port}`; resolve(); })));
after(() => site.close());

const whoami = async (_trace, session) => ({ username: "konto_testowe", userId: session.userId });
const login = (page, opts = {}, trace = new Trace("test")) => loginWithWindow(trace, {
  url: base + page, home: `${base}/`, domain: "127.0.0.1", args, browsers, pollMs: 100, settleMs: 200, whoami, ...opts,
});
const profiles = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(`osint-ig-okno-${process.pid}-`));

for (const file of browsers) {
  test(`${browserName(file)}: logging in hands over only whitelisted Instagram cookies and leaves nothing behind`, async () => {
    const trace = new Trace("test");
    const r = await login("/accounts/login/", { browsers: [file] }, trace);
    assert.deepEqual(r.names.sort(), ["csrftoken", "ds_user_id", "sessionid"]);
    assert.match(r.cookie, /sessionid=42%3Atajne%3A7/);
    assert.doesNotMatch(r.cookie, /inne|obce/);
    assert.equal(r.userId, "42");
    assert.equal(r.who.username, "konto_testowe");
    assert.equal(r.error, null);
    assert.ok(r.expires > Date.now() + 300 * 86400e3);
    assert.doesNotMatch(JSON.stringify(trace.events), /tajne/);
    assert.deepEqual(profiles(), []);
  });
}

test("closing the window, running out of time and cancelling end the login and clean up", { skip }, async () => {
  await assert.rejects(login("/zamknij"), { code: "LOGIN_CLOSED" });
  await assert.rejects(login("/czekaj", { timeoutMs: 300 }), { code: "LOGIN_TIMEOUT" });
  const trace = new Trace("test");
  setTimeout(() => { trace.cancelled = true; }, 300);
  await assert.rejects(login("/czekaj", {}, trace), { code: "LOGIN_CLOSED" });
  assert.deepEqual(profiles(), []);
});

test("only one login window at a time", { skip }, async () => {
  const first = login("/czekaj", { timeoutMs: 300 });
  await assert.rejects(login("/czekaj"), { code: "LOGIN_BUSY" });
  await assert.rejects(first, { code: "LOGIN_TIMEOUT" });
});

test("when Instagram wants the account confirmed, the window waits and the account is checked again", { skip }, async () => {
  for (const [page, home] of [["/podejrzane", "/"], ["/podejrzane-cicho", "/dom"]]) {
    let calls = 0;
    const from = visits.length;
    // Instagram uznaje konto dopiero, gdy użytkownik przejdzie przez /challenge/ na stronę główną.
    const strict = async (trace, session) => {
      calls++;
      if (!visits.slice(from).includes("/")) throw new ApiError("IG_CHECKPOINT");
      return whoami(trace, session);
    };
    const r = await login(page, { whoami: strict, home: base + home });
    assert.equal(calls, 2, page);
    assert.equal(r.who.username, "konto_testowe");
  }
});

test("an unconfirmed or unchecked account is still handed over, with the reason", { skip }, async () => {
  const trace = new Trace("test");
  const checkpoint = async () => { setTimeout(() => { trace.cancelled = true; }, 200); throw new ApiError("IG_CHECKPOINT"); };
  const unconfirmed = await login("/podejrzane", { whoami: checkpoint }, trace);
  assert.equal(unconfirmed.who, null);
  assert.equal(unconfirmed.error.code, "IG_CHECKPOINT");
  assert.match(unconfirmed.cookie, /sessionid=/);
  const limited = await login("/accounts/login/", { whoami: async () => { throw new ApiError("IG_RATE_LIMITED"); } });
  assert.equal(limited.error.code, "IG_RATE_LIMITED");
});

test("a profile written to by a dying browser is removed too", { skip: process.platform === "win32" && "skrypt powłoki" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "osint-ig-atrapa-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, "chrome");
  // Kończy się od razu, ale proces potomny zdąży jeszcze odtworzyć katalog profilu.
  fs.writeFileSync(file, '#!/bin/sh\np="${1#--user-data-dir=}"\n(sleep 0.05; mkdir -p "$p/Default") >/dev/null 2>&1 3>&- 4>&- &\nexit 1\n', { mode: 0o755 });
  await assert.rejects(login("/czekaj", { browsers: [file] }), { code: "LOGIN_WINDOW_FAILED" });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(profiles(), []);
});

test("a browser that does not start is skipped; without any browser there is a clear error", async () => {
  // node nie zna flag przeglądarki i od razu kończy działanie.
  await assert.rejects(login("/czekaj", { browsers: [process.execPath] }), (e) => e.code === "LOGIN_WINDOW_FAILED" && /node/i.test(e.detail));
  await assert.rejects(login("/czekaj", { browsers: ["/nie/ma/chrome"] }), { code: "LOGIN_WINDOW_FAILED" });
  await assert.rejects(login("/czekaj", { browsers: [] }), { code: "LOGIN_NO_BROWSER" });
  assert.deepEqual(profiles(), []);
  if (browsers.length) assert.equal((await login("/accounts/login/", { browsers: [process.execPath, ...browsers] })).userId, "42");
});
