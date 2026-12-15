import { describe, expect, it } from "vitest"

import {
  agoWords,
  classifyCode,
  cleanUsername,
  describeChange,
  dropLease,
  hasChanges,
  HOUR,
  inWords,
  LEASE_KEY,
  MAX_ENTRIES,
  MINUTE,
  nextRunAt,
  parseSettings,
  pauseAfter,
  pickDue,
  retryDelay,
  takeLease,
  upcoming,
  type AutoEntry,
  type AutoSettings,
  type KV,
} from "./watch-auto-core"

const T0 = Date.parse("2026-12-15T10:00:00Z")
const iso = (t: number) => new Date(t).toISOString()

const entry = (p: Partial<AutoEntry> = {}): AutoEntry => ({
  username: "marka.pl",
  lists: ["followers"],
  limit: 1000,
  everyHours: 24,
  enabled: true,
  addedAt: T0,
  failures: 0,
  ...p,
})
const settings = (entries: AutoEntry[], p: Partial<AutoSettings> = {}): AutoSettings => ({
  enabled: true,
  notify: true,
  entries,
  unseen: 0,
  ...p,
})

function memoryKV(): KV & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

describe("zapis ustawień", () => {
  it("uszkodzony albo pusty zapis daje bezpieczne wartości domyślne", () => {
    for (const text of [null, "", "{", "[]", "42", '"x"'])
      expect(parseSettings(text)).toEqual({ enabled: true, notify: true, entries: [], unseen: 0 })
  })

  it("czyści wpisy: złe nazwy, duplikaty, nieznane listy, limity i odstępy spoza listy", () => {
    const s = parseSettings(
      JSON.stringify({
        enabled: false,
        unseen: 3.7,
        entries: [
          { username: "@Marka.PL", lists: ["followers", "followers", "hack"], limit: 99999, everyHours: 1, failures: -2 },
          { username: "marka.pl", lists: ["following"] },
          { username: "zła nazwa!" },
          { username: "https://www.instagram.com/drugie_konto/", lists: [], enabled: false, last: { at: "nie-data" } },
          null,
        ],
      })
    )
    expect(s.enabled).toBe(false)
    expect(s.unseen).toBe(3)
    expect(s.entries.map((e) => e.username)).toEqual(["marka.pl", "drugie_konto"])
    expect(s.entries[0]).toMatchObject({ lists: ["followers"], limit: 1000, everyHours: 24, failures: 0, enabled: true })
    expect(s.entries[1]).toMatchObject({ lists: ["followers"], enabled: false })
    expect(s.entries[1].last).toBeUndefined()
  })

  it("ogranicza liczbę kont i zachowuje wstrzymanie", () => {
    const many = Array.from({ length: MAX_ENTRIES + 10 }, (_, i) => ({ username: `konto${i}` }))
    const s = parseSettings(JSON.stringify({ entries: many, pausedUntil: T0, pauseReason: "limit", pauseKind: "rate" }))
    expect(s.entries).toHaveLength(MAX_ENTRIES)
    expect(s).toMatchObject({ pausedUntil: T0, pauseReason: "limit", pauseKind: "rate" })
  })

  it("rozpoznaje nazwę konta także z linku", () => {
    expect(cleanUsername(" @Ala.Ma_Kota ")).toBe("ala.ma_kota")
    expect(cleanUsername("https://instagram.com/ala.ma_kota/?hl=pl")).toBe("ala.ma_kota")
    expect(cleanUsername("ala ma kota")).toBeNull()
  })
})

describe("harmonogram", () => {
  it("nowe konto bez raportu: od razu po dodaniu", () => {
    expect(nextRunAt(entry())).toBe(T0)
  })

  it("następne sprawdzenie liczone od późniejszego raportu: serwera (także ręcznego) albo zapisanego tutaj", () => {
    const local = entry({ last: { at: iso(T0), change: {}, first: true } })
    expect(nextRunAt(local)).toBe(T0 + 24 * HOUR)
    expect(nextRunAt(local, iso(T0 + 5 * HOUR))).toBe(T0 + 29 * HOUR)
    expect(nextRunAt(local, iso(T0 - 5 * HOUR))).toBe(T0 + 24 * HOUR)
  })

  it("po błędach czeka coraz dłużej: 30 min, 1 h, 2 h, 4 h, potem co 8 h", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(retryDelay)).toEqual([0, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR, 8 * HOUR])
    const failed = entry({ failures: 2, attemptAt: T0 + HOUR })
    expect(nextRunAt(failed)).toBe(T0 + 2 * HOUR)
  })

  it("wybiera konto, które czeka najdłużej; pomija wyłączone, zajęte i nie na czasie", () => {
    const a = entry({ username: "a", last: { at: iso(T0 - 30 * HOUR), change: {}, first: false } })
    const b = entry({ username: "b", last: { at: iso(T0 - 40 * HOUR), change: {}, first: false } })
    const c = entry({ username: "c", enabled: false, addedAt: T0 - 99 * HOUR })
    const d = entry({ username: "d", last: { at: iso(T0 - HOUR), change: {}, first: false } })
    const s = settings([a, b, c, d])
    expect(pickDue(s, {}, T0)?.username).toBe("b")
    expect(pickDue(s, {}, T0, (u) => u === "b")?.username).toBe("a")
    expect(pickDue(s, { a: iso(T0), b: iso(T0) }, T0)).toBeNull()
    expect(upcoming(s, { a: iso(T0), b: iso(T0) })?.entry.username).toBe("d")
  })

  it("nic nie rusza, gdy całość jest wyłączona albo wstrzymana", () => {
    const s = settings([entry()])
    expect(pickDue({ ...s, enabled: false }, {}, T0)).toBeNull()
    expect(pickDue({ ...s, pausedUntil: T0 + HOUR }, {}, T0)).toBeNull()
    expect(pickDue({ ...s, pausedUntil: T0 + HOUR }, {}, T0 + HOUR)?.username).toBe("marka.pl")
  })
})

describe("błędy i wstrzymanie", () => {
  it("rozpoznaje rodzaj błędu po kodzie", () => {
    expect(classifyCode("IG_RATE_LIMITED")).toBe("rate")
    expect(classifyCode("IG_CHECKPOINT")).toBe("checkpoint")
    expect(classifyCode("IG_SESSION_INVALID")).toBe("session")
    expect(classifyCode("DAILY_LIMIT")).toBe("daily")
    expect(classifyCode("IG_PRIVATE")).toBe("account")
    expect(classifyCode("NETWORK_ERROR")).toBe("other")
    expect(classifyCode(undefined)).toBe("other")
  })

  it("limit Instagrama wstrzymuje całość co najmniej na 6 h (albo dłużej, jeśli IG tak każe)", () => {
    const now = new Date(T0)
    expect(pauseAfter("rate", now)?.until).toBe(T0 + 6 * HOUR)
    expect(pauseAfter("rate", now, 9 * HOUR)?.until).toBe(T0 + 9 * HOUR)
    expect(pauseAfter("checkpoint", now)?.until).toBe(T0 + 24 * HOUR)
  })

  it("dzienny limit: wstrzymanie do chwili po północy czasu lokalnego", () => {
    const now = new Date(2026, 11, 15, 22, 30)
    const until = pauseAfter("daily", now)!.until
    expect(new Date(until).getDate()).toBe(16)
    expect(new Date(until).getHours()).toBe(0)
  })

  it("błąd jednego konta (np. prywatne) nie wstrzymuje reszty", () => {
    expect(pauseAfter("account", new Date(T0))).toBeNull()
    expect(pauseAfter("other", new Date(T0))).toBeNull()
  })
})

describe("opisy", () => {
  it("zmiany tylko dla sprawdzanych list", () => {
    expect(hasChanges({ followers: { added: 0, removed: 0 } })).toBe(false)
    expect(hasChanges({ followers: { added: 0, removed: 0 }, following: { added: 0, removed: 2 } })).toBe(true)
    expect(describeChange({ followers: { added: 3, removed: 1 } })).toBe("Obserwujący: +3 / −1")
    expect(describeChange({ followers: { added: 3, removed: 1 }, following: { added: 2, removed: 0 } })).toBe(
      "Obserwujący: +3 / −1 · Obserwowani: +2 / −0"
    )
  })

  it("czas po polsku", () => {
    expect(inWords(0)).toBe("zaraz")
    expect(inWords(25 * MINUTE)).toBe("za 25 min")
    expect(inWords(3 * HOUR + 20 * MINUTE)).toBe("za 3 godz. 20 min")
    expect(inWords(30 * HOUR)).toBe("za 30 godz.")
    expect(inWords(72 * HOUR)).toBe("za 3 dni")
    expect(agoWords(10_000)).toBe("przed chwilą")
    expect(agoWords(2 * HOUR)).toBe("2 godz. temu")
    expect(agoWords(50 * HOUR)).toBe("2 dni temu")
  })
})

describe("jedna karta prowadzi harmonogram", () => {
  it("druga karta czeka, aż dzierżawa wygaśnie albo zostanie zwolniona", () => {
    const kv = memoryKV()
    expect(takeLease(kv, "A", T0)).toBe(true)
    expect(takeLease(kv, "B", T0 + MINUTE)).toBe(false)
    expect(takeLease(kv, "A", T0 + MINUTE)).toBe(true)
    expect(takeLease(kv, "B", T0 + 5 * MINUTE)).toBe(true)
    dropLease(kv, "A")
    expect(kv.data.has(LEASE_KEY)).toBe(true)
    dropLease(kv, "B")
    expect(kv.data.has(LEASE_KEY)).toBe(false)
    expect(takeLease(kv, "A", T0 + 5 * MINUTE)).toBe(true)
  })

  it("bez localStorage działa ta karta", () => {
    const broken: KV = {
      getItem: () => null,
      setItem: () => {
        throw new Error("brak miejsca")
      },
      removeItem: () => {},
    }
    expect(takeLease(broken, "A", T0)).toBe(true)
  })
})
