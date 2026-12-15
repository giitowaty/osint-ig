/*
 * Automatyczne sprawdzanie obserwujących: stan, zapis w localStorage i wykonywanie sprawdzeń.
 * Reguły harmonogramu są w watch-auto-core.ts; tu jest to, co dotyka programu (sesja, zadania,
 * powiadomienia). Działa, gdy program jest otwarty: sesja IG jest tylko w przeglądarce.
 */

import { useSyncExternalStore } from "react"
import { toast } from "sonner"

import { AppError } from "./api"
import { systemNotify } from "./notify"
import { jitter } from "./pace"
import { getState, log, navigate } from "./store"
import { checkFollowers, checksInFlight, fetchWatch, isChecking, type ListDiff, type ListKind } from "./watch"
import {
  cleanUsername,
  describeChange,
  DEFAULT_EVERY_HOURS,
  DEFAULT_LIMIT,
  dropLease,
  GAP_MS,
  hasChanges,
  inWords,
  MAX_ENTRIES,
  parseSettings,
  pauseAfter,
  pickDue,
  classifyCode,
  retryDelay,
  SYNC_MS,
  takeLease,
  type AutoEntry,
  type AutoSettings,
  type KV,
} from "./watch-auto-core"

export const AUTO_KEY = "osint-ig-watch-auto"

/** Ostatnio wykryte zmiany (z listami osób), do pokazania w widoku po kliknięciu powiadomienia. */
export interface FoundChange {
  username: string
  at: string
  diff: Partial<Record<ListKind, ListDiff | null>>
  html?: string
  pdf?: string
}

interface Runtime {
  /** Konto sprawdzane właśnie przez harmonogram. */
  running: string | null
  /** Czy to ta karta prowadzi harmonogram (gdy program jest otwarty w kilku). */
  leader: boolean
  /** Najwcześniej kiedy wolno zacząć następne automatyczne sprawdzenie. */
  nextSlotAt: number
  syncedAt: number
  /** Konto → data ostatniego raportu na serwerze (także z ręcznych sprawdzeń). */
  serverLast: Record<string, string>
  found: FoundChange | null
  /** Konto do zaznaczenia w widoku po kliknięciu powiadomienia. */
  focus: string | null
}

export type AutoView = AutoSettings & Runtime

const kv: KV = {
  getItem: (k) => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  setItem: (k, v) => localStorage.setItem(k, v),
  removeItem: (k) => localStorage.removeItem(k),
}

let settings: AutoSettings = parseSettings(kv.getItem(AUTO_KEY))
let runtime: Runtime = { running: null, leader: false, nextSlotAt: 0, syncedAt: 0, serverLast: {}, found: null, focus: null }
let snapshot: AutoView = { ...settings, ...runtime }
const listeners = new Set<() => void>()

function emit() {
  snapshot = { ...settings, ...runtime }
  for (const l of listeners) l()
}

function save() {
  try {
    kv.setItem(AUTO_KEY, JSON.stringify(settings))
  } catch {
    /* brak miejsca albo zablokowany localStorage: ustawienia zostają do zamknięcia karty */
  }
}

function patchSettings(p: Partial<AutoSettings> | ((s: AutoSettings) => Partial<AutoSettings>)) {
  settings = { ...settings, ...(typeof p === "function" ? p(settings) : p) }
  save()
  emit()
}

function patchRuntime(p: Partial<Runtime>) {
  runtime = { ...runtime, ...p }
  emit()
}

function patchEntry(username: string, p: Partial<AutoEntry> | ((e: AutoEntry) => Partial<AutoEntry>)) {
  patchSettings((s) => ({
    entries: s.entries.map((e) => (e.username === username ? { ...e, ...(typeof p === "function" ? p(e) : p) } : e)),
  }))
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Stan harmonogramu w komponentach. Selektor ma zwracać wartości ze stanu, a nie nowe obiekty. */
export function useAuto<T>(selector: (s: AutoView) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(snapshot),
    () => selector(snapshot)
  )
}
export const getAuto = () => snapshot

/** Zmiana ustawień w innej karcie programu. */
export function reloadAutoFromStorage() {
  settings = parseSettings(kv.getItem(AUTO_KEY))
  emit()
}

/* ------------------------------ Ustawienia ------------------------------ */

/** Dodaje konto do harmonogramu (albo zmienia ustawienia istniejącego). Zwraca błąd do pokazania albo null. */
export function addAutoEntry(input: { username: string; lists: ListKind[]; limit?: number; everyHours?: number }): string | null {
  const username = cleanUsername(input.username)
  if (!username) return "Niepoprawna nazwa konta."
  if (!input.lists.length) return "Zaznacz co najmniej jedną listę."
  const exists = settings.entries.some((e) => e.username === username)
  if (!exists && settings.entries.length >= MAX_ENTRIES)
    return `Najwyżej ${MAX_ENTRIES} kont w automatycznym sprawdzaniu: każde to kilkadziesiąt zapytań do Instagrama.`
  const fields = {
    lists: [...new Set(input.lists)],
    limit: input.limit ?? DEFAULT_LIMIT,
    everyHours: input.everyHours ?? DEFAULT_EVERY_HOURS,
    enabled: true,
  }
  patchSettings((s) => ({
    entries: exists
      ? s.entries.map((e) => (e.username === username ? { ...e, ...fields } : e))
      : [...s.entries, { username, ...fields, addedAt: Date.now(), failures: 0 }],
  }))
  log("info", "app", `Automatyczne sprawdzanie: @${username} ${exists ? "zaktualizowane" : "dodane"}.`)
  return null
}

export function setAutoEntryEnabled(username: string, enabled: boolean) {
  patchEntry(username, { enabled })
}

export function removeAutoEntry(username: string) {
  patchSettings((s) => ({ entries: s.entries.filter((e) => e.username !== username) }))
}

export function setAutoEnabled(enabled: boolean) {
  patchSettings({ enabled })
  if (!enabled) releaseAutoLease()
}

export function setAutoNotify(notify: boolean) {
  patchSettings({ notify })
}

/** Zdejmuje wstrzymanie i zeruje odstępy po błędach: zaległe konta zostaną sprawdzone od razu. */
export function resumeAuto() {
  patchSettings((s) => ({
    pausedUntil: undefined,
    pauseReason: undefined,
    pauseKind: undefined,
    pauseKey: undefined,
    entries: s.entries.map((e) => ({ ...e, failures: 0, error: undefined })),
  }))
  patchRuntime({ nextSlotAt: 0 })
}

export function markAutoSeen() {
  if (settings.unseen) patchSettings({ unseen: 0 })
}

export function clearAutoFocus() {
  if (runtime.focus) patchRuntime({ focus: null })
}

export function dismissFound() {
  patchRuntime({ found: null })
}

function openFound(username: string) {
  patchRuntime({ focus: username })
  navigate("watch")
}

/* ------------------------------ Wykonywanie ------------------------------ */

const OWNER = (() => {
  try {
    return crypto.randomUUID()
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
})()

export function releaseAutoLease() {
  dropLease(kv, OWNER)
  if (runtime.leader) patchRuntime({ leader: false })
}

/** Odświeża z serwera datę ostatniego raportu każdego konta. false = serwer nie odpowiada. */
export async function syncAutoFromServer(force = false): Promise<boolean> {
  if (!force && Date.now() - runtime.syncedAt < SYNC_MS) return true
  try {
    const d = await fetchWatch()
    patchRuntime({ syncedAt: Date.now(), serverLast: Object.fromEntries(d.watched.map((w) => [w.username, w.last.takenAt])) })
    return true
  } catch {
    return false
  }
}

const hasSession = () => getState().sessions.some((e) => !!e.cookie)
/** Odcisk puli kont: zmienia się po ponownym połączeniu albo weryfikacji konta. */
const sessionsKey = () =>
  getState()
    .sessions.filter((e) => e.cookie)
    .map((e) => `${e.id}:${e.verifiedAt ?? 0}:${e.cookie.length}`)
    .join(",")

function errorBody(e: unknown) {
  if (e instanceof AppError) return e.body
  const cause = (e as { cause?: unknown } | null)?.cause
  return cause instanceof AppError ? cause.body : undefined
}

/**
 * Jeden krok harmonogramu (co minutę): czy ta karta prowadzi, czy jest sesja, czy coś czeka.
 * Sprawdza najwyżej jedno konto naraz, z kilkuminutową przerwą między kontami.
 */
export async function autoTick(): Promise<void> {
  if (runtime.running) return
  const now = Date.now()
  if (!settings.enabled || !settings.entries.some((e) => e.enabled)) {
    if (runtime.leader) releaseAutoLease()
    return
  }
  const leader = takeLease(kv, OWNER, now)
  if (leader !== runtime.leader) patchRuntime({ leader })
  if (!leader) return
  // Wstrzymanie z powodu sesji kończy się samo, gdy konto zostanie połączone na nowo.
  if (settings.pausedUntil && settings.pauseKind === "session" && hasSession() && settings.pauseKey !== sessionsKey()) {
    log("info", "app", "Automatyczne sprawdzanie: sesja zmieniona, wznawiam.")
    resumeAuto()
  }
  if (settings.pausedUntil && now >= settings.pausedUntil) patchSettings({ pausedUntil: undefined, pauseReason: undefined, pauseKind: undefined, pauseKey: undefined })
  if (!(await syncAutoFromServer())) return
  if (!hasSession() || checksInFlight() > 0 || now < runtime.nextSlotAt) return
  if (getState().health.info?.cooldown?.active) return
  const due = pickDue(settings, runtime.serverLast, now, isChecking)
  if (due) await runAutoCheck(due.username)
}

/** Sprawdza jedno konto z harmonogramu (automatycznie albo po kliknięciu „Sprawdź teraz”). */
export async function runAutoCheck(username: string): Promise<void> {
  const entry = settings.entries.find((e) => e.username === username)
  if (!entry || runtime.running || isChecking(username)) return
  patchRuntime({ running: username })
  const startedAt = Date.now()
  try {
    const r = await checkFollowers(username, entry.lists, entry.limit)
    const first = !r.previous
    const changed = !first && hasChanges(r.change)
    patchEntry(username, {
      last: { at: r.takenAt, change: r.change, first, report: r.report.pdf || r.report.html },
      failures: 0,
      error: undefined,
      attemptAt: startedAt,
    })
    patchRuntime({ serverLast: { ...runtime.serverLast, [username]: r.takenAt } })
    if (!changed) {
      log("info", "app", `Automatyczne sprawdzanie @${username}: ${first ? "pierwszy raport (punkt odniesienia)" : "bez zmian"}.`)
      return
    }
    const summary = describeChange(r.change)
    patchSettings((s) => ({ unseen: s.unseen + 1 }))
    patchRuntime({
      found: {
        username,
        at: r.takenAt,
        diff: Object.fromEntries(entry.lists.map((k) => [k, r.diff[k]])),
        html: r.report.html,
        pdf: r.report.pdf,
      },
    })
    log("ok", "app", `Automatyczne sprawdzanie @${username}: ${summary}.`)
    toast(`@${username}: zmiany w obserwujących`, {
      description: summary,
      action: { label: "Pokaż", onClick: () => openFound(username) },
    })
    if (settings.notify)
      systemNotify(`OSINT-IG · @${username}`, `${summary}. Kliknij, żeby zobaczyć, kto to.`, {
        tag: `osint-watch-${username}`,
        onClick: () => openFound(username),
      })
  } catch (e) {
    const body = errorBody(e)
    const message = e instanceof Error ? e.message : String(e)
    const failures = entry.failures + 1
    patchEntry(username, { failures, error: message, attemptAt: startedAt })
    const pause = pauseAfter(classifyCode(body?.code), new Date(), body?.retryAfterMs)
    if (!pause) {
      log("warn", "app", `Automatyczne sprawdzanie @${username} nie wyszło: ${message}. Ponowię ${inWords(retryDelay(failures))}.`)
      return
    }
    patchSettings({ pausedUntil: pause.until, pauseReason: pause.reason, pauseKind: classifyCode(body?.code), pauseKey: sessionsKey() })
    log("warn", "app", `Automatyczne sprawdzanie wstrzymane: ${pause.reason}`)
    toast.warning("Automatyczne sprawdzanie wstrzymane", { description: pause.reason })
    if (settings.notify)
      systemNotify("OSINT-IG · sprawdzanie wstrzymane", pause.reason, { tag: "osint-watch-paused", onClick: () => navigate("watch") })
  } finally {
    patchRuntime({ running: null, nextSlotAt: Date.now() + jitter(GAP_MS) })
  }
}
