const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.OSINT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "osint-emu-"));
process.env.OSINT_ADB = "adb-fake";
const android = require("./android");

const node = (attrs) => `<node ${Object.entries({ text: "", "content-desc": "", "resource-id": "", class: "android.view.View", clickable: "false", bounds: "[0,0][10,10]", ...attrs }).map(([k, v]) => `${k}="${v}"`).join(" ")} />`;
const screen = (owner, caption, social, extra = "") => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">` +
  node({ "resource-id": "com.instagram.android:id/clips_viewer_container" }) +
  (social ? node({ text: social }) : "") +
  node({ text: owner, "resource-id": "com.instagram.android:id/clips_author_username" }) +
  node({ text: "Obserwuj" }) +
  node({ text: caption, "resource-id": "com.instagram.android:id/clips_caption_component" }) +
  node({ "content-desc": "Udostępnij", clickable: "true", bounds: "[900,1500][1000,1600]" }) + extra + `</hierarchy>`;

test("social-context lines are parsed in Polish and English", () => {
  const r = android.parseSocial([
    "ala_k polubiła",
    "Ola Nowak i 2 inne osoby polubili tę rolkę",
    "Liked by tom.x and 5 others",
    "piotr_1 udostępnił",
    "bartek, kasia_m skomentowali",
    "Ty polubiłeś",
  ]);
  const f = (a) => r.find((x) => x.actor === a);
  assert.equal(f("ala_k").action, "polubił");
  assert.equal(f("Ola Nowak").isUsername, false);
  assert.equal(f("Ola Nowak").others, 2);
  assert.equal(f("tom.x").others, 5);
  assert.equal(f("piotr_1").action, "udostępnił");
  assert.equal(f("kasia_m").action, "skomentował");
  assert.equal(f("bartek").action, "skomentował");
  assert.ok(!r.some((x) => /^ty$/i.test(x.actor)));
});

test("screen parser finds owner, caption and friends, and ignores the owner as actor", () => {
  const s = android.parseScreen(screen("autor.reels", "Wakacje nad morzem #lato", "ala_k polubiła"));
  assert.equal(s.owner, "autor.reels");
  assert.equal(s.caption, "Wakacje nad morzem #lato");
  assert.deepEqual(s.social.map((x) => [x.actor, x.action]), [["ala_k", "polubił"]]);
  assert.equal(s.igForeground, true);
  assert.equal(android.parseScreen(screen("x", "y", "", node({ text: "To już wszystko" }))).end, true);
});

test("run: scrolls the friends tab, copies links, saves results and stops on repeated screen", async () => {
  const screens = [
    screen("autor1", "Pierwsza rolka opisu tekst", "ala_k polubiła"),
    screen("autor2", "Druga rolka bez znajomych info", ""),
    screen("autor3", "Trzecia rolka opis dłuższy", "Liked by tom.x and 3 others"),
  ];
  let idx = 0;
  let sheetOpen = false;
  let clipboard = "";
  const calls = [];
  android.setRunner(async (file, args, opts = {}) => {
    calls.push(args.join(" "));
    if (file === "adb-fake") {
      const a = args.slice(2); // bez "-s serial"
      if (a[0] === "shell" && a[1] === "wm") return "Physical size: 1080x2340";
      if (a.includes("dump") && a.includes("/dev/tty")) {
        if (sheetOpen) return `<?xml version='1.0'?><hierarchy>${node({ text: "Kopiuj link", clickable: "true", bounds: "[100,2000][300,2100]", "resource-id": "com.instagram.android:id/x" })}</hierarchy>`;
        return screens[Math.min(idx, screens.length - 1)] + "UI hierchary dumped to: /dev/tty";
      }
      if (a[0] === "shell" && a[1] === "input" && a[2] === "tap") {
        if (a[3] === "950") sheetOpen = true;
        else if (a[3] === "200" && sheetOpen) { sheetOpen = false; clipboard = `https://www.instagram.com/reel/CODE${idx}/?igsh=abc`; }
        return "";
      }
      if (a[0] === "shell" && a[1] === "input" && a[2] === "swipe") { idx++; return ""; }
      if (a[0] === "exec-out" && a[1] === "screencap") return Buffer.from("png");
      return "";
    }
    // schowek komputera
    return clipboard;
  });
  android.clearItems();
  android.start({ serial: "emulator-5554", max: 10, openTab: false, copyLinks: true, minWait: 1500, maxWait: 2000 });
  for (let i = 0; i < 200 && android.status().running; i++) await new Promise((r) => setTimeout(r, 200));
  const st = android.status();
  assert.equal(st.running, false);
  assert.equal(st.error, "");
  assert.equal(st.scanned, 3);
  assert.equal(st.withFriends, 2);
  const items = android.getItems();
  assert.deepEqual(items.map((x) => [x.actor, x.owner, x.link]), [
    ["ala_k", "autor1", "https://www.instagram.com/reel/CODE0/"],
    ["tom.x", "autor3", "https://www.instagram.com/reel/CODE2/"],
  ]);
  assert.equal(items[1].others, 3);
  assert.ok(fs.existsSync(android.shotPath(items[0].shot)));
  assert.match(st.stopReason, /ta sama rolka/);
  assert.ok(calls.some((c) => c.includes("swipe")));
  assert.ok(!calls.some((c) => /keyevent 85|double/.test(c)));
});

test("comments sheet: both IG layouts, relative times, UI labels ignored", () => {
  const now = Date.parse("2026-12-04T20:00:00Z");
  const xml = `<?xml version='1.0'?><hierarchy>` +
    node({ text: "ola_n Super, gdzie to jest?", "resource-id": "com.instagram.android:id/row_comment_textview_comment" }) +
    node({ text: "2 godz." }) + node({ text: "Odpowiedz" }) +
    node({ text: "tom.x", "resource-id": "com.instagram.android:id/row_comment_textview_comment_username" }) +
    node({ text: "haha 😂" }) + node({ text: "15 min" }) +
    node({ text: "Komentarze" }) + `</hierarchy>`;
  const c = android.parseComments(xml, now);
  assert.deepEqual(c.map((x) => [x.username, x.text, x.at]), [
    ["ola_n", "Super, gdzie to jest?", "2026-12-04T18:00:00.000Z"],
    ["tom.x", "haha 😂", "2026-12-04T19:45:00.000Z"],
  ]);
  assert.equal(android.relativeToIso("3 d", now), "2026-12-01T20:00:00.000Z");
  assert.equal(android.relativeToIso("1w", now), "2026-11-27T20:00:00.000Z");
  assert.equal(android.relativeToIso("Odpowiedz", now), null);
});

test("run with comments: opens the sheet, keeps only friends' comments, returns to the reel", async () => {
  const reel = screen("autor9", "Rolka z komentarzami opis", "ala_k polubiła").replace("</hierarchy>",
    node({ "content-desc": "Komentarz", clickable: "true", bounds: "[900,1300][1000,1400]" }) + "</hierarchy>");
  const sheet = `<?xml version='1.0'?><hierarchy>` +
    node({ text: "ala_k piękne miejsce!", "resource-id": "com.instagram.android:id/row_comment_textview_comment" }) + node({ text: "5 min" }) +
    node({ text: "obcy_ktos spam spam", "resource-id": "com.instagram.android:id/row_comment_textview_comment" }) + node({ text: "1 godz." }) +
    `</hierarchy>`;
  let inSheet = false;
  let swipes = 0;
  android.setRunner(async (file, args) => {
    if (file !== "adb-fake") return "";
    const a = args.slice(2);
    if (a[1] === "wm") return "Physical size: 1080x2340";
    if (a.includes("dump")) return swipes > 0 ? reel.replace("autor9", "autor10").replace("ala_k polubiła", "") : inSheet ? sheet : reel;
    if (a[1] === "input" && a[2] === "tap" && a[3] === "950") { inSheet = true; return ""; }
    if (a[1] === "input" && a[2] === "keyevent" && a[3] === "4") { inSheet = false; return ""; }
    if (a[1] === "input" && a[2] === "swipe") { if (!inSheet) swipes++; return ""; }
    if (a[0] === "exec-out") return Buffer.from("png");
    return "";
  });
  android.clearItems();
  android.start({ serial: "emulator-5554", max: 2, openTab: false, copyLinks: false, readComments: true, commentPages: 1, minWait: 1500, maxWait: 2000 });
  await android.waitIdle();
  const st = android.status();
  assert.equal(st.error, "");
  assert.equal(st.comments, 1);
  const all = Object.values(android.getComments()).flat();
  assert.deepEqual(all.map((c) => [c.username, c.text, c.source, c.approx]), [["ala_k", "piękne miejsce!", "ekran", true]]);
});
