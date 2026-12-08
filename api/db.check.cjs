const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "osint-db-"));
process.env.OSINT_DATA_DIR = dir;
// Stary format: pliki JSON — mają się zaimportować do SQLite przy pierwszym odczycie.
fs.mkdirSync(path.join(dir, "emulator"), { recursive: true });
fs.writeFileSync(path.join(dir, "emulator", "results.json"), JSON.stringify([{ id: "a", n: 1 }, { id: "a", n: 2 }, { id: "b", n: 3 }]));
fs.writeFileSync(path.join(dir, "emulator", "comments.json"), JSON.stringify({ r1: [{ username: "ola", text: "hej" }] }));

const db = require("./db");

test("SQLite: JSON import, incremental writes, order, replace, backup and export", { skip: db.MODE !== "sqlite" && "Node bez node:sqlite" }, () => {
  let items = [];
  const itemsDb = db.collection("emu_items", { file: path.join(dir, "emulator", "results.json"), shape: "array", keyOf: (i) => i.id, setKey: (i, k) => { i.id = k; }, snapshot: () => items });
  items = itemsDb.load();
  // Powtórzony klucz nie gubi wpisu — dostaje przyrostek.
  assert.deepEqual(items.map((i) => [i.id, i.n]), [["a", 1], ["a~2", 2], ["b", 3]]);
  assert.ok(fs.existsSync(path.join(dir, "emulator", "results.json.zaimportowano")));
  assert.ok(!fs.existsSync(path.join(dir, "emulator", "results.json")));

  const comments = db.collection("emu_comments", { file: path.join(dir, "emulator", "comments.json"), shape: "map" });
  assert.equal(comments.load().r1[0].text, "hej");

  // Zmiana jednego wpisu zachowuje kolejność, nowy trafia na koniec.
  items[0].n = 10;
  items.push({ id: "c", n: 4 });
  itemsDb.put([[items[0].id, items[0]], ["c", items[3]]]);
  assert.deepEqual(itemsDb.load().map((i) => [i.id, i.n]), [["a", 10], ["a~2", 2], ["b", 3], ["c", 4]]);
  itemsDb.del("a~2");
  assert.equal(itemsDb.count(), 3);
  // Import jest jednorazowy — ponowny odczyt nie dubluje.
  assert.equal(itemsDb.load().length, 3);

  itemsDb.replace([{ id: "z", n: 9 }]);
  assert.deepEqual(itemsDb.load(), [{ id: "z", n: 9 }]);

  const b = db.backup();
  assert.match(b.name, /^osint-.*\.db$/);
  assert.ok(b.size > 0);
  assert.ok(db.backupPath(b.name));
  assert.equal(db.backupPath("../osint.db"), null);
  const info = db.info();
  assert.equal(info.mode, "sqlite");
  assert.ok(info.collections.some((c) => c.name === "emu_items" && c.rows === 1));
  assert.equal(info.backups[0].name, b.name);
  assert.deepEqual(db.exportAll().collections.emu_items, [{ id: "z", n: 9 }]);
  // Automatyczna kopia: najwyżej jedna na dobę.
  assert.ok(db.autoBackup());
  assert.equal(db.autoBackup(), null);
});

test("JSON fallback (OSINT_STORAGE=json): same API, plain files", () => {
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), "osint-dbj-"));
  const out = execFileSync(process.execPath, ["-e", `
    const db = require(${JSON.stringify(path.join(__dirname, "db.js"))});
    const path = require("node:path");
    let m = { x: 1 };
    const c = db.collection("ai_analyses", { file: path.join(process.env.OSINT_DATA_DIR, "ai", "analyses.json"), shape: "map", snapshot: () => m });
    m = c.load(); m.k = { v: 1 }; c.put("k", m.k);
    console.log(JSON.stringify({ mode: db.MODE, again: c.load(), count: c.count(), backup: db.backup().name }));
  `], { env: { ...process.env, OSINT_DATA_DIR: d2, OSINT_STORAGE: "json" }, encoding: "utf8" });
  const r = JSON.parse(out.trim().split("\n").pop());
  assert.equal(r.mode, "json");
  assert.deepEqual(r.again, { k: { v: 1 } });
  assert.equal(r.count, 1);
  assert.match(r.backup, /\.json$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d2, "ai", "analyses.json"), "utf8")), { k: { v: 1 } });
});
