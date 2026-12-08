const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "osint-ai-"));
process.env.OSINT_DATA_DIR = dir;
process.env.OSINT_AI_PAUSE = "0";
delete process.env.OSINT_FFMPEG;
delete process.env.OSINT_WHISPER;

// Baza emulatora: ala_k polubiła rolkę z linkiem i skomentowała rolkę bez linku.
const R1 = "aaaaaaaaaaaaaaaa";
const R2 = "bbbbbbbbbbbbbbbb";
fs.mkdirSync(path.join(dir, "emulator", "shots"), { recursive: true });
const item = (o) => ({ id: o.reelKey + "-x", shot: o.reelKey, seenAt: "2026-12-04T18:00:00Z", lastSeenAt: "2026-12-04T18:00:00Z", device: "e",
  isUsername: true, others: 0, sourceText: "", ...o });
fs.writeFileSync(path.join(dir, "emulator", "results.json"), JSON.stringify([
  item({ reelKey: R1, actor: "ala_k", username: "ala_k", action: "polubił", owner: "gory.pl", caption: "Weekend w Tatrach #gory", link: "https://www.instagram.com/reel/C9xYz_AbCdE/" }),
  item({ reelKey: R2, actor: "ala_k", username: "ala_k", action: "skomentował", owner: "kuchnia", caption: "Najlepszy przepis na ramen #food", link: "" }),
  item({ reelKey: R2, actor: "tom.x", username: "tom.x", action: "polubił", owner: "kuchnia", caption: "Najlepszy przepis na ramen #food", link: "" }),
]));
fs.writeFileSync(path.join(dir, "emulator", "shots", `${R2}.png`), "png");

const ai = require("./reel-ai");
const topics = require("./reel-topics");
const { resetCooldown } = require("./instagram");
const session = { cookie: "sessionid=synthetic", csrf: "x", userId: "9", names: ["sessionid"] };
const json = (b) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });

test("keyword classifier: Polish stems, hashtags, ad detection", () => {
  const r = topics.classifyKeywords("Najlepszy przepis na ramen 🍜 #food #przepisy — kod rabatowy w bio");
  assert.equal(r.topics[0].id, "jedzenie");
  assert.deepEqual(r.tags, ["food", "przepisy"]);
  assert.equal(r.kind, "reklama");
  assert.equal(topics.classifyKeywords("").topics[0].id, "inne");
  // Lista tematów nie ma kategorii o cechach wrażliwych osób.
  assert.ok(!topics.TOPIC_IDS.some((t) => /relig|zdrow|polit|orient/.test(t)));
});

test("model output is clamped to the topic list and sane types", () => {
  const a = ai.normalizeAnalysis({ topics: ["podroze", "nieistnieje", "natura", "humor", "sport"], tags: ["#Tatry", "Tatry", ""], kind: "xx", confidence: 7 }, "");
  assert.deepEqual(a.topics.map((t) => t.id), ["podroze", "natura", "humor"]);
  assert.deepEqual(a.tags, ["Tatry"]);
  assert.equal(a.kind, "inne");
  assert.equal(a.confidence, 1);
});

test("person trace weights: comment 2, like 1; recommendation by hardware", () => {
  const t = ai.personTrace("ala_k");
  assert.deepEqual(t.map((r) => [r.reelKey, r.weight]).sort(), [[R1, 1], [R2, 2]]);
  assert.equal(ai.recommend({ ramGB: 32, gpu: { accel: true, vramGB: 12 } }).model, "qwen2.5vl:7b");
  assert.equal(ai.recommend({ ramGB: 16, gpu: null }).model, "gemma3:4b");
  assert.equal(ai.recommend({ ramGB: 4, gpu: null }).vision, false);
});

test("full run: IG meta → video → frames + transcript → Ollama; fallback to screenshot; person summary", async () => {
  fs.mkdirSync(path.join(ai.AI_DIR, "models"), { recursive: true });
  fs.writeFileSync(path.join(ai.AI_DIR, "models", "ggml-base.bin"), "model");
  const runs = [];
  ai.setRunner(async (file, args) => {
    runs.push([file, ...args].join(" "));
    if (file === "nvidia-smi" || file === "powershell") { const e = new Error("x"); e.code = "ENOENT"; throw e; }
    if (file === "ffmpeg" && args[0] === "-version") return "ffmpeg version 7.0";
    if (file === "whisper-cli" && args[0] === "--help") return "usage: whisper-cli [options] file0.wav (whisper.cpp)";
    if (file === "ffmpeg") { fs.writeFileSync(args[args.length - 1], "jpg"); return ""; }
    if (file === "whisper-cli") { fs.writeFileSync(args[args.indexOf("-of") + 1] + ".txt", "[00:00] Dziś wchodzimy na Rysy, widok jest niesamowity."); return ""; }
    throw Object.assign(new Error("nie znaleziono"), { code: "ENOENT" });
  });
  const chats = [];
  const original = global.fetch;
  global.fetch = async (url, o = {}) => {
    url = String(url);
    if (url.endsWith("/api/tags")) return json({ models: [{ name: "gemma3:4b", size: 3.3e9, details: { parameter_size: "4.3B" } }] });
    if (url.endsWith("/api/show")) return json({ capabilities: ["completion", "vision"] });
    if (url.endsWith("/api/chat")) {
      const body = JSON.parse(o.body);
      chats.push(body);
      if (body.format.properties.topics) {
        const text = body.messages[1].content;
        return json({ message: { content: JSON.stringify(/Rysy/.test(text)
          ? { topics: ["podroze", "natura"], tags: ["Tatry", "Rysy"], kind: "vlog", summary: "Wejście na Rysy.", lang: "pl", tone: "relaksujący", confidence: 0.9 }
          : { topics: ["jedzenie"], tags: ["ramen"], kind: "poradnik", summary: "Przepis na ramen.", confidence: 0.7 }) } });
      }
      return json({ message: { content: JSON.stringify({ summary: "Lubi góry i gotowanie.", interests: [{ label: "Tatry", evidence: "rolka @gory.pl" }], formats: ["vlog"] }) } });
    }
    if (url.includes("/api/v1/media/")) {
      assert.equal(o.headers.Cookie, session.cookie);
      return json({ items: [{ pk: "1", code: "C9xYz_AbCdE", user: { username: "gory.pl" }, caption: { text: "Weekend w Tatrach #gory pełny opis" },
        video_duration: 20, video_versions: [{ url: "https://cdn.example/v720.mp4", width: 720 }, { url: "https://cdn.example/v480.mp4", width: 480 }],
        clips_metadata: { music_info: { music_asset_info: { title: "Song", display_artist: "Artist" } } }, location: { name: "Tatry" } }] });
    }
    if (url.startsWith("https://cdn.example/")) {
      assert.match(url, /v480/); // najniższa jakość ≥ 360 px
      return new Response(Buffer.from("mp4"));
    }
    throw new Error("unexpected " + url);
  };
  try {
    const est = await ai.estimate("ala_k", { withSession: true });
    assert.equal(est.todo, 2);
    assert.equal(est.counts.video, 1);
    assert.equal(est.counts.transcribe, 1);
    assert.ok(est.seconds > 0);
    assert.match(est.engine, /gemma3:4b \(obraz/);
    assert.ok(est.warnings.some((w) => /bez linku/.test(w)));

    await ai.start({ person: "ala_k", label: "@ala_k", session });
    await ai.waitIdle();
    const st = ai.status();
    assert.equal(st.running, false);
    assert.equal(st.done, 2);
    assert.equal(st.failed, 0);
    assert.equal(st.session, undefined);

    const a1 = ai.getAnalyses()[R1];
    assert.deepEqual(a1.topics.map((t) => t.id), ["podroze", "natura"]);
    assert.equal(a1.sources.frames, 4);
    assert.equal(a1.sources.transcript, true);
    assert.match(a1.transcript, /^Dziś wchodzimy na Rysy/);
    assert.equal(a1.music, "Song — Artist");
    const reelChat = chats.find((c) => /Rysy/.test(c.messages[1].content));
    assert.equal(reelChat.messages[1].images.length, 4);
    assert.match(reelChat.messages[1].content, /Lokalizacja: Tatry/);
    assert.ok(!fs.existsSync(path.join(ai.AI_DIR, "media", R1, "video.mp4")));

    const a2 = ai.getAnalyses()[R2];
    assert.equal(a2.sources.screenshot, true);
    assert.equal(a2.topics[0].id, "jedzenie");

    const p = ai.getProfiles()["ala_k"];
    assert.equal(p.summary, "Lubi góry i gotowanie.");
    // Komentarz waży 2× → jedzenie przed podróżami.
    assert.equal(p.topics[0].id, "jedzenie");
    assert.ok(runs.some((r) => r.startsWith("whisper-cli -m") && r.includes("ggml-base.bin")));

    // Drugi raz: wszystko w pamięci, nic do zrobienia.
    assert.equal((await ai.estimate("ala_k")).todo, 0);
    // Rolka R2 jest już w pamięci także dla tom.x.
    assert.equal((await ai.estimate("tom.x")).cached, 1);
  } finally { global.fetch = original; resetCooldown(); }
});

test("without Ollama and ffmpeg: keyword engine and honest warnings", async () => {
  ai.setRunner(async () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); });
  const original = global.fetch;
  global.fetch = async () => { throw new TypeError("fetch failed"); };
  try {
    ai.configure({ model: "" });
    const d = await ai.detect(true);
    assert.equal(d.ollama.ok, false);
    assert.match(d.ollama.error, /nie działa/);
    const est = await ai.estimate("tom.x", { force: true, withSession: false });
    assert.equal(est.engine, "słowa kluczowe");
    assert.ok(est.warnings.some((w) => /ffmpeg/.test(w)));
    assert.ok(est.warnings.some((w) => /Bez sesji/.test(w)));
  } finally { global.fetch = original; }
});

test("instructions: editable guide, guard always last, custom topics validated, presets save/apply/delete", () => {
  ai.configure({ guide: "Moje zasady: skup się na autach.", examples: "0", customTopics: JSON.stringify([{ label: "Wędkarstwo", kw: "ryby, wędka" }]), disabledTopics: JSON.stringify(["taniec", "inne"]) });
  const pr = ai.prompts();
  assert.match(pr.preview.system, /Moje zasady: skup się na autach\.[\s\S]*Zasady nadrzędne/);
  assert.ok(pr.preview.system.trim().endsWith(pr.fixed.guard));
  assert.match(pr.preview.reel, /u_wedkarstwo=Wędkarstwo/);
  assert.doesNotMatch(pr.preview.reel, /taniec=/);
  assert.doesNotMatch(pr.preview.reel, /Przykłady poprawnych/);
  assert.ok(ai.topicsInfo().some((t) => t.id === "inne" && t.active));
  // Kategorie o cechach wrażliwych osób są odrzucane.
  assert.throws(() => ai.configure({ customTopics: JSON.stringify([{ label: "Poglądy polityczne" }]) }), /wrażliwych/);
  assert.throws(() => ai.configure({ customTopics: JSON.stringify([{ label: "Szuka związku" }]) }), /wrażliwych/);

  // Presety: zapis bieżących jako nowy, nadpisanie, przełączanie, wbudowanych nie da się nadpisać.
  const saved = ai.savePreset({ name: "Auta" });
  assert.equal(saved.active, saved.saved);
  const mine = saved.presets.find((p) => p.id === saved.saved);
  assert.equal(mine.guide, "Moje zasady: skup się na autach.");
  assert.equal(mine.customTopics[0].label, "Wędkarstwo");
  ai.applyPreset("szybki");
  assert.equal(ai.getConfig().examples, false);
  assert.match(ai.prompts().preview.system, /pomijaj #fyp/);
  assert.equal(ai.getConfig().customTopics.length, 0);
  assert.throws(() => ai.savePreset({ id: "szybki" }), /Wbudowanego/);
  ai.applyPreset(saved.saved);
  assert.equal(ai.getConfig().guide, "Moje zasady: skup się na autach.");
  // Import presetu z pliku nie przełącza aktywnego.
  const imp = ai.savePreset({ data: { name: "Z pliku", guide: "Zasady z pliku", examples: true } });
  assert.equal(imp.active, saved.saved);
  assert.ok(imp.presets.some((p) => p.name === "Z pliku" && p.guide === "Zasady z pliku"));
  assert.equal(ai.deletePreset(saved.saved).active, "domyslny");
  ai.applyPreset("domyslny");
  assert.equal(ai.getConfig().guide, "");
});

test("OCR (tesseract), brands/places/objects, content vectors and groups of similar reels", async () => {
  const runs = [];
  ai.setRunner(async (file, args) => {
    runs.push([file, ...args].join(" "));
    if (file === "nvidia-smi" || file === "powershell") throw Object.assign(new Error("x"), { code: "ENOENT" });
    if (file === "ffmpeg" && args[0] === "-version") return "ffmpeg version 7.0";
    if (file === "tesseract" && args[0] === "--version") return "tesseract 5.3.4";
    if (file === "tesseract" && args[0] === "--list-langs") return "List of available languages (3):\neng\nosd\npol\n";
    if (file === "tesseract") return "RYSY 2499 m\n|||\nPolub\n12,5 tys.\nRYSY 2499 m\n";
    if (file === "ffmpeg") { fs.writeFileSync(args[args.length - 1], "jpg"); return ""; }
    throw Object.assign(new Error("nie znaleziono"), { code: "ENOENT" });
  });
  const chats = [];
  const embeds = [];
  const original = global.fetch;
  global.fetch = async (url, o = {}) => {
    url = String(url);
    if (url.endsWith("/api/tags")) return json({ models: [{ name: "gemma3:4b", size: 3.3e9 }, { name: "nomic-embed-text:latest", size: 2.7e8 }] });
    if (url.endsWith("/api/show")) return json({ capabilities: ["completion", "vision"] });
    if (url.endsWith("/api/embed")) {
      const body = JSON.parse(o.body);
      embeds.push(body);
      return json({ embeddings: body.input.map((t) => (/Rysy|ramen/.test(t) ? [1, 0.1, 0] : [0, 0, 1])) });
    }
    if (url.endsWith("/api/chat")) {
      const body = JSON.parse(o.body);
      chats.push(body);
      if (body.format.properties.topics) {
        const text = body.messages[1].content;
        return json({ message: { content: JSON.stringify(/Tatrach/.test(text)
          ? { topics: ["podroze"], tags: ["Rysy"], kind: "vlog", summary: "Wejście na Rysy.", brands: ["The North Face"], places: ["Rysy"], objects: ["plecak", "szczyt"], confidence: 0.9 }
          : { topics: ["jedzenie"], tags: ["ramen"], kind: "poradnik", summary: "Przepis na ramen.", objects: ["miska"], onScreenText: "RAMEN W 15 MINUT", confidence: 0.7 }) } });
      }
      return json({ message: { content: JSON.stringify({ summary: "Lubi góry.", interests: [], formats: [] }) } });
    }
    if (url.includes("/api/v1/media/")) {
      return json({ items: [{ pk: "1", code: "C9xYz_AbCdE", user: { username: "gory.pl" }, caption: { text: "Weekend w Tatrach" }, video_duration: 20,
        video_versions: [{ url: "https://cdn.example/v480.mp4", width: 480 }], location: { name: "Tatrzański Park Narodowy" } }] });
    }
    if (url.startsWith("https://cdn.example/")) return new Response(Buffer.from("mp4"));
    throw new Error("unexpected " + url);
  };
  try {
    ai.configure({ model: "", ocr: "1", transcribe: "0" });
    const d = await ai.detect(true);
    assert.equal(d.tesseract.ok, true);
    assert.equal(d.tesseract.langs, "pol+eng");
    assert.equal(d.ollama.embedModel, "nomic-embed-text:latest");
    const est = await ai.estimate("ala_k", { force: true, withSession: true });
    assert.equal(est.counts.ocr, 1); // tylko rolka z linkiem (klatki); zrzut ekranu bez OCR

    await ai.start({ person: "ala_k", label: "@ala_k", session, force: true });
    await ai.waitIdle();
    assert.equal(ai.status().failed, 0);

    const a1 = ai.getAnalyses()[R1];
    // OCR: wiersze z klatek bez interfejsu IG, liczników i powtórzeń.
    assert.equal(a1.ocr, "RYSY 2499 m");
    assert.equal(a1.sources.ocr, true);
    assert.ok(runs.some((r) => /^tesseract .*frame-1\.jpg stdout -l pol\+eng --psm 11$/.test(r)));
    const reelChat = chats.find((c) => /Tatrach/.test(c.messages[1].content));
    assert.match(reelChat.messages[1].content, /Tekst odczytany z klatek \(OCR[^)]*\): RYSY 2499 m/);
    // Lokalizacja autora jest pierwszym miejscem; marki i obiekty z modelu.
    assert.deepEqual(a1.places, ["Tatrzański Park Narodowy", "Rysy"]);
    assert.deepEqual(a1.brands, ["The North Face"]);
    assert.deepEqual(a1.objects, ["plecak", "szczyt"]);

    // Zrzut ekranu (R2) nie idzie do OCR — napisy odczytał model z obrazem.
    const a2 = ai.getAnalyses()[R2];
    assert.equal(a2.ocr, "RAMEN W 15 MINUT");
    assert.ok(!runs.some((r) => r.startsWith("tesseract") && r.includes(`${R2}.png`)));

    // Wektory policzone przy analizie; grupy po znaczeniu (embeddingi).
    assert.equal(embeds.length, 2);
    assert.match(embeds[0].input[0], /Wejście na Rysy/);
    const g = await ai.reelGroups("ala_k");
    assert.equal(g.method, "embeddings");
    assert.equal(g.groups.length, 1);
    assert.deepEqual([...g.groups[0].reels].sort(), [R1, R2]);
    const sim = await ai.similarReels(R1);
    assert.equal(sim.items[0].reelKey, R2);

    // Profil osoby: marki i miejsca z wagą aktywności.
    const p = ai.getProfiles()["ala_k"];
    assert.equal(p.brands[0].label, "The North Face");
    assert.ok(p.places.some((x) => x.label === "Rysy"));
  } finally { global.fetch = original; resetCooldown(); ai.configure({ ocr: "1", transcribe: "1" }); }
});

test("OCR cleanup drops Instagram UI, counters and garbage", () => {
  assert.equal(ai.cleanOcr(["Obserwuj\n1,2 tys.\n@@##!!\nPrzepis na pierogi", "przepis na pierogi\nSKŁADNIKI: mąka, woda"]), "Przepis na pierogi\nSKŁADNIKI: mąka, woda");
});
