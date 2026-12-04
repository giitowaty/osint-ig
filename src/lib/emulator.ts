/* Klient modułu „Emulator · rolki znajomych” (backend: api/android.js, /api/emu/*). */

import { AppError, streamJob } from "./api"
import { csv } from "./exporters"
import { apiBase } from "./runtime"
import { finishJob, getState, jobEvent, log, setJobTrace, startJob } from "./store"
import type { UserReels } from "./types"

export interface EmuDevice {
  serial: string
  state: string
  model: string
  emulator: boolean
}

export interface EmuLogLine {
  at: string
  level: "info" | "ok" | "warn" | "error"
  msg: string
}

export interface EmuRun {
  running: boolean
  phase: string
  serial: string
  startedAt: string | null
  scanned: number
  withFriends: number
  found: number
  stopReason: string
  error: string
  log: EmuLogLine[]
  total: number
  dataDir: string
}

export interface EmuStatus {
  ok: true
  adb: { ok: boolean; path: string; version?: string; error?: string }
  devices: EmuDevice[]
  deviceError: string
  avds?: string[]
  run: EmuRun
}

export interface EmuItem {
  id: string
  reelKey: string
  shot: string
  seenAt: string
  lastSeenAt: string
  device: string
  actor: string
  isUsername: boolean
  action: "polubił" | "udostępnił" | "skomentował" | "wysłał" | "inne"
  others: number
  sourceText: string
  owner: string
  caption: string
  link: string
  linkSource: string
  /** Nick ustalony ze słownika imion (pusty, gdy nie rozpoznano). */
  username?: string
  resolveMethod?: string
  candidates?: string[]
  /** Koniec poprzedniego przeglądu: polubienie nastąpiło między likedAfter a seenAt. */
  likedAfter?: string | null
  sightings?: number
}

/** Klucz osoby: rozpoznany nick, a gdy go brak — nazwa z ekranu. */
export const personKey = (i: Pick<EmuItem, "username" | "actor">) => (i.username || i.actor).toLowerCase()
export const personLabel = (i: Pick<EmuItem, "username" | "actor">) => (i.username ? `@${i.username}` : i.actor)

export interface EmuScheduleConfig {
  enabled: boolean
  everyMinutes: number
  fromHour: number
  toHour: number
  serial: string
  avd: string
  closeAfter: boolean
  max: number
  minWait: number
  maxWait: number
  openTab: boolean
  copyLinks: boolean
  dailyMaxReels: number
}

export interface EmuScheduleRun {
  startedAt: string
  endedAt?: string
  reason: string
  scanned: number
  found: number
  withFriends: number
  stopReason: string
  error: string
  device: string
  launchedEmulator: boolean
}

export interface EmuSchedule {
  config: EmuScheduleConfig
  nextAt: string | null
  phase: string
  day: string
  todayScanned: number
  history: EmuScheduleRun[]
  busy: boolean
  inWindow: boolean
}

export interface EmuDirectory {
  count: number
  aliases: Record<string, string>
  source: string
  updatedAt: string | null
}

export const fetchSchedule = () => emuGet<{ schedule: EmuSchedule }>("/api/emu/schedule").then((r) => r.schedule)
export function saveSchedule(c: Partial<EmuScheduleConfig>) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(c)) q.set(k, typeof v === "boolean" ? (v ? "1" : "0") : String(v))
  return emuGet<{ schedule: EmuSchedule }>(`/api/emu/schedule/save?${q}`).then((r) => r.schedule)
}
export const runScheduleNow = () => emuGet<{ schedule: EmuSchedule }>("/api/emu/schedule/run").then((r) => r.schedule)

export const fetchDirectory = () => emuGet<{ directory: EmuDirectory }>("/api/emu/directory").then((r) => r.directory)
export const setAlias = (name: string, username: string) =>
  emuGet<{ resolved: number }>(`/api/emu/directory/alias?name=${encodeURIComponent(name)}&username=${encodeURIComponent(username)}`)
export const clearDirectory = () => emuGet("/api/emu/directory/clear")

/** Pobiera obserwowanych konta sesji z imionami i buduje słownik (zadanie widoczne w panelu aktywności). */
export async function buildDirectoryFromSession(): Promise<{ count: number; resolved: number } | null> {
  const { session } = getState()
  if (!session.cookie || !session.account) {
    log("warn", "app", "Najpierw połącz i zweryfikuj sesję IG (zakładka Sesja IG).")
    return null
  }
  const { id, signal } = startJob("list", `Słownik imion: obserwowani @${session.account}`, session.account)
  try {
    const r = await streamJob<{ count: number; resolved: number; fetched: number; truncated: boolean }>(
      `/api/emu/directory/fetch?username=${encodeURIComponent(session.account)}&limit=2000`,
      { signal, session: session.cookie, onEvent: (ev) => jobEvent(id, ev), onStart: (s) => setJobTrace(id, s.traceId) }
    )
    log("ok", "app", `Słownik imion: ${r.count} osób${r.truncated ? " (limit 2000)" : ""}; rozpoznano nick w ${r.resolved} wpisach.`, { jobId: id })
    finishJob(id, "ok")
    return r
  } catch (e) {
    const body = e instanceof AppError ? e.body : { code: "CLIENT_ERROR", message: String(e), hint: null }
    finishJob(id, body.code === "CANCELLED" ? "cancelled" : "error", body.code === "CANCELLED" ? undefined : body)
    return null
  }
}

export interface EmuDiagnosis {
  ok: true
  owner: string
  caption: string
  social: { actor: string; action: string; others: number; sourceText: string }[]
  end: boolean
  igForeground: boolean
  nodes: { text: string; desc: string; id: string }[]
}

export async function emuGet<T>(path: string): Promise<T> {
  const base = await apiBase()
  const res = await fetch(`${base}${path}`)
  const j = await res.json().catch(() => null)
  if (!res.ok || !j?.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`)
  return j as T
}

export interface EmuOptions {
  serial: string
  max: number
  openTab: boolean
  copyLinks: boolean
  minWait: number
  maxWait: number
}

export function startRun(o: EmuOptions) {
  const q = new URLSearchParams({
    serial: o.serial, max: String(o.max), openTab: o.openTab ? "1" : "0", copyLinks: o.copyLinks ? "1" : "0",
    minWait: String(o.minWait), maxWait: String(o.maxWait),
  })
  return emuGet<{ run: EmuRun }>(`/api/emu/start?${q}`)
}

export const stopRun = () => emuGet<{ run: EmuRun }>("/api/emu/stop")
export const fetchItems = () => emuGet<{ items: EmuItem[] }>("/api/emu/results").then((r) => r.items)
export const clearItems = () => emuGet("/api/emu/clear")
export const diagnose = (serial: string) => emuGet<EmuDiagnosis>(`/api/emu/diagnose?serial=${encodeURIComponent(serial)}`)
export const launchAvd = (avd: string) => emuGet(`/api/emu/launch?avd=${encodeURIComponent(avd)}`)
export const setLink = (reelKey: string, link: string) =>
  emuGet(`/api/emu/link?reelKey=${encodeURIComponent(reelKey)}&link=${encodeURIComponent(link)}`)

/* ------------------------------- Grupowanie -------------------------------- */

export interface EmuReel {
  reelKey: string
  owner: string
  caption: string
  link: string
  shot: string
  seenAt: string
  people: { actor: string; username?: string; action: EmuItem["action"]; others: number; isUsername: boolean }[]
}

export function groupByReel(items: EmuItem[]): EmuReel[] {
  const map = new Map<string, EmuReel>()
  for (const it of items) {
    let r = map.get(it.reelKey)
    if (!r) map.set(it.reelKey, (r = { reelKey: it.reelKey, owner: it.owner, caption: it.caption, link: it.link, shot: it.shot, seenAt: it.seenAt, people: [] }))
    if (it.link && !r.link) r.link = it.link
    r.people.push({ actor: it.actor, username: it.username, action: it.action, others: it.others, isUsername: it.isUsername })
  }
  return [...map.values()].sort((a, b) => b.seenAt.localeCompare(a.seenAt))
}

export interface EmuFriend {
  key: string
  label: string
  /** Rozpoznany nick (link do profilu). */
  username: string
  /** Wszystkie nazwy, pod którymi IG pokazał tę osobę. */
  names: string[]
  entries: EmuItem[]
}

export function groupByFriend(items: EmuItem[]): EmuFriend[] {
  const map = new Map<string, EmuFriend>()
  for (const it of items) {
    const k = personKey(it)
    let f = map.get(k)
    if (!f) map.set(k, (f = { key: k, label: personLabel(it), username: it.username || "", names: [], entries: [] }))
    if (!f.names.includes(it.actor)) f.names.push(it.actor)
    f.entries.push(it)
  }
  for (const f of map.values()) f.entries.sort((a, b) => b.seenAt.localeCompare(a.seenAt))
  return [...map.values()].sort((a, b) => b.entries.length - a.entries.length || a.label.localeCompare(b.label))
}

export function itemsCsv(items: EmuItem[]): string {
  return csv([
    ["znajomy_nick", "nazwa_na_ekranie", "rozpoznanie", "akcja", "i_inni", "autor_rolki", "link_do_rolki", "opis", "polubione_po", "zobaczono_pierwszy_raz", "zobaczono_ostatnio", "ile_razy", "tekst_z_ekranu"],
    ...items.map((i) => [i.username ?? "", i.actor, i.resolveMethod ?? "", i.action, i.others || "", i.owner, i.link, i.caption, i.likedAfter ?? "", i.seenAt, i.lastSeenAt, i.sightings ?? 1, i.sourceText]),
  ])
}

/* -------------------- Uzupełnianie linków przez sesję IG -------------------- */

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60)

/**
 * Dla rolek bez linku: pobiera ostatnie rolki autora (sesja IG) i dopasowuje po opisie.
 * Zwraca liczbę uzupełnionych rolek.
 */
export async function fillMissingLinks(items: EmuItem[]): Promise<number> {
  const cookie = getState().session.cookie
  if (!cookie) {
    log("warn", "app", "Uzupełnianie linków wymaga sesji IG (zakładka Sesja IG).")
    return 0
  }
  const missing = groupByReel(items).filter((r) => !r.link && /^[a-z0-9._]{1,30}$/.test(r.owner))
  const owners = [...new Set(missing.map((r) => r.owner))]
  let filled = 0
  for (const owner of owners) {
    const { id, signal } = startJob("reels", `Linki rolek @${owner}`, owner)
    try {
      const data = await streamJob<UserReels>(`/api/reels/user?username=${encodeURIComponent(owner)}&limit=30`, {
        signal, session: cookie, onEvent: (ev) => jobEvent(id, ev), onStart: (s) => setJobTrace(id, s.traceId),
      })
      for (const r of missing.filter((m) => m.owner === owner)) {
        const want = norm(r.caption)
        const hit = data.reels.find((x) => want && norm(x.caption) && (norm(x.caption).startsWith(want.slice(0, 30)) || want.startsWith(norm(x.caption).slice(0, 30))))
          ?? (data.reels.length === 1 ? data.reels[0] : undefined)
        if (hit?.url) {
          await setLink(r.reelKey, hit.url)
          filled++
        }
      }
      finishJob(id, "ok")
    } catch (e) {
      finishJob(id, "error", e instanceof AppError ? e.body : { code: "CLIENT_ERROR", message: String(e), hint: null })
    }
    await new Promise((r) => setTimeout(r, 2000 + Math.random() * 3000))
  }
  log(filled ? "ok" : "warn", "app", `Uzupełniono linki: ${filled} z ${missing.length} rolek.`)
  return filled
}
