/* Zmiany obserwujących (backend: api/watch.js). Zapis tylko jako raporty PDF/HTML w ~/.osint-ig/raporty/. */

import { AppError, streamJob } from "./api"
import { apiBase } from "./runtime"
import { cookieForProfile, finishJob, getState, jobEvent, log, setJobTrace, startJob } from "./store"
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

/** Sprawdzenie przez sesję IG: pobiera listy, porównuje z ostatnim raportem, zapisuje nowy. Postęp w panelu aktywności. */
export async function checkFollowers(username: string, lists: ListKind[], limit: number): Promise<WatchCheck> {
  const { id, signal } = startJob("list", `Zmiany obserwujących @${username}`, username)
  const account = getState().session.account
  try {
    const r = await streamJob<WatchCheck>(
      `/api/watch/check?username=${encodeURIComponent(username)}&lists=${lists.join(",")}&limit=${limit}${account ? `&account=${encodeURIComponent(account)}` : ""}`,
      { signal, session: cookieForProfile(username) || undefined, onEvent: (ev) => jobEvent(id, ev), onStart: (s) => setJobTrace(id, s.traceId) }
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
