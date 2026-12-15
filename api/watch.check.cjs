const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.OSINT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "osint-watch-"));
process.env.OSINT_BROWSER = "fake-chrome";
const watch = require("./watch");

// „Przeglądarka”: zapisuje PDF tam, gdzie każe --print-to-pdf.
const runs = [];
watch.setRunner(async (file, args) => {
  runs.push([file, ...args]);
  if (file !== "fake-chrome") throw Object.assign(new Error("x"), { code: "ENOENT" });
  const out = args.find((a) => a.startsWith("--print-to-pdf=")).slice(15);
  fs.writeFileSync(out, "%PDF-1.4");
  return "";
});

const fake = (followers, following, extra = {}) => ({
  fetchUser: async () => ({ id: "1", edge_followed_by: { count: followers.length + (extra.hidden || 0) }, edge_follow: { count: following.length } }),
  fetchList: async (type, limit) => {
    const users = type === "followers" ? followers : following;
    return { users: users.slice(0, limit), truncated: users.length > limit, fullNames: { ola_n: "Ola Nowak", hacker: "</script><img src=x onerror=alert(1)>" }, stopReason: "" };
  },
});

test("first check saves a baseline report (HTML + PDF), second shows who was added and removed", async () => {
  const a = await watch.check({ username: "@Marka.PL", ...fake(["a1", "a2", "a3"], ["x1", "x2"]) });
  assert.equal(a.previous, null);
  assert.equal(a.diff.followers, null);
  assert.match(a.report.html, /^marka\.pl\/obserwujacy-marka\.pl-\d{4}-\d\d-\d\d-\d\d-\d\d\.html$/);
  assert.match(a.report.pdf, /\.pdf$/);
  assert.ok(runs.some((r) => r.includes("--headless=new") && r.some((x) => x.startsWith("file://"))));

  const b = await watch.check({ username: "marka.pl", ...fake(["ola_n", "hacker", "a1", "a3"], ["x1", "x3"]) });
  assert.equal(b.previous.takenAt, a.takenAt);
  assert.deepEqual(b.diff.followers.added.map((p) => p.username), ["ola_n", "hacker"]);
  assert.equal(b.diff.followers.added[0].fullName, "Ola Nowak");
  assert.deepEqual(b.diff.followers.removed.map((p) => p.username), ["a2"]);
  assert.deepEqual(b.diff.following.added.map((p) => p.username), ["x3"]);
  assert.deepEqual(b.diff.following.removed.map((p) => p.username), ["x2"]);
  assert.deepEqual(b.change.followers, { added: 2, removed: 1 });

  // Raport: dane z IG są escapowane, a zaszyty JSON nie da się „zamknąć” nazwą konta.
  const html = fs.readFileSync(watch.reportPath(b.report.html), "utf8");
  assert.ok(!html.includes("<img src=x"));
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.equal(watch.readSnapshot(watch.reportPath(b.report.html)).followers.fullNames.hacker, "</script><img src=x onerror=alert(1)>");
  assert.match(html, /\+2/);

  // Lista raportów i porównanie dowolnych dwóch.
  const list = watch.listReports("marka.pl");
  assert.equal(list.length, 2);
  assert.equal(list[0].takenAt, b.takenAt);
  assert.deepEqual(list[0].change.followers, { added: 2, removed: 1 });
  assert.equal(watch.watched()[0].reports, 2);
  const c = watch.compare(list[0].name, list[1].name);
  assert.deepEqual(c.diff.followers.removed.map((p) => p.username), ["a2"]);
  assert.equal(c.from, a.takenAt);

  // Ścieżki spoza folderu raportów są odrzucane; usunięcie kasuje HTML i PDF.
  assert.equal(watch.reportPath("../osint.db"), null);
  assert.equal(watch.reportPath("marka.pl/../../x.html"), null);
  watch.deleteReport(list[1].name);
  assert.equal(watch.listReports("marka.pl").length, 1);
  assert.ok(!fs.existsSync(path.join(watch.REPORTS_DIR, list[1].name.replace(/html$/, "pdf"))));
});

test("truncated lists: compare only the range both lists covered", () => {
  // Poprzednio limit 5: a..e; teraz przybyły n1, n2 na górze, „b” naprawdę odeszło, a „f” to starsza
  // osoba spoza poprzedniego limitu, która wskoczyła na koniec listy — nie jest nowa.
  const prev = { users: ["a", "b", "c", "d", "e"], truncated: true };
  const cur = { users: ["n1", "n2", "a", "c", "f"], truncated: true };
  const d = watch.diffList(prev, cur);
  assert.deepEqual(d.added.map((p) => p.username), ["n1", "n2"]);
  assert.deepEqual(d.removed.map((p) => p.username), ["b"]);
  assert.equal(d.truncated, true);
});

test("limit raised between checks: older followers are not reported as new", () => {
  // Poprzednio limit 3 z 8 obserwujących, teraz limit 6: „x” jest nowy, „d”, „e” były już wcześniej.
  const prev = { users: ["a", "b", "c"], truncated: true };
  const cur = { users: ["x", "a", "b", "c", "d", "e"], truncated: true };
  const d = watch.diffList(prev, cur);
  assert.deepEqual(d.added.map((p) => p.username), ["x"]);
  assert.deepEqual(d.removed, []);
});

test("full current list settles removals even after a truncated one", () => {
  // Poprzednio lista ucięta (a..d), teraz pełna: każdy, kogo brak, naprawdę odszedł.
  const prev = { users: ["a", "b", "c", "d"], truncated: true };
  const cur = { users: ["b", "z"], truncated: false };
  const d = watch.diffList(prev, cur);
  assert.deepEqual(d.removed.map((p) => p.username), ["a", "c", "d"]);
  assert.deepEqual(d.added, []);
  // Ucięta obecna lista bez części wspólnej jest w całości nowsza od poprzedniej.
  const fresh = watch.diffList(prev, { users: ["n1", "n2"], truncated: true });
  assert.deepEqual(fresh.added.map((p) => p.username), ["n1", "n2"]);
  assert.deepEqual(fresh.removed, []);
});

test("no browser: HTML report still saved, PDF error explained", async () => {
  process.env.OSINT_BROWSER = "/nie/ma/chrome";
  watch.setRunner(async () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); });
  const r = await watch.check({ username: "inne", lists: ["followers"], ...fake(["a"], []) });
  assert.equal(r.report.pdf, "");
  assert.match(r.report.pdfError, /PDF/);
  assert.ok(watch.reportPath(r.report.html));
  assert.equal(r.diff.following, null);
});
