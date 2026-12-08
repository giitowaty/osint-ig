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
  readComments: boolean
  commentPages: number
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

export interface EmuComment {
  username: string
  text: string
  /** Czas komentarza: dokładny (API) albo przybliżony z „2 godz.” na ekranie. */
  at: string | null
  approx: boolean
  source: "ekran" | "API"
  firstSeenAt: string
}

export type EmuComments = Record<string, EmuComment[]>

export const fetchComments = () => emuGet<{ comments: EmuComments }>("/api/emu/comments").then((r) => r.comments)

export interface EmuOptions {
  serial: string
  max: number
  openTab: boolean
  copyLinks: boolean
  readComments: boolean
  commentPages: number
  minWait: number
  maxWait: number
}

export function startRun(o: EmuOptions) {
  const q = new URLSearchParams({
    serial: o.serial, max: String(o.max), openTab: o.openTab ? "1" : "0", copyLinks: o.copyLinks ? "1" : "0",
    readComments: o.readComments ? "1" : "0", commentPages: String(o.commentPages),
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

/* ------------------------- Aktywność: polubienia + komentarze ------------------------- */

export interface EmuActivity {
  key: string
  reelKey: string
  owner: string
  link: string
  caption: string
  shot: string
  /** Nick (gdy rozpoznany) i nazwa, pod którą IG pokazał osobę. */
  username: string
  label: string
  names: string[]
  actions: { action: EmuItem["action"]; seenAt: string; likedAfter: string | null; sightings: number }[]
  comments: EmuComment[]
  /** Czas do sortowania: najnowsze z (zauważenie akcji, komentarz). */
  time: string
}

/** Jeden wiersz = jedna osoba × jedna rolka: co zrobiła, kiedy, i jakie komentarze zostawiła. */
export function activityRows(items: EmuItem[], comments: EmuComments): EmuActivity[] {
  const map = new Map<string, EmuActivity>()
  const reelInfo = new Map<string, EmuItem>()
  for (const it of items) {
    const prev = reelInfo.get(it.reelKey)
    if (!prev || (!prev.link && it.link)) reelInfo.set(it.reelKey, it)
  }
  const row = (reelKey: string, person: string, label: string, username: string) => {
    const k = `${reelKey}|${person}`
    let r = map.get(k)
    if (!r) {
      const info = reelInfo.get(reelKey)
      map.set(k, (r = { key: k, reelKey, owner: info?.owner ?? "", link: info?.link ?? "", caption: info?.caption ?? "", shot: info?.shot ?? "",
        username, label, names: [], actions: [], comments: [], time: "" }))
    }
    return r
  }
  for (const it of items) {
    const r = row(it.reelKey, personKey(it), personLabel(it), it.username || "")
    if (!r.names.includes(it.actor)) r.names.push(it.actor)
    r.actions.push({ action: it.action, seenAt: it.seenAt, likedAfter: it.likedAfter ?? null, sightings: it.sightings ?? 1 })
  }
  for (const [reelKey, list] of Object.entries(comments)) {
    if (!reelInfo.has(reelKey)) continue
    for (const c of list) {
      const r = row(reelKey, c.username, `@${c.username}`, c.username)
      r.comments.push(c)
    }
  }
  for (const r of map.values()) {
    r.comments.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""))
    const times = [...r.actions.map((a) => a.seenAt), ...r.comments.map((c) => c.at ?? c.firstSeenAt)]
    r.time = times.sort().at(-1) ?? ""
  }
  return [...map.values()].sort((a, b) => b.time.localeCompare(a.time))
}

export function activityCsv(rows: EmuActivity[]): string {
  const out: unknown[][] = [["czas", "znajomy_nick", "nazwa_na_ekranie", "autor_rolki", "link_do_rolki", "akcje", "polubione_miedzy_od", "polubione_miedzy_do",
    "komentarz_czas", "komentarz_czas_dokladny", "komentarz_tresc", "opis_rolki"]]
  for (const r of rows) {
    const like = r.actions.find((a) => a.action === "polubił") ?? r.actions[0]
    const acts = [...new Set([...r.actions.map((a) => a.action), ...(r.comments.length ? ["skomentował"] : [])])].join("+")
    const base = [r.username, r.names.join(" / "), r.owner, r.link, acts, like?.likedAfter ?? "", like?.seenAt ?? ""]
    if (!r.comments.length) out.push([r.time, ...base, "", "", "", r.caption])
    for (const c of r.comments) out.push([r.time, ...base, c.at ?? "", c.approx ? "nie (z ekranu)" : "tak", c.text, r.caption])
  }
  return csv(out)
}

/** Komentarze znajomych z sesji IG (dokładny czas) dla rolek z linkiem. */
export async function fetchCommentsFromSession(items: EmuItem[], pages = 5): Promise<number> {
  const cookie = getState().session.cookie
  if (!cookie) {
    log("warn", "app", "Pobieranie komentarzy wymaga sesji IG (zakładka Sesja IG).")
    return 0
  }
  const reels = groupByReel(items).filter((r) => r.link)
  let added = 0
  for (let i = 0; i < reels.length; i++) {
    const r = reels[i]
    const { id, signal } = startJob("reels", `Komentarze rolki @${r.owner}`, r.owner)
    try {
      const res = await streamJob<{ friends: number; added: number; total: number }>(
        `/api/emu/comments/fetch?reelKey=${encodeURIComponent(r.reelKey)}&pages=${pages}`,
        { signal, session: cookie, onEvent: (ev) => jobEvent(id, ev), onStart: (s) => setJobTrace(id, s.traceId) }
      )
      added += res.added
      finishJob(id, "ok")
    } catch (e) {
      const body = e instanceof AppError ? e.body : { code: "CLIENT_ERROR", message: String(e), hint: null }
      finishJob(id, body.code === "CANCELLED" ? "cancelled" : "error", body.code === "CANCELLED" ? undefined : body)
      if (["IG_RATE_LIMITED", "IG_CHECKPOINT", "IG_SESSION_INVALID"].includes(body.code)) break
    }
    if (i < reels.length - 1) await new Promise((res) => setTimeout(res, 2500 + Math.random() * 3500))
  }
  log(added ? "ok" : "info", "app", `Komentarze znajomych: ${added} nowych z ${reels.length} rolek.`)
  return added
}

/* ---------------------------------- Baza znajomych ---------------------------------- */

export const fetchPeople = () => emuGet<{ people: Record<string, string> }>("/api/emu/directory/people").then((r) => r.people)

export interface PersonSummary {
  key: string
  username: string
  fullName: string
  names: string[]
  likes: number
  shares: number
  comments: number
  /** Liczba różnych rolek, przy których pojawiła się osoba. */
  reels: number
  /** Autorzy rolek, z którymi wchodzi w interakcje: najczęstsi pierwsi. */
  authors: { owner: string; n: number }[]
  first: string
  last: string
  rows: EmuActivity[]
  /** Osoba tylko ze słownika obserwowanych, bez zebranej aktywności. */
  empty: boolean
}

/** Grupuje aktywność po osobie; opcjonalnie dokłada obserwowanych bez aktywności. */
export function buildPeople(rows: EmuActivity[], directory: Record<string, string> = {}, includeEmpty = false): PersonSummary[] {
  const map = new Map<string, PersonSummary>()
  for (const r of rows) {
    const key = r.username || `?${r.label}`
    let p = map.get(key)
    if (!p) {
      map.set(key, (p = { key, username: r.username, fullName: r.username ? directory[r.username] ?? "" : "", names: [], likes: 0, shares: 0,
        comments: 0, reels: 0, authors: [], first: r.time, last: r.time, rows: [], empty: false }))
    }
    p.rows.push(r)
    for (const n of r.names) if (!p.names.includes(n)) p.names.push(n)
    if (r.actions.some((a) => a.action === "polubił")) p.likes++
    if (r.actions.some((a) => a.action === "udostępnił")) p.shares++
    p.comments += r.comments.length
    const times = [...r.actions.map((a) => a.seenAt), ...r.comments.map((c) => c.at ?? c.firstSeenAt), r.time].filter(Boolean).sort()
    if (times[0] < p.first) p.first = times[0]
    if (times.at(-1)! > p.last) p.last = times.at(-1)!
  }
  for (const p of map.values()) {
    p.reels = new Set(p.rows.map((r) => r.reelKey)).size
    const a = new Map<string, number>()
    for (const r of p.rows) if (r.owner) a.set(r.owner, (a.get(r.owner) ?? 0) + 1)
    p.authors = [...a.entries()].map(([owner, n]) => ({ owner, n })).sort((x, y) => y.n - x.n)
    p.rows.sort((x, y) => y.time.localeCompare(x.time))
  }
  if (includeEmpty) {
    for (const [u, fullName] of Object.entries(directory)) {
      if (map.has(u)) continue
      map.set(u, { key: u, username: u, fullName, names: [], likes: 0, shares: 0, comments: 0, reels: 0, authors: [], first: "", last: "", rows: [], empty: true })
    }
  }
  return [...map.values()]
}

/* Wybór osoby przy przejściu do „Bazy znajomych” z innej zakładki. */
let pendingPerson: string | null = null
export function takePendingPerson() {
  const p = pendingPerson
  pendingPerson = null
  return p
}
export function setPendingPerson(key: string) {
  pendingPerson = key
}
