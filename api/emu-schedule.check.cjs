const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.OSINT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "osint-sched-"));
process.env.OSINT_ADB = "adb-fake";
process.env.OSINT_EMULATOR = process.platform === "win32" ? "cmd" : "true"; // nic nie uruchamia
const android = require("./android");
const directory = require("./emu-directory");
const schedule = require("./emu-schedule");

test("names on screen are mapped to nicks: full name, first name, alias, ambiguity", () => {
  directory.addPeople({ ola_n: "Ola Nowak", ola_k: "Ola Kowalska", "piotr.z": "Piotr Żółć", bartek_x: "Bartek" }, "test");
  assert.deepEqual(directory.resolve("Ola Nowak"), { username: "ola_n", method: "imię i nazwisko", candidates: [] });
  assert.equal(directory.resolve("piotr zolc").username, "piotr.z"); // bez polskich znaków i wielkości liter
  assert.equal(directory.resolve("Piotr").username, "piotr.z"); // samo imię, jednoznaczne
  const amb = directory.resolve("Ola");
  assert.equal(amb.username, null);
  assert.deepEqual(amb.candidates.sort(), ["ola_k", "ola_n"]);
  directory.setAlias("Ola", "ola_k");
  assert.equal(directory.resolve("ola").username, "ola_k");
  assert.equal(directory.resolve("bartek_x").method, "nick");
  assert.equal(directory.resolve("Nieznany Ktoś").method, "nie znaleziono");
  assert.equal(directory.resolve("someone.else").method, "wygląda jak nick");
  assert.throws(() => directory.setAlias("X", "zły nick!"));
});

const node = (attrs) => `<node ${Object.entries({ text: "", "content-desc": "", "resource-id": "", bounds: "[0,0][10,10]", ...attrs }).map(([k, v]) => `${k}="${v}"`).join(" ")} />`;
const screen = (owner, caption, social) => `<?xml version='1.0'?><hierarchy>` +
  node({ "resource-id": "com.instagram.android:id/clips_viewer" }) + (social ? node({ text: social }) : "") +
  node({ text: owner, "resource-id": "com.instagram.android:id/clips_author_username" }) + node({ text: caption, "resource-id": "com.instagram.android:id/clips_caption" }) + `</hierarchy>`;

function fakeDevice({ bootAfterLaunch }) {
  const st = { online: !bootAfterLaunch, idx: 0, killed: false, listCalls: 0 };
  const screens = [screen("autor1", "Rolka pierwsza opis", "Ola Nowak polubiła"), screen("autor2", "Rolka druga opis", "")];
  android.setRunner(async (file, args) => {
    if (file !== "adb-fake") return "";
    if (args[0] === "devices") { st.listCalls++; if (bootAfterLaunch && st.listCalls > 1) st.online = true; return `List of devices attached\n${st.online ? "emulator-5554 device model:Pixel_7\n" : ""}`; }
    const a = args.slice(2);
    if (a[0] === "shell" && a[1] === "getprop") return "1\n";
    if (a[0] === "shell" && a[1] === "wm") return "Physical size: 1080x2340";
    if (a.includes("dump")) return screens[Math.min(st.idx, screens.length - 1)];
    if (a[0] === "shell" && a[2] === "swipe") { st.idx++; return ""; }
    if (a[0] === "emu" && a[1] === "kill") { st.killed = true; return ""; }
    if (a[0] === "exec-out") return Buffer.from("png");
    return "";
  });
  return st;
}

test("scheduled run: scans, resolves names, records like-time window, respects daily limit", async () => {
  android.clearItems();
  fakeDevice({ bootAfterLaunch: false });
  schedule.configure({ enabled: "0", max: "10", minWait: "2", maxWait: "3", openTab: "0", copyLinks: "0", dailyMaxReels: "100", fromHour: "0", toHour: "24" });
  const e = await schedule.runOnce("test");
  assert.equal(e.error, "");
  assert.equal(e.device, "emulator-5554");
  assert.equal(e.scanned, 2);
  const it = android.getItems()[0];
  assert.equal(it.actor, "Ola Nowak");
  assert.equal(it.username, "ola_n");
  assert.equal(it.likedAfter, null); // pierwszy przegląd: brak dolnej granicy

  // Drugi przegląd: ta sama rolka → licznik zobaczeń, nowe wpisy dostają likedAfter = koniec poprzedniego.
  fakeDevice({ bootAfterLaunch: false });
  const e2 = await schedule.runOnce("test");
  assert.equal(e2.error, "");
  assert.equal(android.getItems()[0].sightings, 2);
  assert.equal(schedule.status().todayScanned, 4);
  assert.equal(schedule.status().history.length, 2);

  schedule.configure({ dailyMaxReels: "4" });
  const e3 = await schedule.runOnce("test");
  assert.match(e3.stopReason, /dzienny limit/);
});

test("scheduled run launches the AVD when no device is online and closes it afterwards", { timeout: 60000 }, async () => {
  const st = fakeDevice({ bootAfterLaunch: true });
  schedule.configure({ avd: "Pixel_7", closeAfter: "1", serial: "", dailyMaxReels: "1000" });
  const t0 = Date.now();
  const e = await schedule.runOnce("test");
  assert.equal(e.error, "");
  assert.equal(e.launchedEmulator, true);
  assert.equal(st.killed, true);
  assert.ok(Date.now() - t0 >= 15000); // pauza na start usług po boot
});

test("time window handles overnight ranges", () => {
  const at = (h) => new Date(2026, 0, 1, h, 30);
  assert.equal(schedule.inWindow({ fromHour: 8, toHour: 23 }, at(7)), false);
  assert.equal(schedule.inWindow({ fromHour: 8, toHour: 23 }, at(12)), true);
  assert.equal(schedule.inWindow({ fromHour: 22, toHour: 6 }, at(2)), true);
  assert.equal(schedule.inWindow({ fromHour: 22, toHour: 6 }, at(12)), false);
  assert.equal(schedule.inWindow({ fromHour: 0, toHour: 24 }, at(3)), true);
});
