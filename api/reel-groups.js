"use strict";

/* ----------------------------------------------------------------------------
 * Grupowanie podobnych rolek (treść, nie ludzie).
 *
 * Dwa sposoby liczenia podobieństwa:
 *  1. wektory z modelu embeddingów w Ollama (np. nomic-embed-text) — rolki
 *     „o tym samym” trafiają razem, nawet gdy używają innych słów,
 *  2. bez takiego modelu: TF-IDF po tagach, tematach, markach, miejscach,
 *     obiektach i słowach ze streszczenia.
 * Grupy: aglomeracyjnie, średnie połączenie (average linkage) z progiem.
 * -------------------------------------------------------------------------- */

const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l").replace(/Ł/g, "l").toLowerCase();

const STOP = new Set(("oraz jest jako przez albo tego tych tylko bardzo ktory ktora ktore gdzie kiedy jakie jaki jaka ponieważ jeszcze moze może "
  + "rolka rolce rolki filmik filmie film pokazuje pokazano widac osoba osoby ktos autor autorka przedstawia przedstawiono "
  + "with this that from have about your just they their there what when").split(" ").map(fold));

/** Tekst rolki do modelu embeddingów. */
function docText(a, labelOf = (id) => id) {
  return [
    a.summary,
    (a.topics || []).map((t) => labelOf(t.id)).join(", "),
    (a.tags || []).join(", "),
    (a.brands || []).length ? `marki: ${a.brands.join(", ")}` : "",
    (a.places || []).length ? `miejsca: ${a.places.join(", ")}` : "",
    (a.objects || []).length ? `widać: ${a.objects.join(", ")}` : "",
    String(a.ocr || "").slice(0, 300),
    String(a.caption || "").slice(0, 300),
    String(a.transcript || "").slice(0, 500),
  ].filter(Boolean).join("\n");
}

/** Ważone cechy rolki (dla TF-IDF): całe tagi/marki/miejsca mocniej niż pojedyncze słowa. */
function features(a) {
  const f = new Map();
  const add = (k, w) => { if (k) f.set(k, (f.get(k) || 0) + w); };
  for (const t of a.topics || []) add(`temat:${t.id}`, 1.5 * (t.score ?? 1));
  for (const t of a.tags || []) add(`tag:${fold(t)}`, 2);
  for (const t of a.brands || []) add(`marka:${fold(t)}`, 2.5);
  for (const t of a.places || []) add(`miejsce:${fold(t)}`, 2.5);
  for (const t of a.objects || []) add(`obiekt:${fold(t)}`, 1.5);
  if (a.kind && a.kind !== "inne") add(`rodzaj:${a.kind}`, 0.5);
  const words = fold([a.summary, (a.tags || []).join(" "), a.ocr].filter(Boolean).join(" ")).match(/\p{L}{4,}/gu) || [];
  for (const w of words) if (!STOP.has(w)) add(`slowo:${w.slice(0, 7)}`, 0.5);
  return f;
}

function tfidf(keys, analyses) {
  const feats = new Map(keys.map((k) => [k, features(analyses[k] || {})]));
  const df = new Map();
  for (const f of feats.values()) for (const k of f.keys()) df.set(k, (df.get(k) || 0) + 1);
  const n = keys.length;
  const vecs = new Map();
  for (const [key, f] of feats) {
    const v = new Map();
    let norm = 0;
    for (const [k, w] of f) {
      const x = w * Math.log(1 + n / (df.get(k) || 1));
      v.set(k, x);
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [k, x] of v) v.set(k, x / norm);
    vecs.set(key, v);
  }
  return (a, b) => {
    const va = vecs.get(a), vb = vecs.get(b);
    if (!va || !vb) return 0;
    const [s, l] = va.size < vb.size ? [va, vb] : [vb, va];
    let dot = 0;
    for (const [k, x] of s) { const y = l.get(k); if (y) dot += x * y; }
    return dot;
  };
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Funkcja podobieństwa dla zestawu rolek: embeddingi, gdy mają je wszystkie
 * (z tego samego modelu), inaczej TF-IDF. Zwraca też próg grupowania.
 */
function similarity(keys, analyses, vectors = {}, embedModel = "") {
  const dense = embedModel && keys.length && keys.every((k) => vectors[k] && vectors[k].model === embedModel && Array.isArray(vectors[k].v));
  if (dense) return { method: "embeddings", model: embedModel, threshold: 0.72, sim: (a, b) => cosine(vectors[a].v, vectors[b].v) };
  return { method: "tfidf", model: "", threshold: 0.28, sim: tfidf(keys, analyses) };
}

/** Średnie połączenie: łączy najbardziej podobne grupy, dopóki podobieństwo ≥ próg. */
function cluster(keys, sim, threshold) {
  const n = keys.length;
  const S = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) S[i][j] = S[j][i] = sim(keys[i], keys[j]);
  let groups = keys.map((_, i) => [i]);
  const avg = (g, h) => { let s = 0; for (const i of g) for (const j of h) s += S[i][j]; return s / (g.length * h.length); };
  for (;;) {
    let best = -1, bi = -1, bj = -1;
    for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
      const v = avg(groups[i], groups[j]);
      if (v > best) { best = v; bi = i; bj = j; }
    }
    if (bi < 0 || best < threshold) break;
    groups[bi] = groups[bi].concat(groups[bj]);
    groups.splice(bj, 1);
  }
  return groups.map((g) => ({ members: g.map((i) => keys[i]), cohesion: g.length > 1 ? (avg(g, g) * g.length) / (g.length - 1) : 1 /* średnie podobieństwo par (przekątna = 0) */ }));
}

/** Najczęstsze wartości pola w grupie (np. tagi obecne w ≥ połowie rolek). */
function common(list, get, min) {
  const c = new Map();
  for (const a of list) for (const v of new Set((get(a) || []).map((x) => String(x).trim()).filter(Boolean))) {
    const k = fold(v);
    const e = c.get(k) || { v, n: 0 };
    e.n++;
    c.set(k, e);
  }
  return [...c.values()].filter((e) => e.n >= min).sort((a, b) => b.n - a.n).map((e) => e.v);
}

/**
 * Grupy podobnych rolek wśród `keys` (z analizą). Max 400 rolek (najnowsze
 * pierwsze) — przy większej liczbie liczenie macierzy trwałoby za długo.
 */
function groupReels({ keys, analyses, vectors, embedModel, labelOf = (id) => id, limit = 400 }) {
  const all = [...new Set(keys)].filter((k) => analyses[k]);
  const ks = all.sort((a, b) => String(analyses[b].at || "").localeCompare(String(analyses[a].at || ""))).slice(0, limit);
  const s = similarity(ks, analyses, vectors, embedModel);
  const raw = ks.length > 1 ? cluster(ks, s.sim, s.threshold) : ks.map((k) => ({ members: [k], cohesion: 1 }));
  const groups = raw.filter((g) => g.members.length > 1).map((g) => {
    const list = g.members.map((k) => analyses[k]);
    const half = Math.max(2, Math.ceil(list.length / 2));
    const tags = common(list, (a) => a.tags, half).slice(0, 4);
    const brands = common(list, (a) => a.brands, 2).slice(0, 4);
    const places = common(list, (a) => a.places, 2).slice(0, 4);
    const objects = common(list, (a) => a.objects, half).slice(0, 3);
    const topics = common(list, (a) => (a.topics || []).slice(0, 1).map((t) => t.id), 1).slice(0, 2);
    const label = [...places.slice(0, 1), ...brands.slice(0, 1), ...tags, ...objects].slice(0, 3).join(" · ") || topics.map(labelOf).join(" · ") || "podobne rolki";
    return { label, size: g.members.length, reels: g.members, tags, brands, places, objects, topics: topics.map((id) => ({ id, label: labelOf(id) })), cohesion: Math.round(g.cohesion * 100) / 100 };
  }).sort((a, b) => b.size - a.size);
  return { method: s.method, model: s.model, threshold: s.threshold, total: ks.length, skipped: all.length - ks.length, ungrouped: ks.length - groups.reduce((n, g) => n + g.size, 0), groups };
}

/** Najbardziej podobne rolki do jednej (spośród `keys`). */
function similarTo(key, { keys, analyses, vectors, embedModel, n = 6 }) {
  const ks = [...new Set([key, ...keys])].filter((k) => analyses[k]);
  if (!analyses[key]) return { method: "", items: [] };
  const s = similarity(ks, analyses, vectors, embedModel);
  const items = ks.filter((k) => k !== key).map((k) => ({ reelKey: k, score: Math.round(s.sim(key, k) * 100) / 100 }))
    .filter((x) => x.score > 0.05).sort((a, b) => b.score - a.score).slice(0, n);
  return { method: s.method, items };
}

module.exports = { docText, features, cosine, similarity, cluster, groupReels, similarTo, fold };
