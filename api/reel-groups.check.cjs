const { test } = require("node:test");
const assert = require("node:assert/strict");
const g = require("./reel-groups");

const A = (o) => ({ topics: [], tags: [], brands: [], places: [], objects: [], summary: "", at: "2026-12-01", ...o });

test("TF-IDF groups: same place/brand/tags together, unrelated reel alone", () => {
  const analyses = {
    r1: A({ topics: [{ id: "podroze", score: 1 }], tags: ["Tatry", "szlak"], places: ["Zakopane"], summary: "Wejście na Giewont szlakiem." }),
    r2: A({ topics: [{ id: "podroze", score: 1 }], tags: ["Tatry", "Morskie Oko"], places: ["Zakopane"], summary: "Spacer nad Morskie Oko." }),
    r3: A({ topics: [{ id: "podroze", score: 1 }], tags: ["Tatry", "schronisko"], places: ["Zakopane"], summary: "Nocleg w schronisku w górach." }),
    r4: A({ topics: [{ id: "motoryzacja", score: 1 }], tags: ["BMW E46", "drift"], brands: ["BMW"], objects: ["samochód"], summary: "Drift na torze." }),
    r5: A({ topics: [{ id: "motoryzacja", score: 1 }], tags: ["BMW E36", "drift"], brands: ["BMW"], objects: ["samochód"], summary: "Pokaz driftu BMW." }),
    r6: A({ topics: [{ id: "jedzenie", score: 1 }], tags: ["ramen"], summary: "Przepis na ramen." }),
  };
  const r = g.groupReels({ keys: Object.keys(analyses), analyses, vectors: {}, embedModel: "", labelOf: (id) => id });
  assert.equal(r.method, "tfidf");
  const sets = r.groups.map((x) => [...x.reels].sort().join(","));
  assert.ok(sets.includes("r1,r2,r3"), sets.join(" | "));
  assert.ok(sets.includes("r4,r5"), sets.join(" | "));
  assert.equal(r.ungrouped, 1);
  const cars = r.groups.find((x) => x.reels.includes("r4"));
  assert.match(cars.label, /BMW/);
  assert.deepEqual(cars.brands, ["BMW"]);
  const mountains = r.groups.find((x) => x.reels.includes("r1"));
  assert.match(mountains.label, /Zakopane/);
});

test("embeddings are used only when every reel has a vector from the same model", () => {
  const analyses = { a: A({}), b: A({}), c: A({}) };
  const vectors = { a: { model: "m", v: [1, 0] }, b: { model: "m", v: [0.95, 0.1] }, c: { model: "m", v: [0, 1] } };
  const r = g.groupReels({ keys: ["a", "b", "c"], analyses, vectors, embedModel: "m" });
  assert.equal(r.method, "embeddings");
  assert.deepEqual(r.groups.map((x) => [...x.reels].sort()), [["a", "b"]]);
  assert.equal(g.similarity(["a", "b", "c"], analyses, { a: vectors.a }, "m").method, "tfidf");
  const s = g.similarTo("a", { keys: ["a", "b", "c"], analyses, vectors, embedModel: "m" });
  assert.equal(s.items[0].reelKey, "b");
});
