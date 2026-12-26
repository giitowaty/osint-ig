"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

let DatabaseSync;
try { ({ DatabaseSync } = require("node:sqlite")); } catch { /* Node 20: brak wbudowanego SQLite */ }

/** Odczyt w osobnym procesie, żeby HOME wskazywał na katalog testowy. */
function read(home, env = {}) {
  const code = `console.log(JSON.stringify(require(${JSON.stringify(path.join(__dirname, "firefox-cookies.js"))}).readInstagramSessions()))`;
  return JSON.parse(execFileSync(process.execPath, ["-e", code], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: "", ...env }, stdio: ["ignore", "pipe", "ignore"],
  }).toString());
}

function profile(root) {
  const dir = path.join(root, "abc.default-esr");
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "cookies.sqlite"));
  db.exec("CREATE TABLE moz_cookies(name, value, host, lastAccessed INTEGER)");
  const add = db.prepare("INSERT INTO moz_cookies VALUES (?, ?, ?, 1766700000000000)");
  add.run("sessionid", "42%3Atest", ".instagram.com");
  add.run("ds_user_id", "42", ".instagram.com");
  add.run("inne", "x", ".instagram.com");
  add.run("sessionid", "obce", ".example.com");
  db.close();
}

test("Firefox session is found in the classic and the XDG profile folder", { skip: !DatabaseSync || process.platform !== "linux" }, (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osint-ff-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cases = [
    ["classic", [".mozilla", "firefox"], () => ({})],
    ["xdg", [".config", "mozilla", "firefox"], () => ({})],
    ["custom", ["konf", "mozilla", "firefox"], (home) => ({ XDG_CONFIG_HOME: path.join(home, "konf") })],
  ];
  for (const [name, rel, env] of cases) {
    const home = path.join(tmp, name);
    profile(path.join(home, ...rel));
    const r = read(home, env(home));
    assert.equal(r.ok, true, name);
    assert.equal(r.candidates[0].cookie, "sessionid=42%3Atest; ds_user_id=42", name);
  }
  assert.equal(read(path.join(tmp, "pusty")).ok, false);
});
