import { describe, expect, it } from "vitest"

import type { PersonSummary } from "./emulator"
import { buildPersonReport, reportFileName } from "./person-report"
import type { AiResults } from "./reel-ai"

const row = (o: Partial<PersonSummary["rows"][number]>) => ({
  key: "k", reelKey: "r1", owner: "podroze.pl", link: "https://www.instagram.com/reel/ABC/", caption: "Madera <b>klify</b>", shot: "",
  username: "ola_n", label: "ola_n", names: ["Ola Nowak"], actions: [{ action: "polubił" as const, seenAt: "2026-12-04T18:46:00Z", likedAfter: null, sightings: 1 }],
  comments: [], time: "2026-12-04T18:46:00Z", ...o,
})

const p: PersonSummary = {
  key: "ola_n", username: "ola_n", fullName: "Ola Nowak", names: ["Ola Nowak"], likes: 1, shares: 0, comments: 1, reels: 2,
  authors: [{ owner: "podroze.pl", n: 2 }], first: "2026-12-01T10:00:00Z", last: "2026-12-04T18:46:00Z", empty: false,
  rows: [
    row({}),
    row({ key: "k2", reelKey: "r2", link: "javascript:alert(1)", actions: [], comments: [{ username: "ola_n", text: "<script>x</script> gdzie to?", at: "2026-12-01T10:00:00Z", approx: true, source: "ekran", firstSeenAt: "2026-12-01T10:00:00Z" }], time: "2026-12-01T10:00:00Z" }),
  ],
}

const ai: AiResults = {
  topics: [{ id: "podroze", label: "Podróże" }],
  profiles: { ola_n: { at: "2026-12-05T10:00:00Z", label: "@ola_n", model: "gemma3:4b", reels: 1, summary: "Lubi widokowe vlogi.", interests: [{ label: "Madera", evidence: "2 rolki" }], formats: ["vlog"], topics: [] } },
  analyses: {
    r1: { reelKey: "r1", link: "https://www.instagram.com/reel/ABC/", owner: "podroze.pl", caption: "", takenAt: null, duration: null, music: "", location: "",
      transcript: "", topics: [{ id: "podroze", score: 1 }], tags: ["Madera"], kind: "vlog", summary: "Przejazd wzdłuż klifów.", places: ["Madera"], brands: ["GoPro"],
      confidence: 0.9, engine: "x", sources: { meta: true, frames: 1, transcript: false, thumb: false, screenshot: false }, frames: ["frame-1.jpg"], at: "", ms: 1 },
  },
}

describe("raport osoby", () => {
  const html = buildPersonReport({ p, ai, note: "Sprawa 12/2026", thumbs: { r1: "data:image/jpeg;base64,AAAA", r2: "javascript:x" }, generatedAt: new Date("2026-12-06T12:00:00Z") })

  it("zawiera główne sekcje i dane", () => {
    expect(html).toMatch(/^<!DOCTYPE html>/)
    for (const s of ["@ola_n", "Podsumowanie", "Czym się interesuje", "Lubi widokowe vlogi.", "Podróże", "GoPro", "Madera", "Komentarze (1)", "Pełna historia (2)", "Sprawa 12/2026", "Źródła i ograniczenia"])
      expect(html).toContain(s)
    expect(html).toContain('src="data:image/jpeg;base64,AAAA"')
  })

  it("nie przepuszcza HTML-a ani niebezpiecznych linków z danych", () => {
    expect(html).not.toContain("<script>x</script>")
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;")
    expect(html).not.toContain("<b>klify</b>")
    expect(html).not.toContain("javascript:")
  })

  it("nazwa pliku", () => {
    expect(reportFileName(p, new Date("2026-12-06T00:00:00Z"))).toBe("raport-ola_n-2026-12-06.html")
  })
})
