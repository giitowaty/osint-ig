/* ----------------------------------------------------------------------------
 * Moduł „Polubienia rolek”: kto z moich znajomych polubił jaką rolkę.
 *
 * Źródła rolek: wklejone linki albo ostatnie rolki wskazanych profili.
 * Dla każdej rolki backend pobiera listę polubień (/api/reels/likers); tutaj
 * krzyżujemy ją z listą „znajomych” (obserwowani przez konto sesji, wklejona
 * lista albo profile z sesji badawczej). Dodatkowo IG sam wskazuje w danych
 * rolki obserwowane konta, które ją polubiły (top_likers) — też je liczymy.
 *
 * Wyniki są zapisywane lokalnie (IndexedDB), bez ciasteczek.
 * -------------------------------------------------------------------------- */

import { useSyncExternalStore } from "react"

import { AppError, streamJob } from "./api"
import { csv } from "./exporters"
import { kvGet, kvSet } from "./persist"
import { finishJob, getState, jobEvent, log, setJobTrace, startJob, cancelJob } from "./store"
import type { ApiErrorBody, FriendList, Reel, ReelLikersResult, UserReels } from "./types"

export interface ReelRecord {
  reel: Reel
  /** Wszystkie pobrane polubienia (nazwy kont, małe litery). */
  likers: string[]
  likerCount: number
  truncated: boolean
  /** Skąd rolka trafiła do analizy: „link” albo „@profil”. */
  source: string
  checkedAt: number
}

export interface FriendsList {
  users: string[]
  source: string
  updatedAt: number
}

export interface ReelRun {
  running: boolean
  current?: string
  done: number
  total: number
  waitingUntil?: number
  failed: { ref: string; message: string }[]
  stopReason?: string
}

export interface ReelsState {
  records: Record<string, ReelRecord>
  /** Kolejność rolek: najnowiej sprawdzone na początku. */
  order: string[]
  friends: FriendsList | null
  run: ReelRun
  hydrated: boolean
}

const KEY = "reel-likes-v1"
const USER = /^[a-z0-9._]{1,30}$/

let state: ReelsState = {
  records: {},
  order: [],
  friends: null,
  run: { running: false, done: 0, total: 0, failed: [] },
  hydrated: false,
}
const listeners = new Set<() => void>()

export function getReels() {
  return state
}

function set(patch: Partial<ReelsState> | ((s: ReelsState) => Partial<ReelsState>)) {
  const next = typeof patch === "function" ? patch(state) : patch
  const persistable = "records" in next || "order" in next || "friends" in next
  state = { ...state, ...next }
  for (const l of listeners) l()
  if (persistable && state.hydrated) schedule()
}

export function useReels<T>(selector: (s: ReelsState) => T): T {
  const sub = (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }
  return useSyncExternalStore(sub, () => selector(state), () => selector(state))
}

/* ------------------------------ Zapis lokalny ------------------------------ */

let timer: ReturnType<typeof setTimeout> | undefined
function schedule() {
  if (timer) return
  timer = setTimeout(() => {
    timer = undefined
    const { records, order, friends } = state
    kvSet(KEY, { records, order, friends, savedAt: Date.now() }).catch((e) =>
      log("warn", "app", "Nie zapisano wyników polubień rolek.", { detail: String(e) })
    )
  }, 800)
}

let hydrating: Promise<void> | undefined
export function hydrateReels() {
  hydrating ??= (async () => {
    try {
      const saved = await kvGet<Pick<ReelsState, "records" | "order" | "friends">>(KEY)
      if (saved?.records) {
        set((s) => ({
          records: { ...saved.records, ...s.records },
          order: [...new Set([...s.order, ...(saved.order ?? [])])].filter((c) => saved.records[c] || s.records[c]),
          friends: s.friends ?? saved.friends ?? null,
        }))
      }
    } catch (e) {
      log("warn", "app", "Nie udało się odczytać zapisanych polubień rolek.", { detail: String(e) })
    } finally {
      set({ hydrated: true })
    }
  })()
  return hydrating
}

/* --------------------------------- Znajomi --------------------------------- */

export function parseUserList(text: string): string[] {
  const out = new Set<string>()
  for (const raw of text.split(/[\s,;]+/)) {
    let v = raw.trim()
    const m = v.match(/instagram\.com\/([^/?#]+)/i)
    if (m) v = m[1]
    v = v.replace(/^@+/, "").toLowerCase()
    if (USER.test(v)) out.add(v)
  }
  return [...out]
}

export function setFriends(users: string[], source: string) {
  const list = [...new Set(users.map((u) => u.toLowerCase()).filter((u) => USER.test(u)))]
  set({ friends: list.length ? { users: list, source, updatedAt: Date.now() } : null })
  log("info", "app", list.length ? `Znajomi do porównania: ${list.length} kont (${source}).` : "Wyczyszczono listę znajomych.")
}

/** Znajomi = obserwowani przez konto sesji (to samo, co IG uznaje za „znajomych” w „Lubi to: X”). */
export async function loadFriendsFromSession(limit = 2000) {
  const { session } = getState()
  if (!session.cookie || !session.account) {
    log("warn", "app", "Najpierw połącz i zweryfikuj sesję IG (zakładka Sesja IG).")
    return
  }
  const { id, signal } = startJob("list", `Moi obserwowani @${session.account}`, session.account)
  try {
    const data = await streamJob<FriendList>(
      `/api/list?username=${encodeURIComponent(session.account)}&type=following&limit=${limit}`,
      { signal, session: session.cookie, onEvent: (ev) => jobEvent(id, ev), onStart: (s) => setJobTrace(id, s.traceId) }
    )
    setFriends(data.users, `obserwowani @${session.account}${data.truncated ? ` (limit ${limit})` : ""}`)
    finishJob(id, "ok")
  } catch (e) {
    const body = asBody(e)
    finishJob(id, body.code === "CANCELLED" ? "cancelled" : "error", body.code === "CANCELLED" ? undefined : body)
  }
}

/* -------------------------------- Dopasowanie ------------------------------- */

export interface FriendHit {
  username: string
  /** „lista” = znaleziony na liście polubień; „ig” = wskazany przez IG (top_likers). */
  via: ("lista" | "ig")[]
}

/** Znajomi, którzy polubili rolkę. Bez listy znajomych zostają tylko wskazani przez IG. */
export function friendHits(rec: ReelRecord, friends: Set<string>): FriendHit[] {
  const hits = new Map<string, FriendHit>()
  for (const u of rec.likers) if (friends.has(u)) hits.set(u, { username: u, via: ["lista"] })
  for (const u of rec.reel.topLikers) {
    const h = hits.get(u)
    if (h) h.via.push("ig")
    else hits.set(u, { username: u, via: ["ig"] })
  }
  return [...hits.values()].sort((a, b) => a.username.localeCompare(b.username))
}

export interface FriendSummary {
  username: string
  reels: { code: string; url: string; owner: string; via: FriendHit["via"]; takenAt: string | null }[]
}

/** Widok „wg znajomego”: kto → które rolki polubił (z linkami). */
export function byFriend(s: Pick<ReelsState, "records" | "order" | "friends">): FriendSummary[] {
  const friends = new Set(s.friends?.users ?? [])
  const map = new Map<string, FriendSummary>()
  for (const code of s.order) {
    const rec = s.records[code]
    if (!rec) continue
    for (const h of friendHits(rec, friends)) {
      let f = map.get(h.username)
      if (!f) map.set(h.username, (f = { username: h.username, reels: [] }))
      f.reels.push({ code, url: rec.reel.url, owner: rec.reel.owner, via: h.via, takenAt: rec.reel.takenAt })
    }
  }
  return [...map.values()].sort((a, b) => b.reels.length - a.reels.length || a.username.localeCompare(b.username))
}

/* ---------------------------------- Pobieranie ------------------------------- */

const asBody = (e: unknown): ApiErrorBody =>
  e instanceof AppError
    ? e.body
    : { code: "CLIENT_ERROR", origin: "client", message: e instanceof Error ? e.message : String(e), hint: null }

let currentJob: string | undefined
let stopRequested = false

/** Nieregularna pauza między rolkami (2–8 s, raz krótko, raz długo) — ochrona przed limitem. */
function pause() {
  const band = Math.random()
  return band < 0.4 ? 2000 + Math.random() * 1500 : band < 0.8 ? 3500 + Math.random() * 2000 : 5500 + Math.random() * 2500
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    const t0 = Date.now()
    const tick = () => (stopRequested || Date.now() - t0 >= ms ? resolve() : setTimeout(tick, 200))
    tick()
  })
}

function sessionCookie(): string | undefined {
  return getState().session.cookie || undefined
}

async function checkOne(ref: string, source: string): Promise<"ok" | "stop" | "fail"> {
  const { id, signal } = startJob("reels", `Polubienia rolki ${ref.length > 40 ? ref.slice(0, 40) + "…" : ref}`, ref)
  currentJob = id
  try {
    const data = await streamJob<ReelLikersResult>(`/api/reels/likers?reel=${encodeURIComponent(ref)}`, {
      signal,
      session: sessionCookie(),
      onEvent: (ev) => jobEvent(id, ev),
      onStart: (s) => setJobTrace(id, s.traceId),
    })
    const code = data.reel.code || data.reel.id
    const rec: ReelRecord = {
      reel: data.reel,
      likers: data.likers.map((l) => l.username),
      likerCount: data.likerCount,
      truncated: data.truncated,
      source,
      checkedAt: Date.now(),
    }
    set((s) => ({ records: { ...s.records, [code]: rec }, order: [code, ...s.order.filter((c) => c !== code)] }))
    const hits = friendHits(rec, new Set(state.friends?.users ?? []))
    log(hits.length ? "ok" : "info", "app",
      `@${data.reel.owner} ${data.reel.url}: ${hits.length ? `polubili: ${hits.map((h) => "@" + h.username).join(", ")}` : "brak znajomych wśród polubień"}`,
      { jobId: id })
    finishJob(id, "ok")
    return "ok"
  } catch (e) {
    const body = asBody(e)
    if (body.code === "CANCELLED") {
      finishJob(id, "cancelled")
      return "stop"
    }
    finishJob(id, "error", body)
    set((s) => ({ run: { ...s.run, failed: [...s.run.failed, { ref, message: body.message }] } }))
    // Limit / checkpoint / zła sesja: dalsze zapytania tylko pogorszą sprawę.
    if (["IG_RATE_LIMITED", "IG_CHECKPOINT", "IG_SESSION_INVALID", "SESSION_MISSING", "SERVER_UNREACHABLE"].includes(body.code)) {
      set((s) => ({ run: { ...s.run, stopReason: body.message } }))
      return "stop"
    }
    return "fail"
  } finally {
    currentJob = undefined
  }
}

/** Sprawdza po kolei listę rolek (linki/kody) z nieregularną pauzą. */
export async function checkReels(refs: { ref: string; source: string }[]) {
  if (state.run.running) {
    log("warn", "app", "Sprawdzanie rolek już trwa — poczekaj albo zatrzymaj.")
    return
  }
  if (!sessionCookie()) {
    log("warn", "app", "Polubienia rolek wymagają sesji IG. Połącz konto w zakładce Sesja IG.")
    return
  }
  const list = [...new Map(refs.map((r) => [r.ref, r])).values()]
  if (!list.length) return
  stopRequested = false
  set({ run: { running: true, done: 0, total: list.length, failed: [] } })
  for (let i = 0; i < list.length; i++) {
    if (stopRequested) break
    set((s) => ({ run: { ...s.run, current: list[i].ref, waitingUntil: undefined } }))
    const r = await checkOne(list[i].ref, list[i].source)
    set((s) => ({ run: { ...s.run, done: i + 1 } }))
    if (r === "stop") break
    if (i < list.length - 1 && !stopRequested) {
      const ms = pause()
      set((s) => ({ run: { ...s.run, current: undefined, waitingUntil: Date.now() + ms } }))
      await sleep(ms)
    }
  }
  set((s) => ({
    run: { ...s.run, running: false, current: undefined, waitingUntil: undefined,
      stopReason: s.run.stopReason ?? (stopRequested ? "zatrzymano ręcznie" : undefined) },
  }))
}

/** Pobiera ostatnie rolki profili i sprawdza ich polubienia. */
export async function scanProfiles(usernames: string[], perProfile: number) {
  if (state.run.running) return
  if (!sessionCookie()) {
    log("warn", "app", "Polubienia rolek wymagają sesji IG. Połącz konto w zakładce Sesja IG.")
    return
  }
  stopRequested = false
  const refs: { ref: string; source: string }[] = []
  set({ run: { running: true, done: 0, total: usernames.length, failed: [] } })
  for (let i = 0; i < usernames.length && !stopRequested; i++) {
    const u = usernames[i]
    set((s) => ({ run: { ...s.run, current: `@${u} · lista rolek` } }))
    const { id, signal } = startJob("reels", `Rolki @${u}`, u)
    currentJob = id
    try {
      const data = await streamJob<UserReels>(`/api/reels/user?username=${encodeURIComponent(u)}&limit=${perProfile}`, {
        signal, session: sessionCookie(), onEvent: (ev) => jobEvent(id, ev), onStart: (s) => setJobTrace(id, s.traceId),
      })
      for (const r of data.reels) refs.push({ ref: r.code, source: `@${data.username}` })
      log("info", "app", `@${data.username}: ${data.reels.length} rolek do sprawdzenia.`, { jobId: id })
      finishJob(id, "ok")
    } catch (e) {
      const body = asBody(e)
      finishJob(id, body.code === "CANCELLED" ? "cancelled" : "error", body.code === "CANCELLED" ? undefined : body)
      set((s) => ({ run: { ...s.run, failed: [...s.run.failed, { ref: `@${u}`, message: body.message }] } }))
      if (["IG_RATE_LIMITED", "IG_CHECKPOINT", "IG_SESSION_INVALID", "CANCELLED"].includes(body.code)) {
        set((s) => ({ run: { ...s.run, stopReason: body.message } }))
        break
      }
    } finally {
      currentJob = undefined
    }
    set((s) => ({ run: { ...s.run, done: i + 1 } }))
    if (i < usernames.length - 1 && !stopRequested) await sleep(pause())
  }
  const failedProfiles = state.run.failed
  const stopped = stopRequested || !!state.run.stopReason
  set((s) => ({ run: { ...s.run, running: false, current: undefined } }))
  if (stopped || !refs.length) {
    if (!refs.length && !stopped) log("warn", "app", "Nie znaleziono rolek do sprawdzenia.")
    return
  }
  await checkReels(refs)
  if (failedProfiles.length) set((s) => ({ run: { ...s.run, failed: [...failedProfiles, ...s.run.failed] } }))
}

export function stopReels() {
  stopRequested = true
  if (currentJob) cancelJob(currentJob)
}

export function removeReel(code: string) {
  set((s) => {
    const records = { ...s.records }
    delete records[code]
    return { records, order: s.order.filter((c) => c !== code) }
  })
}

export function clearReels() {
  set({ records: {}, order: [] })
}

/* ---------------------------------- Eksport ---------------------------------- */

export function exportCsv(s: Pick<ReelsState, "records" | "order" | "friends">): string {
  const friends = new Set(s.friends?.users ?? [])
  const rows: unknown[][] = [["znajomy", "link_do_rolki", "autor_rolki", "zrodlo_dopasowania", "data_rolki", "polubien_rolki", "sprawdzono"]]
  for (const code of s.order) {
    const rec = s.records[code]
    if (!rec) continue
    for (const h of friendHits(rec, friends)) {
      rows.push([
        h.username, rec.reel.url, rec.reel.owner, h.via.join("+"), rec.reel.takenAt ?? "",
        rec.likerCount, new Date(rec.checkedAt).toISOString(),
      ])
    }
  }
  return csv(rows)
}

export function exportJson(s: Pick<ReelsState, "records" | "order" | "friends">) {
  return {
    exportedAt: new Date().toISOString(),
    friendsSource: s.friends?.source ?? null,
    byFriend: byFriend(s),
    reels: s.order.map((c) => s.records[c]).filter(Boolean).map((r) => ({
      ...r.reel,
      friendLikers: friendHits(r, new Set(s.friends?.users ?? [])),
      likerCount: r.likerCount,
      truncated: r.truncated,
      source: r.source,
      checkedAt: new Date(r.checkedAt).toISOString(),
    })),
  }
}
