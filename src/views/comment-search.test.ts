import { describe, expect, it } from "vitest"

import { matches, parseQuery } from "./comment-search"

describe("wyszukiwarka komentarzy", () => {
  it("ignoruje wielkość liter i polskie znaki, wymaga wszystkich słów", () => {
    const q = parseQuery("GDZIE zolw")
    expect(matches("Super, gdzie jest ten żółw?", q)).toBe(true)
    expect(matches("Super żółw", q)).toBe(false)
  })
  it("obsługuje frazę w cudzysłowie i wykluczenie minusem", () => {
    const q = parseQuery('"ale widoki" -spam')
    expect(q).toEqual({ need: ["ale widoki"], not: ["spam"] })
    expect(matches("Ale widoki!!", q)).toBe(true)
    expect(matches("ale super widoki", q)).toBe(false)
    expect(matches("ale widoki spam", q)).toBe(false)
  })
  it("pusta fraza pasuje do wszystkiego", () => {
    expect(matches("cokolwiek", parseQuery("  "))).toBe(true)
  })
})
