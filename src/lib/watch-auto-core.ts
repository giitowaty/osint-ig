/*
 * Automatyczne sprawdzanie obserwujących: czysta logika bez DOM i bez stanu, testowana osobno.
 *
 * Sesja IG jest tylko w przeglądarce (serwer jej nie przechowuje), więc harmonogram działa
 * w programie, gdy jest otwarty. Tu są reguły: kiedy które konto sprawdzić, jak długo czekać
 * po błędzie i kiedy wstrzymać całość (limit Instagrama, checkpoint, wygasła sesja, dzienny limit).
 */

import { msToMidnight } from "./pace"
import type { Change, ListKind } from "./watch"

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE

export const EVERY_OPTIONS = [
  { hours: 6, label: "co 6 godz." },
  { hours: 12, label: "co 12 godz." },
  { hours: 24, label: "codziennie" },
  { hours: 72, label: "co 3 dni" },
  { hours: 168, label: "co tydzień" },
] as const
export const DEFAULT_EVERY_HOURS = 24
export const LIMIT_OPTIONS = [300, 1000, 2000] as const
export const DEFAULT_LIMIT = 1000
/** Górny pułap kont w harmonogramie: każde sprawdzenie to kilkanaście–kilkadziesiąt zapytań do IG. */
export const MAX_ENTRIES = 50
/** Przerwa między kolejnymi automatycznymi sprawdzeniami (losowana ±30%), żeby konta nie szły jedno po drugim. */
export const GAP_MS = 3 * MINUTE
/** Co ile odświeżać z serwera datę ostatniego raportu (łapie też ręczne sprawdzenia i inne karty). */
export const SYNC_MS = 5 * MINUTE
/** Dzierżawa „tej karty”, która prowadzi harmonogram; odnawiana co minutę. */
export const LEASE_MS = 150_000
export const LEASE_KEY = "osint-ig-watch-auto-lock"

export const everyLabel = (hours: number) =>
  EVERY_OPTIONS.find((o) => o.hours === hours)?.label ?? `co ${hours} godz.`

export interface AutoLast {
  /** Kiedy powstał raport (takenAt z serwera). */
  at: string
  change: Change
  /** Pierwszy raport konta: punkt odniesienia, jeszcze bez porównania. */
  first: boolean
  /** Raport do otwarcia: PDF, a gdy go brak, HTML. */
  report?: string
}

export interface AutoEntry {
  username: string
  lists: ListKind[]
  limit: number
  everyHours: number
  enabled: boolean
  addedAt: number
  last?: AutoLast
  /** Ostatnia próba, udana lub nie; od niej liczy się odstęp po błędach. */
  attemptAt?: number
  /** Ile prób z rzędu się nie udało (0 = ostatnia się udała). */
  failures: number
  error?: string
}

export type FailKind = "rate" | "checkpoint" | "session" | "daily" | "account" | "other"

export interface AutoSettings {
  enabled: boolean
  /** Powiadomienia systemowe, o ile przeglądarka albo system na nie pozwala. */
  notify: boolean
  entries: AutoEntry[]
  /** Wstrzymanie całego harmonogramu (limit IG, checkpoint, wygasła sesja, dzienny limit). */
  pausedUntil?: number
  pauseReason?: string
  pauseKind?: FailKind
  /** Stan puli kont w chwili wstrzymania: gdy się zmieni (ponowne połączenie), wznawiamy. */
  pauseKey?: string
  /** Wykryte zmiany, których jeszcze nie oglądano (licznik przy „Zmiany obserwujących”). */
  unseen: number
}

export const defaultSettings = (): AutoSettings => ({ enabled: true, notify: true, entries: [], unseen: 0 })

/* ------------------------------ Odczyt zapisu ------------------------------ */

const USER_RE = /^[a-z0-9._]{1,30}$/
const isList = (v: unknown): v is ListKind => v === "followers" || v === "following"
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const KINDS: FailKind[] = ["rate", "checkpoint", "session", "daily", "account", "other"]

export function cleanUsername(raw: string): string | null {
  let v = String(raw || "").trim()
  const m = v.match(/instagram\.com\/([^/?#]+)/i)
  if (m) v = m[1]
  v = v.replace(/^@+/, "").trim().toLowerCase()
  return USER_RE.test(v) ? v : null
}

function cleanChange(raw: unknown): Change {
  const out: Change = {}
  if (!raw || typeof raw !== "object") return out
  for (const k of ["followers", "following"] as ListKind[]) {
    const v = (raw as Record<string, unknown>)[k] as Record<string, unknown> | undefined
    if (v && isNum(v.added) && isNum(v.removed)) out[k] = { added: Math.max(0, v.added), removed: Math.max(0, v.removed) }
  }
  return out
}

function cleanLast(raw: unknown): AutoLast | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.at !== "string" || !Number.isFinite(Date.parse(r.at))) return undefined
  return {
    at: r.at,
    change: cleanChange(r.change),
    first: r.first === true,
    ...(typeof r.report === "string" && r.report.length <= 200 ? { report: r.report } : {}),
  }
}

export function cleanEntry(raw: unknown): AutoEntry | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  const username = cleanUsername(String(r.username ?? ""))
  if (!username) return null
  const lists = Array.isArray(r.lists) ? [...new Set(r.lists.filter(isList))] : []
  const last = cleanLast(r.last)
  return {
    username,
    lists: lists.length ? lists : ["followers"],
    limit: (LIMIT_OPTIONS as readonly number[]).includes(r.limit as number) ? (r.limit as number) : DEFAULT_LIMIT,
    everyHours: EVERY_OPTIONS.some((o) => o.hours === r.everyHours) ? (r.everyHours as number) : DEFAULT_EVERY_HOURS,
    enabled: r.enabled !== false,
    addedAt: isNum(r.addedAt) ? r.addedAt : 0,
    ...(last ? { last } : {}),
    ...(isNum(r.attemptAt) ? { attemptAt: r.attemptAt } : {}),
    failures: isNum(r.failures) ? Math.max(0, Math.floor(r.failures)) : 0,
    ...(typeof r.error === "string" && r.error ? { error: r.error.slice(0, 300) } : {}),
  }
}

/** Ustawienia z localStorage; uszkodzony albo obcy zapis daje bezpieczne wartości domyślne. */
export function parseSettings(text: string | null | undefined): AutoSettings {
  let raw: unknown
  try {
    raw = text ? JSON.parse(text) : null
  } catch {
    raw = null
  }
  if (!raw || typeof raw !== "object") return defaultSettings()
  const r = raw as Record<string, unknown>
  const seen = new Set<string>()
  const entries: AutoEntry[] = []
  for (const item of Array.isArray(r.entries) ? r.entries : []) {
    const e = cleanEntry(item)
    if (!e || seen.has(e.username)) continue
    seen.add(e.username)
    entries.push(e)
  }
  const paused = isNum(r.pausedUntil) && r.pausedUntil > 0
  return {
    enabled: r.enabled !== false,
    notify: r.notify !== false,
    entries: entries.slice(0, MAX_ENTRIES),
    ...(paused
      ? {
          pausedUntil: r.pausedUntil as number,
          pauseReason: typeof r.pauseReason === "string" ? r.pauseReason.slice(0, 300) : "",
          ...(KINDS.includes(r.pauseKind as FailKind) ? { pauseKind: r.pauseKind as FailKind } : {}),
          ...(typeof r.pauseKey === "string" ? { pauseKey: r.pauseKey.slice(0, 2000) } : {}),
        }
      : {}),
    unseen: isNum(r.unseen) ? Math.max(0, Math.floor(r.unseen)) : 0,
  }
}

/* ------------------------------ Harmonogram ------------------------------ */

const parse = (s?: string) => {
  const t = s ? Date.parse(s) : NaN
  return Number.isFinite(t) ? t : 0
}

/** Ostatnie sprawdzenie konta: późniejsza z dat, raport na serwerze (także ręczny) albo wynik zapisany tutaj. */
export function lastCheckedAt(e: AutoEntry, serverAt?: string): number {
  return Math.max(parse(serverAt), parse(e.last?.at))
}

/** Odstęp po kolejnych nieudanych próbach: 30 min, 1 h, 2 h, 4 h, potem co 8 h. */
export function retryDelay(failures: number): number {
  if (failures <= 0) return 0
  return Math.min(30 * MINUTE * 2 ** (failures - 1), 8 * HOUR)
}

/** Kiedy konto ma być sprawdzone następnym razem. Nowe konto bez raportu: od razu po dodaniu. */
export function nextRunAt(e: AutoEntry, serverAt?: string): number {
  const last = lastCheckedAt(e, serverAt)
  let at = last ? last + e.everyHours * HOUR : e.addedAt
  if (e.failures > 0 && e.attemptAt) at = Math.max(at, e.attemptAt + retryDelay(e.failures))
  return at
}

/** Konto do sprawdzenia teraz (to, które czeka najdłużej) albo null. */
export function pickDue(
  s: AutoSettings,
  serverLast: Record<string, string>,
  now: number,
  busy: (username: string) => boolean = () => false
): AutoEntry | null {
  if (!s.enabled || (s.pausedUntil && now < s.pausedUntil)) return null
  let best: AutoEntry | null = null
  let bestAt = Infinity
  for (const e of s.entries) {
    if (!e.enabled || busy(e.username)) continue
    const at = nextRunAt(e, serverLast[e.username])
    if (at <= now && at < bestAt) {
      best = e
      bestAt = at
    }
  }
  return best
}

/** Najbliższe zaplanowane sprawdzenie, do napisu „Następne: @konto za …”. */
export function upcoming(s: AutoSettings, serverLast: Record<string, string>): { entry: AutoEntry; at: number } | null {
  let out: { entry: AutoEntry; at: number } | null = null
  for (const e of s.entries) {
    if (!e.enabled) continue
    const at = nextRunAt(e, serverLast[e.username])
    if (!out || at < out.at) out = { entry: e, at }
  }
  return out
}

/* ------------------------------ Błędy i wstrzymanie ------------------------------ */

export function classifyCode(code: string | undefined): FailKind {
  switch (code) {
    case "IG_RATE_LIMITED":
      return "rate"
    case "IG_CHECKPOINT":
      return "checkpoint"
    case "IG_SESSION_INVALID":
    case "IG_LOGIN_REQUIRED":
    case "SESSION_MISSING":
      return "session"
    case "DAILY_LIMIT":
      return "daily"
    case "IG_PRIVATE":
    case "IG_NOT_FOUND":
    case "IG_FORBIDDEN":
      return "account"
    default:
      return "other"
  }
}

/**
 * Na ile wstrzymać cały harmonogram po błędzie danego rodzaju. null = nie wstrzymywać,
 * wtedy tylko to konto czeka dłużej (retryDelay). Przy limicie Instagrama co najmniej 6 h:
 * lepiej sprawdzić później niż narazić konto na blokadę.
 */
export function pauseAfter(kind: FailKind, now: Date, retryAfterMs?: number | null): { until: number; reason: string } | null {
  const t = now.getTime()
  switch (kind) {
    case "rate":
      return {
        until: t + Math.max(6 * HOUR, retryAfterMs ?? 0),
        reason: "Instagram ogranicza zapytania. Sprawdzanie ruszy samo po przerwie.",
      }
    case "checkpoint":
      return {
        until: t + 24 * HOUR,
        reason:
          "Instagram prosi o potwierdzenie konta (checkpoint). Otwórz Instagram w przeglądarce, potwierdź, że to Ty, i kliknij „Wznów”.",
      }
    case "session":
      return {
        until: t + 24 * HOUR,
        reason: "Sesja IG wygasła albo jest nieważna. Połącz konto ponownie w „Sesja IG”; sprawdzanie wznowi się samo.",
      }
    case "daily":
      return {
        until: t + msToMidnight(now) + 5 * MINUTE,
        reason: "Wyczerpany dzienny limit operacji na konto. Sprawdzanie ruszy po północy.",
      }
    default:
      return null
  }
}

/* ------------------------------ Opisy ------------------------------ */

export function hasChanges(c: Change): boolean {
  return Object.values(c).some((v) => !!v && (v.added > 0 || v.removed > 0))
}

/** „Obserwujący: +3 / −1 · Obserwowani: +2 / −0” (tylko sprawdzane listy). */
export function describeChange(c: Change): string {
  const parts: string[] = []
  if (c.followers) parts.push(`Obserwujący: +${c.followers.added} / −${c.followers.removed}`)
  if (c.following) parts.push(`Obserwowani: +${c.following.added} / −${c.following.removed}`)
  return parts.join(" · ")
}

const dni = (n: number) => (n === 1 ? "dzień" : "dni")

function span(ms: number): string {
  const min = Math.max(1, Math.round(ms / MINUTE))
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 48) {
    const m = min % 60
    return `${h} godz.${m && h < 10 ? ` ${m} min` : ""}`
  }
  const d = Math.round(h / 24)
  return `${d} ${dni(d)}`
}

/** „za 25 min”, „za 3 godz. 20 min”, „za 3 dni”; ujemne lub zero: „zaraz”. */
export function inWords(ms: number): string {
  return ms <= 30_000 ? "zaraz" : `za ${span(ms)}`
}

/** „przed chwilą”, „25 min temu”, „3 godz. temu”, „2 dni temu”. */
export function agoWords(ms: number): string {
  return ms < MINUTE ? "przed chwilą" : `${span(ms)} temu`
}

/* ------------------------------ Jedna karta prowadzi harmonogram ------------------------------ */

export interface KV {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function readLease(kv: KV): { owner?: string; until?: number } | null {
  try {
    const v = JSON.parse(kv.getItem(LEASE_KEY) || "null")
    return v && typeof v === "object" ? v : null
  } catch {
    return null
  }
}

/**
 * Bierze albo odnawia dzierżawę. Gdy program jest otwarty w kilku kartach, sprawdza tylko jedna,
 * a gdy ją zamkniesz, po najwyżej 2,5 min przejmuje następna. Bez localStorage: działa ta karta.
 */
export function takeLease(kv: KV, owner: string, now: number, ttl = LEASE_MS): boolean {
  const cur = readLease(kv)
  if (cur && cur.owner !== owner && typeof cur.until === "number" && cur.until > now) return false
  try {
    kv.setItem(LEASE_KEY, JSON.stringify({ owner, until: now + ttl }))
  } catch {
    return true
  }
  // Dwie karty mogły zapisać naraz: wygrywa ta, której zapis został.
  const back = readLease(kv)
  return !back || back.owner === owner
}

export function dropLease(kv: KV, owner: string): void {
  if (readLease(kv)?.owner !== owner) return
  try {
    kv.removeItem(LEASE_KEY)
  } catch {
    /* brak dostępu do localStorage: nic do zwolnienia */
  }
}
