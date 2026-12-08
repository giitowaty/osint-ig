/* Klient analizy AI śladu osoby (backend: api/reel-ai.js, /api/ai/*). */

import type { EmuActivity } from "./emulator"
import { apiBase } from "./runtime"
import { getState } from "./store"

export interface AiTool {
  ok: boolean
  path: string
  version?: string
  error?: string
}

export interface AiTools {
  hw: { ramGB: number; cores: number; cpu: string; platform: string; gpu: { name: string; vramGB: number | null; accel: boolean } | null }
  rec: { tier: "gpu" | "cpu" | "low"; model: string; sizeGB: number; vision: boolean; whisper: string; note: string }
  ffmpeg: AiTool
  whisper: AiTool & { kind: string; model: string }
  tesseract: AiTool & { langs: string }
  ollama: { ok: boolean; url: string; models: { name: string; sizeGB: number; params: string }[]; model: string; vision: boolean; embedModel: string; error: string }
}

export interface AiConfig {
  ollamaUrl: string
  model: string
  frames: number
  transcribe: boolean
  useSession: boolean
  ffmpeg: string
  whisperCmd: string
  whisperModel: string
  maxAudioSeconds: number
  keepFrames: boolean
  ocr: boolean
  tesseract: string
  embedModel: string
  guide: string
  personGuide: string
  examples: boolean
  customTopics: AiTopic[]
  disabledTopics: string[]
  presets: AiPreset[]
  activePreset: string
}

export interface AiTopic {
  id: string
  label: string
  kw: string[]
  custom?: boolean
  active?: boolean
}

/** Pola instrukcji modelu — to, co zapisuje preset. */
export interface AiPromptFields {
  guide: string
  personGuide: string
  examples: boolean
  customTopics: AiTopic[]
  disabledTopics: string[]
}

export interface AiPreset extends AiPromptFields {
  id: string
  name: string
  note?: string
  builtin?: boolean
}

export interface AiPrompts {
  defaults: { guide: string; personGuide: string }
  fixed: { role: string; guard: string; personGuard: string; examples: string }
  preview: { system: string; reel: string; person: string }
  topics: AiTopic[]
}

export interface AiEstimate {
  person: string
  total: number
  cached: number
  todo: number
  seconds: number
  perReel: number
  engine: string
  tier: string
  counts: { withLink: number; video: number; transcribe: number; frames: number; ocr: number }
  warnings: string[]
}

export interface AiJob {
  id: string
  person: string
  label: string
  running: boolean
  stopRequested: boolean
  total: number
  done: number
  failed: number
  step: string
  current: { reelKey: string; owner: string } | null
  startedAt: string
  finishedAt: string | null
  error: string
  estimate: AiEstimate
  log: { at: string; level: "info" | "ok" | "warn" | "error"; msg: string }[]
  elapsed: number
  eta: number
}

export interface AiPull {
  kind: "ollama" | "whisper"
  name: string
  running: boolean
  status: string
  completed: number
  total: number
  error: string
}

export interface AiStatus {
  config: AiConfig
  tools: AiTools
  job: AiJob | null
  pull: AiPull | null
  analyzed: number
}

export interface ReelAnalysis {
  reelKey: string
  link: string
  owner: string
  caption: string
  takenAt: string | null
  duration: number | null
  music: string
  location: string
  transcript: string
  topics: { id: string; score: number }[]
  tags: string[]
  kind: string
  summary: string
  lang?: string
  tone?: string
  brands?: string[]
  places?: string[]
  people?: string[]
  objects?: string[]
  /** Tekst z klatek (OCR albo odczyt modelu z obrazem). */
  ocr?: string
  confidence: number
  engine: string
  sources: { meta: boolean; frames: number; transcript: boolean; ocr?: boolean; thumb: boolean; screenshot: boolean }
  frames: string[]
  at: string
  ms: number
}

export interface PersonProfile {
  at: string
  label: string
  model: string
  reels: number
  summary: string
  interests: { label: string; evidence: string }[]
  formats: string[]
  topics: { id: string; label: string; share: number }[]
  brands?: EntityCount[]
  places?: EntityCount[]
}

export interface EntityCount {
  label: string
  weight: number
  reels: number
}

export interface ReelGroup {
  label: string
  size: number
  reels: string[]
  tags: string[]
  brands: string[]
  places: string[]
  objects: string[]
  topics: { id: string; label: string }[]
  cohesion: number
}

export interface ReelGroups {
  method: "embeddings" | "tfidf"
  model: string
  total: number
  skipped: number
  ungrouped: number
  groups: ReelGroup[]
  note: string
  person: string
}

export interface AiResults {
  analyses: Record<string, ReelAnalysis>
  profiles: Record<string, PersonProfile>
  topics: { id: string; label: string }[]
}

async function aiGet<T>(path: string, withSession = false): Promise<T> {
  const base = await apiBase()
  const headers: Record<string, string> = {}
  const cookie = getState().session.cookie
  if (withSession && cookie) headers["x-ig-cookies"] = cookie
  const res = await fetch(`${base}${path}`, { headers })
  const j = await res.json().catch(() => null)
  if (!res.ok || !j?.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`)
  return j as T
}

export const fetchAiStatus = (refresh = false) => aiGet<AiStatus & { ok: true }>(`/api/ai/status${refresh ? "?refresh=1" : ""}`)
export const fetchAiResults = () => aiGet<AiResults & { ok: true }>("/api/ai/results")
export function saveAiConfig(c: Partial<Omit<AiConfig, "customTopics">> & { customTopics?: { label: string; kw: string[] }[] }) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(c)) q.set(k, typeof v === "boolean" ? (v ? "1" : "0") : typeof v === "object" ? JSON.stringify(v) : String(v))
  return aiGet<{ config: AiConfig }>(`/api/ai/config/save?${q}`).then((r) => r.config)
}

export const fetchPrompts = () => aiGet<AiPrompts & { ok: true }>("/api/ai/prompts")
type PresetList = { presets: AiPreset[]; active: string; saved?: string }
export const fetchPresets = () => aiGet<PresetList>("/api/ai/presets")
export const applyPreset = (id: string) => aiGet<PresetList>(`/api/ai/preset/apply?id=${encodeURIComponent(id)}`)
export const deletePreset = (id: string) => aiGet<PresetList>(`/api/ai/preset/delete?id=${encodeURIComponent(id)}`)
export function savePreset(o: { id?: string; name?: string; note?: string; data?: unknown }) {
  const q = new URLSearchParams()
  if (o.id) q.set("id", o.id)
  if (o.name) q.set("name", o.name)
  if (o.note !== undefined) q.set("note", o.note)
  if (o.data) q.set("data", JSON.stringify(o.data))
  return aiGet<PresetList>(`/api/ai/preset/save?${q}`)
}
const personQ = (person: string, force: boolean) => `person=${encodeURIComponent(person)}${force ? "&force=1" : ""}`
export const estimateAi = (person: string, force = false) =>
  aiGet<{ estimate: AiEstimate }>(`/api/ai/estimate?${personQ(person, force)}`, true).then((r) => r.estimate)
export const startAi = (person: string, label: string, force = false) =>
  aiGet<{ job: AiJob }>(`/api/ai/start?${personQ(person, force)}&label=${encodeURIComponent(label)}`, true).then((r) => r.job)
export const stopAi = () => aiGet<{ job: AiJob | null }>("/api/ai/stop")
export const pullAiModel = (kind: AiPull["kind"], name: string) =>
  aiGet<{ pull: AiPull }>(`/api/ai/pull?kind=${kind}&name=${encodeURIComponent(name)}`).then((r) => r.pull)
export const fetchReelGroups = (person = "") => aiGet<ReelGroups & { ok: true }>(`/api/ai/groups?person=${encodeURIComponent(person)}`)
export const fetchSimilar = (reelKey: string) =>
  aiGet<{ method: string; items: { reelKey: string; score: number }[] }>(`/api/ai/similar?reelKey=${encodeURIComponent(reelKey)}`)
export const forgetAnalysis = (reelKey: string) => aiGet(`/api/ai/forget?reelKey=${encodeURIComponent(reelKey)}`)
export const frameUrl = (base: string, reelKey: string, name: string) =>
  `${base}/api/ai/frame?reelKey=${encodeURIComponent(reelKey)}&name=${encodeURIComponent(name)}`

/** „~45 s”, „~12 min”, „~1 h 20 min”. */
export function fmtDuration(sec: number): string {
  if (sec < 60) return `~${Math.max(1, Math.round(sec))} s`
  const m = Math.round(sec / 60)
  if (m < 60) return `~${m} min`
  return `~${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`
}

export interface InterestTopic {
  id: string
  label: string
  /** Udział w ważonej aktywności osoby (0–1). */
  share: number
  /** Ile razy częściej niż średnio w całej bazie (1 = przeciętnie). */
  lift: number
  reels: number
}

const actionWeight = (r: EmuActivity) =>
  Math.max(r.comments.length ? 2 : 0, ...r.actions.map((a) => (a.action === "skomentował" ? 2 : a.action === "udostępnił" ? 1.5 : 1)))

/**
 * Zainteresowania osoby z przeanalizowanych rolek, liczone na żywo:
 * komentarz waży 2, udostępnienie 1.5, polubienie 1. „lift” porównuje
 * z rozkładem tematów wszystkich przeanalizowanych rolek w bazie — dzięki
 * temu widać, co tę osobę wyróżnia, a nie to, co lubią wszyscy.
 */
export function interestProfile(
  rows: EmuActivity[],
  res: AiResults
): { topics: InterestTopic[]; analyzed: number; tags: { tag: string; n: number }[]; brands: EntityCount[]; places: EntityCount[] } {
  const label = (id: string) => res.topics.find((t) => t.id === id)?.label ?? id
  const base: Record<string, number> = {}
  let baseTotal = 0
  for (const a of Object.values(res.analyses)) for (const t of a.topics) { base[t.id] = (base[t.id] ?? 0) + t.score; baseTotal += t.score }
  const sum: Record<string, number> = {}
  const count: Record<string, number> = {}
  const tags: Record<string, number> = {}
  const ent = { brands: {} as Record<string, EntityCount>, places: {} as Record<string, EntityCount> }
  let total = 0
  const seen = new Set<string>()
  for (const r of rows) {
    const a = res.analyses[r.reelKey]
    if (!a || seen.has(r.reelKey)) continue
    seen.add(r.reelKey)
    const w = actionWeight(r)
    for (const t of a.topics) {
      sum[t.id] = (sum[t.id] ?? 0) + w * t.score
      count[t.id] = (count[t.id] ?? 0) + 1
      total += w * t.score
    }
    for (const tag of a.tags) tags[tag.toLowerCase()] = (tags[tag.toLowerCase()] ?? 0) + 1
    for (const f of ["brands", "places"] as const) {
      for (const v of new Set((a[f] ?? []).map((x) => x.trim()).filter(Boolean))) {
        const k = v.toLowerCase()
        const e = (ent[f][k] ??= { label: v, weight: 0, reels: 0 })
        e.weight += w
        e.reels++
      }
    }
  }
  const top = (m: Record<string, EntityCount>) => Object.values(m).sort((a, b) => b.weight - a.weight || b.reels - a.reels).slice(0, 10)
  const topics = Object.entries(sum)
    .map(([id, v]) => {
      const share = total ? v / total : 0
      const baseShare = baseTotal ? (base[id] ?? 0) / baseTotal : 0
      return { id, label: label(id), share, lift: baseShare ? share / baseShare : 1, reels: count[id] ?? 0 }
    })
    .sort((a, b) => b.share - a.share)
  return {
    topics,
    analyzed: seen.size,
    tags: Object.entries(tags).map(([tag, n]) => ({ tag, n })).sort((a, b) => b.n - a.n).slice(0, 20),
    brands: top(ent.brands),
    places: top(ent.places),
  }
}
