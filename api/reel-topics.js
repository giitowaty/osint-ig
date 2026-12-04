"use strict";

/* ----------------------------------------------------------------------------
 * Stała lista tematów rolek + prosty klasyfikator słów kluczowych.
 *
 * Model AI wybiera tematy wyłącznie z tej listy (łatwo je potem sumować per
 * osoba). Klasyfikator słów kluczowych działa bez żadnych dodatków — jako
 * zapas, gdy Ollama nie jest zainstalowana albo model zwrócił błąd.
 *
 * Tematy opisują TREŚĆ rolki. Lista celowo nie zawiera kategorii, z których
 * wyciągałoby się wnioski o cechach wrażliwych osoby (religia, zdrowie,
 * orientacja, poglądy) — patrz README, sekcja „Analiza AI”.
 * -------------------------------------------------------------------------- */

const TOPICS = [
  { id: "podroze", label: "Podróże", kw: ["podroz", "wakacj", "travel", "trip", "plaz", "beach", "hotel", "samolot", "lotnisk", "zwiedz", "wycieczk", "urlop", "all inclusive"] },
  { id: "fitness", label: "Siłownia i fitness", kw: ["silowni", "gym", "trening", "workout", "fitness", "kulturyst", "cardio", "przysiad", "bench", "dieta", "bialk", "protein", "redukcj", "masa"] },
  { id: "sport", label: "Sport", kw: ["pilk", "football", "mecz", "gol", "nba", "siatk", "tenis", "mma", "boks", "ufc", "ksw", "bieg", "maraton", "rower", "kolarst", "f1", "formula 1"] },
  { id: "ekstremalne", label: "Sporty ekstremalne i outdoor", kw: ["skate", "bmx", "snowboard", "narty", "ski", "surf", "parkour", "wspinacz", "climbing", "spadochron", "paralotni", "kajak", "trekking"] },
  { id: "motoryzacja", label: "Motoryzacja", kw: ["samoch", "auto ", "car ", "cars", "bmw", "audi", "mercedes", "porsche", "drift", "tuning", "motocykl", "motor", "silnik", "v8", "turbo", "garaz", "supercar"] },
  { id: "humor", label: "Humor i memy", kw: ["mem", "meme", "smiesz", "funny", "prank", "kabaret", "zart", "heheszk", "xd", "😂", "🤣", "comedy", "skecz"] },
  { id: "jedzenie", label: "Jedzenie i gotowanie", kw: ["przepis", "recipe", "gotow", "food", "kuchni", "obiad", "pizza", "burger", "sushi", "ciast", "deser", "kawa", "coffee", "restaur", "foodie", "smaczn", "pyszn"] },
  { id: "moda", label: "Moda i uroda", kw: ["moda", "fashion", "outfit", "stylizac", "makijaz", "makeup", "uroda", "beauty", "skincare", "paznok", "fryzur", "ootd", "perfum", "sneaker"] },
  { id: "muzyka", label: "Muzyka", kw: ["muzyk", "music", "piosenk", "song", "cover", "rap", "hiphop", "hip hop", "koncert", "gitar", "dj ", "remix", "album", "beat", "wokal"] },
  { id: "taniec", label: "Taniec", kw: ["taniec", "tancz", "dance", "choreo"] },
  { id: "gaming", label: "Gry", kw: ["gaming", "gamer", "gra ", "gry ", "fortnite", "minecraft", "cs2", "csgo", "valorant", "league of legends", "playstation", "xbox", "nintendo", "twitch", "esport", "gta"] },
  { id: "technologia", label: "Technologia", kw: ["tech", "iphone", "smartfon", "komputer", "laptop", "programow", "gadzet", "gadget", "apple", "samsung", "sztuczna inteligencja", "chatgpt", "elektronik"] },
  { id: "finanse", label: "Finanse i biznes", kw: ["biznes", "business", "pieniad", "money", "inwest", "krypto", "crypto", "bitcoin", "gield", "trading", "przedsiebior", "marketing", "zarabia", "oszczedz", "nieruchomosc"] },
  { id: "zwierzeta", label: "Zwierzęta", kw: ["pies", "psy ", "piesek", "dog", "kot ", "koty", "kotek", "cat ", "puppy", "szczeni", "zwierz", "animal", "pet "] },
  { id: "natura", label: "Natura i krajobrazy", kw: ["natur", "nature", "las ", "lesie", "zachod slonca", "sunset", "krajobraz", "gory", "gorach", "tatry", "morze", "jezior", "widok"] },
  { id: "dom", label: "Dom i wnętrza", kw: ["wnetrz", "interior", "remont", "ogrod", "garden", "mieszkani", "urzadz", "dekorac", "sprzatani", "cleaning"] },
  { id: "diy", label: "Rękodzieło i majsterkowanie", kw: ["diy", "zrob to sam", "rekodziel", "craft", "majsterk", "warsztat", "drewn", "spawan", "lifehack", "life hack"] },
  { id: "sztuka", label: "Sztuka i fotografia", kw: ["sztuk", "art ", "artist", "rysun", "drawing", "malar", "painting", "fotograf", "photograph", "tatuaz", "tattoo", "rzezb"] },
  { id: "film", label: "Filmy, seriale, anime", kw: ["film", "serial", "netflix", "movie", "kino", "aktor", "trailer", "anime", "marvel", "scena z"] },
  { id: "wiedza", label: "Wiedza i ciekawostki", kw: ["ciekawost", "fakt", "wiedz", "nauka", "science", "histori", "edukac", "learn", "czy wiesz", "did you know", "kosmos", "space"] },
  { id: "motywacja", label: "Motywacja i rozwój", kw: ["motywac", "motivation", "mindset", "sukces", "rozwoj", "dyscyplin", "produktyw", "cytat", "quote"] },
  { id: "codziennosc", label: "Codzienność i vlogi", kw: ["vlog", "dzien z zycia", "day in my life", "rutyn", "routine", "grwm", "lifestyle", "storytime"] },
  { id: "imprezy", label: "Imprezy i nocne życie", kw: ["impreza", "imprezk", "party", "klub", "festiwal", "festival", "drink", "piwo", "wodk", "shot ", "domowka", "osiemnastk"] },
  { id: "relacje", label: "Związki i relacje (treści o nich)", kw: ["zwiazek", "dziewczyn", "chlopak", "randk", "milosc", "love", "para ", "couple", "bff", "przyjaciel"] },
  { id: "rodzina", label: "Rodzina i dzieci", kw: ["dziecko", "dzieci", "baby", "mama", "tata", "rodzic", "rodzin", "niemowl", "macierzyn"] },
  { id: "newsy", label: "Wiadomości i wydarzenia", kw: ["news", "wiadomosc", "wydarzen", "polityk", "rzad", "wybory", "sejm", "protest", "wojna", "breaking"] },
  { id: "inne", label: "Inne", kw: [] },
];

const KINDS = ["mem", "poradnik", "vlog", "reklama", "muzyka", "taniec", "skecz", "recenzja", "wywiad/podcast", "news", "estetyka/krajobraz", "sport/akcja", "inne"];
const TONES = ["zabawny", "informacyjny", "motywacyjny", "relaksujący", "emocjonalny", "poważny", "kontrowersyjny", "inne"];

const TOPIC_IDS = TOPICS.map((t) => t.id);

/* Własne tematy użytkownika: opisują treść rolek. Odrzucamy nazwy, które
 * zamieniłyby listę w etykiety cech wrażliwych osób. */
const SENSITIVE = /(polity|poglad|prawic|lewic|partia|religi|wyznani|wiara|zdrow|chorob|depres|smut|nastroj|psychi|orientac|gej|lesbi|homo|lgbt|seks|sex|randk|szuka (zwiazk|partner)|singiel|samotn|etnic|rasa|narodowo|pochodzen)/;

function slug(label) {
  return "u_" + fold(label).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24);
}

/** Sprawdza i normalizuje własne tematy: [{label, kw: [...]}] → [{id, label, kw, custom: true}]. */
function cleanCustomTopics(list) {
  if (!Array.isArray(list)) throw new Error("Własne tematy: oczekiwana lista.");
  if (list.length > 15) throw new Error("Maksymalnie 15 własnych tematów.");
  const out = [];
  for (const t of list) {
    const label = String((t && t.label) || "").trim().slice(0, 40);
    if (!label) continue;
    if (SENSITIVE.test(fold(label))) {
      throw new Error(`Temat „${label}” dotyczy cech wrażliwych osób (poglądy, zdrowie, życie intymne, pochodzenie) — takich kategorii lista nie obsługuje.`);
    }
    const kw = (Array.isArray(t.kw) ? t.kw : String(t.kw || "").split(","))
      .map((k) => fold(k).trim()).filter((k) => k.length >= 2).slice(0, 30);
    const id = slug(label);
    if (id === "u_" || out.some((x) => x.id === id)) continue;
    out.push({ id, label, kw, custom: true });
  }
  return out;
}

/** Tematy w użyciu: wbudowane (bez wyłączonych) + własne; „inne” zawsze na końcu. */
function activeTopics(cfg = {}) {
  const off = new Set(Array.isArray(cfg.disabledTopics) ? cfg.disabledTopics : []);
  const base = TOPICS.filter((t) => t.id !== "inne" && !off.has(t.id));
  return [...base, ...(Array.isArray(cfg.customTopics) ? cfg.customTopics : []), TOPICS.find((t) => t.id === "inne")];
}
const topicLabel = (id) => (TOPICS.find((t) => t.id === id) || { label: id }).label;

/** Małe litery, bez polskich znaków (łatwiejsze dopasowanie rdzeni słów). */
function fold(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l");
}

const hashtags = (s) => [...new Set((String(s || "").match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.slice(1).toLowerCase()))];

/** Klasyfikacja bez AI: liczy trafienia rdzeni słów w tekście (opis, hashtagi, transkrypcja, muzyka). */
function classifyKeywords(text, topicList = TOPICS) {
  const t = ` ${fold(text).replace(/#/g, " ").replace(/[_\n]+/g, " ")} `;
  const scores = [];
  for (const topic of topicList) {
    let n = 0;
    for (const k of topic.kw) {
      // Rdzeń na początku słowa: „gym” w „gym ”, „przepis” w „przepisy”.
      const word = k.trim();
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "giu");
      n += (t.match(re) || []).length;
    }
    if (n) scores.push({ id: topic.id, n });
  }
  scores.sort((a, b) => b.n - a.n);
  const top = scores.slice(0, 3);
  const total = top.reduce((s, x) => s + x.n, 0) || 1;
  let kind = "inne";
  if (/(#ad\b|reklam|wspolprac|kod rabat|link w bio|sponsor)/.test(t)) kind = "reklama";
  else if (/(jak zrobi|poradnik|tutorial|how to|krok po kroku|tip[s ])/.test(t)) kind = "poradnik";
  else if (/(mem|meme|😂|🤣)/.test(t)) kind = "mem";
  else if (/(vlog|dzien z zycia|day in my life)/.test(t)) kind = "vlog";
  return {
    topics: top.length ? top.map((x) => ({ id: x.id, score: Math.round((x.n / total) * 100) / 100 })) : [{ id: "inne", score: 1 }],
    tags: hashtags(text).slice(0, 8),
    kind,
    summary: "",
    confidence: top.length ? Math.min(0.5, 0.15 + 0.08 * top[0].n) : 0.05,
  };
}

module.exports = { TOPICS, TOPIC_IDS, KINDS, TONES, topicLabel, classifyKeywords, hashtags, fold, cleanCustomTopics, activeTopics, SENSITIVE };
