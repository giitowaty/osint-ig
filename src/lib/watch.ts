/* Zmiany obserwujących (backend: api/watch.js). Zapis tylko jako raporty PDF/HTML w ~/.osint-ig/raporty/. */

import { AppError, streamJob } from "./api"
import { apiBase } from "./runtime"
import { formatWait, msToMidnight } from "./pace"
import { acquireSession, finishJob, getState, jobEvent, log, setJobTrace, startJob } from "./store"
import type { ApiErrorBody } from "./types"

export type ListKind = "followers" | "following"
export interface WatchPerson {
  username: string
  fullName: string
}
export interface ListDiff {
  added: WatchPerson[]
  removed: WatchPerson[]
  truncated: boolean
  before: number
  after: number
  countBefore: number | null
  countAfter: number | null
}
export type Change = Partial<Record<ListKind, { added: number; removed: number }>>

export interface WatchReport {
  username: string
  takenAt: string
  name: string
  pdf: string
  counts: Partial<Record<ListKind, number | null>>
  fetched: Partial<Record<ListKind, number>>
  truncated: Partial<Record<ListKind, boolean>>
  change: Change | null
}

export interface WatchCheck {
  ok: true
  username: string
  takenAt: string
  counts: Record<ListKind, number | null>
  previous: { takenAt: string; name: string } | null
  diff: Record<ListKind, ListDiff | null>
  change: Change
  report: { html: string; pdf: string; pdfError: string; dir: string }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${await apiBase()}${path}`)
  const j = await res.json().catch(() => null)
  if (!res.ok || !j?.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`)
  return j as T
}

export const fetchWatch = (username = "") =>
  get<{ dir: string; watched: { username: string; reports: number; last: WatchReport }[]; reports: WatchReport[] }>(
    `/api/watch/reports${username ? `?username=${encodeURIComponent(username)}` : ""}`
  )
export const compareReports = (a: string, b: string) =>
  get<{ username: string; from: string; to: string; diff: Record<ListKind, ListDiff | null> }>(
    `/api/watch/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`
  )
export const deleteReport = (name: string) => get(`/api/watch/delete?name=${encodeURIComponent(name)}`)
export const reportUrl = async (name: string, download = false) =>
  `${await apiBase()}/api/watch/file?name=${encodeURIComponent(name)}${download ? "&download=1" : ""}`

/** Konta sprawdzane w tej chwili: ręcznie albo przez automatyczne sprawdzanie (nigdy dwa razy naraz). */
const inFlight = new Set<string>()
export const checksInFlight = () => inFlight.size
export const isChecking = (username: string) => inFlight.has(username)

/** Sprawdzenie przez sesję IG: pobiera listy, porównuje z ostatnim raportem, zapisuje nowy. Postęp w panelu aktywności. */
export async function checkFollowers(username: string, lists: ListKind[], limit: number): Promise<WatchCheck> {
  if (inFlight.has(username))
    throw new AppError({ code: "ALREADY_RUNNING", origin: "client", message: `Sprawdzanie @${username} już trwa.` })
  // Konto z puli wybieramy (i doliczamy operację do jego dziennego limitu) przed startem, jak przy pobieraniu list.
  const lease = acquireSession(username)
  if (lease.blocked) {
    const msg = `Dzienny limit ${getState().dailyLimit} operacji na konto jest wyczerpany na wszystkich kontach z puli. Licznik zeruje się o północy (za ${formatWait(msToMidnight(new Date()))}).`
    log("warn", "app", `@${username}: ${msg}`)
    throw new AppError({ code: "DAILY_LIMIT", origin: "client", message: msg })
  }
  inFlight.add(username)
  try {
    return await runCheck(username, lists, limit, lease.cookie)
  } finally {
    inFlight.delete(username)
  }
}

async function runCheck(username: string, lists: ListKind[], limit: number, cookie: string | undefined): Promise<WatchCheck> {
  const { id, signal } = startJob("list", `Zmiany obserwujących @${username}`, username)
  // Raport podpisujemy kontem, które faktycznie wykonało sprawdzenie (może to być konto dodatkowe z puli).
  const account = cookie ? getState().sessions.find((e) => e.cookie === cookie)?.account || "" : ""
  try {
    const r = await streamJob<WatchCheck>(
      `/api/watch/check?username=${encodeURIComponent(username)}&lists=${lists.join(",")}&limit=${limit}${account ? `&account=${encodeURIComponent(account)}` : ""}`,
      { signal, session: cookie, onEvent: (ev) => jobEvent(id, ev), onStart: (s) => setJobTrace(id, s.traceId) }
    )
    const c = r.change.followers
    log("ok", "app", `@${username}: ${c ? `+${c.added} / −${c.removed} obserwujących` : "pierwszy raport"} · zapisano raport`, { jobId: id })
    finishJob(id, "ok")
    return r
  } catch (e) {
    const body: ApiErrorBody = e instanceof AppError ? e.body : { code: "CLIENT_ERROR", origin: "client", message: e instanceof Error ? e.message : String(e) } as ApiErrorBody
    finishJob(id, body.code === "CANCELLED" ? "cancelled" : "error", body.code === "CANCELLED" ? undefined : body)
    throw new Error(body.message || body.code, { cause: e })
  }
}
