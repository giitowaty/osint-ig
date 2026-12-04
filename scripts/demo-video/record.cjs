// Nagranie demo OSINT-IG: Playwright (1920x1080, powiększenie 130%) + napisy i kursor wstrzykiwane do strony.
// Uruchamiane przez scripts/demo-video/render.sh. Każda scena: cap("tytuł", "podpis") + akcje + sleep(ms).
const { chromium } = require("playwright");
const path = require("path");

const URL = process.env.DEMO_URL || "http://127.0.0.1:8123";
const OUT = path.join(__dirname, "raw");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const OVERLAY = `
(() => {
  if (window.__demo) return;
  const css = document.createElement('style');
  css.textContent = \`
    #demo-cursor{position:fixed;z-index:2147483647;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;
      background:rgba(255,255,255,.85);border:2px solid #111;box-shadow:0 0 0 4px rgba(255,190,60,.35);pointer-events:none;
      transition:transform .12s;left:-50px;top:-50px}
    #demo-cursor.down{transform:scale(.7)}
    #demo-cap{position:fixed;z-index:2147483646;left:50%;bottom:40px;transform:translateX(-50%);max-width:1150px;
      padding:18px 30px;background:rgba(12,10,9,.88);color:#fff;font:600 24px/1.35 Inter,system-ui,sans-serif;
      border-left:6px solid #f5b342;box-shadow:0 10px 40px rgba(0,0,0,.5);opacity:0;transition:opacity .35s;pointer-events:none}
    #demo-cap small{display:block;font-weight:400;font-size:17px;opacity:.8;margin-top:4px}
    #demo-card{position:fixed;inset:0;z-index:2147483645;display:flex;flex-direction:column;align-items:center;justify-content:center;
      background:radial-gradient(circle at 30% 20%,#2b2420,#0c0a09 70%);color:#fff;font-family:Inter,system-ui,sans-serif;
      opacity:0;transition:opacity .5s;pointer-events:none;text-align:center}
    #demo-card h1{font-size:68px;margin:0 0 18px;letter-spacing:-1px}
    #demo-card p{font-size:27px;margin:6px;opacity:.85}
    #demo-card .tag{margin-top:28px;font-size:17px;letter-spacing:4px;text-transform:uppercase;color:#f5b342}\`;
  document.head.appendChild(css);
  const cur = Object.assign(document.createElement('div'), { id: 'demo-cursor' });
  const cap = Object.assign(document.createElement('div'), { id: 'demo-cap' });
  const card = Object.assign(document.createElement('div'), { id: 'demo-card' });
  document.body.append(cur, cap, card);
  addEventListener('mousemove', (e) => { cur.style.left = e.clientX / 1.3 + 'px'; cur.style.top = e.clientY / 1.3 + 'px'; }, true);
  addEventListener('mousedown', () => cur.classList.add('down'), true);
  addEventListener('mouseup', () => cur.classList.remove('down'), true);
  window.__demo = {
    cap(t, s) { cap.innerHTML = t ? t + (s ? '<small>' + s + '</small>' : '') : ''; cap.style.opacity = t ? 1 : 0; },
    card(h, lines, tag) { card.innerHTML = h ? '<h1>' + h + '</h1>' + lines.map((l) => '<p>' + l + '</p>').join('') + (tag ? '<div class="tag">' + tag + '</div>' : '') : ''; card.style.opacity = h ? 1 : 0; },
  };
})();`;

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } } });
  const page = await ctx.newPage();
  // Powiększenie 130%: czytelny tekst w Full HD.
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.zoom = "1.3"; }));
  let mouse = { x: 960, y: 540 };
  const ensure = () => page.evaluate(OVERLAY);
  const cap = async (t, s = "") => { await ensure(); await page.evaluate(([a, b]) => window.__demo.cap(a, b), [t, s]); };
  const card = async (h, lines = [], tag = "") => { await ensure(); await page.evaluate(([a, b, c]) => window.__demo.card(a, b, c), [h, lines, tag]); };
  const moveTo = async (loc) => {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y, { steps: Math.max(12, Math.round(Math.hypot(x - mouse.x, y - mouse.y) / 25)) });
    mouse = { x, y };
  };
  const click = async (loc) => { await moveTo(loc); await sleep(250); await page.mouse.down(); await sleep(90); await page.mouse.up(); await sleep(300); };
  const scroll = async (sel, dy, steps = 30) => {
    for (let i = 0; i < steps; i++) { await page.evaluate(([s, d]) => { const el = document.querySelector(s); (el || document.scrollingElement).scrollBy(0, d); }, [sel, dy / steps]); await sleep(30); }
  };
  const typeSlow = async (loc, text) => { await click(loc); for (const ch of text) { await page.keyboard.type(ch); await sleep(110); } };

  // Start: plansza tytułowa nad załadowaną aplikacją.
  await page.goto(`${URL}/#/emulator`);
  await page.waitForLoadState("networkidle");
  await ensure();
  await card("OSINT-IG", ["Emulator rolek znajomych + analiza AI", "kto co polubił, kiedy i co napisał"], "demo");
  // Zamknij panel „Na żywo”, jeśli otwarty.
  const closeLive = page.getByRole("button", { name: "Zamknij panel" });
  if (await closeLive.count()) await closeLive.first().click().catch(() => {});
  await sleep(3500);
  await card("");
  await sleep(600);

  // Scena 1: emulator i oś czasu.
  await cap("1. Emulator Androida przegląda Rolki → Znajomi", "Ty logujesz się do Instagrama w emulatorze — program tylko przewija i czyta ekran");
  await sleep(2600);
  const timeline = page.getByText("Oś czasu", { exact: true }).first();
  if (await timeline.count()) { await moveTo(timeline); await page.mouse.wheel(0, 0); }
  await scroll("main", 900, 40);
  await cap("Oś czasu: kto, którą rolkę, kiedy i z jakim komentarzem", "np. „19:46 @ola_n polubiła rolkę @podroze.pl — komentarz: »Super, gdzie to jest?«”");
  await sleep(3800);
  await scroll("main", 500, 25);
  await sleep(1500);

  // Scena 2: baza znajomych.
  await cap("2. Baza znajomych", "każde konto, o którym coś zebrano — liczby, autorzy, godziny aktywności");
  await click(page.getByRole("link", { name: /Baza znajomych/ }).or(page.getByText("Baza znajomych", { exact: true })).first());
  await page.waitForTimeout(1800);
  await click(page.getByText("@ola_n").first());
  await sleep(2200);
  const card1 = page.locator(".overflow-y-auto").filter({ hasText: "Analiza AI" }).first();
  await cap("3. Analiza AI zebranego śladu", "klatki z wideo, transkrypcja mowy i lokalny model opisują, czego dotyczą polubione rolki");
  await moveTo(page.getByText("Analiza AI — czym się interesuje").first());
  await sleep(4200);
  await page.evaluate(() => { const el = [...document.querySelectorAll(".overflow-y-auto")].find((e) => e.textContent.includes("Przeanalizowane rolki")); el && el.scrollBy({ top: 520, behavior: "smooth" }); });
  await cap("Tematy, tagi i rolki z klatkami", "„2.4×” — temat, który wyróżnia tę osobę na tle reszty");
  await sleep(4200);

  // Scena 4: szacunek czasu przed analizą.
  await cap("4. Przed startem: szacunek czasu", "najedź na osobę → Analizuj AI");
  const row = page.getByText("@tom.x").first();
  await moveTo(row);
  await sleep(700);
  await click(page.getByRole("button", { name: "Analizuj AI" }).first());
  await sleep(1200);
  await page.evaluate(() => { const el = [...document.querySelectorAll(".overflow-y-auto")].find((e) => e.textContent.includes("Do analizy")); el && el.scrollTo({ top: 0, behavior: "smooth" }); });
  await sleep(3600);

  // Scena 5: instrukcje i presety.
  await cap("5. Instrukcje modelu i presety", "gotowe zestawy lub własne — z edycją, eksportem i importem");
  await click(page.getByRole("button", { name: /Instrukcje AI/ }));
  await sleep(1800);
  const sel = page.getByLabel("Preset instrukcji");
  await moveTo(sel);
  await sleep(500);
  await sel.selectOption("marki");
  await sleep(2600);
  await scroll("main", 250, 15);
  await sleep(1600);
  await click(page.getByRole("button", { name: /Instrukcje AI/ }));
  await sleep(600);

  // Scena 6: wyszukiwarka komentarzy.
  await cap("6. Wyszukiwarka komentarzy", "bez znaczenia polskie znaki; frazy w cudzysłowie, -wykluczenia, eksport CSV");
  await click(page.getByRole("button", { name: /Szukaj w komentarzach/ }));
  await sleep(600);
  await typeSlow(page.getByPlaceholder(/wakacje/), "gdzie");
  await sleep(3400);

  // Koniec.
  await cap("");
  await card("OSINT-IG", ["polubienia i komentarze znajomych · baza kont · analiza AI rolek", "wszystko lokalnie na Twoim komputerze"], "rolki · baza · AI");
  await sleep(3800);

  await ctx.close();
  await browser.close();
  console.log("ok", await page.video().path());
})().catch((e) => { console.error(e); process.exit(1); });
