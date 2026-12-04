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
  people: { actor: string; action: EmuItem["action"]; others: number; isUsername: boolean }[]
}

export function groupByReel(items: EmuItem[]): EmuReel[] {
  const map = new Map<string, EmuReel>()
  for (const it of items) {
    let r = map.get(it.reelKey)
    if (!r) map.set(it.reelKey, (r = { reelKey: it.reelKey, owner: it.owner, caption: it.caption, link: it.link, shot: it.shot, seenAt: it.seenAt, people: [] }))
    if (it.link && !r.link) r.link = it.link
    r.people.push({ actor: it.actor, action: it.action, others: it.others, isUsername: it.isUsername })
  }
  return [...map.values()].sort((a, b) => b.seenAt.localeCompare(a.seenAt))
}

export interface EmuFriend {
  actor: string
  isUsername: boolean
  entries: EmuItem[]
}

export function groupByFriend(items: EmuItem[]): EmuFriend[] {
  const map = new Map<string, EmuFriend>()
  for (const it of items) {
    const k = it.actor.toLowerCase()
    let f = map.get(k)
    if (!f) map.set(k, (f = { actor: it.actor, isUsername: it.isUsername, entries: [] }))
    f.entries.push(it)
  }
  for (const f of map.values()) f.entries.sort((a, b) => b.seenAt.localeCompare(a.seenAt))
  return [...map.values()].sort((a, b) => b.entries.length - a.entries.length || a.actor.localeCompare(b.actor))
}

export function itemsCsv(items: EmuItem[]): string {
  return csv([
    ["znajomy", "akcja", "i_inni", "autor_rolki", "link_do_rolki", "opis", "zobaczono", "tekst_z_ekranu"],
    ...items.map((i) => [i.actor, i.action, i.others || "", i.owner, i.link, i.caption, i.seenAt, i.sourceText]),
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
