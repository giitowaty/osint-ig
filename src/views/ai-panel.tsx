/* Analiza AI śladu osoby: ustawienia silnika, szacunek czasu, postęp i wyniki (karta w „Bazie znajomych”). */

import * as React from "react"
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CpuIcon,
  DownloadIcon,
  FileAudioIcon,
  RefreshCwIcon,
  ScanTextIcon,
  SaveIcon,
  SparklesIcon,
  SquareIcon,
  XCircleIcon,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { useApiBase } from "@/hooks/use-api-base"
import { PromptEditor } from "@/views/ai-prompts"
import { ReelGroupsBox } from "@/views/reel-groups"
import type { PersonSummary } from "@/lib/emulator"
import {
  estimateAi,
  fetchAiResults,
  fetchAiStatus,
  fmtDuration,
  frameUrl,
  interestProfile,
  pullAiModel,
  saveAiConfig,
  startAi,
  stopAi,
  type AiConfig,
  type AiEstimate,
  type AiResults,
  type AiStatus,
  type ReelAnalysis,
} from "@/lib/reel-ai"
import { openExternal } from "@/lib/runtime"
import { useStore } from "@/lib/store"
import { cn } from "@/lib/utils"

/* ------------------------------------ Stan ------------------------------------ */

export interface AiState {
  status: AiStatus | null
  results: AiResults
  error: string
  refresh: (tools?: boolean) => Promise<void>
}

const EMPTY: AiResults = { analyses: {}, profiles: {}, topics: [] }

/** Odpytuje silnik: co 2 s w trakcie analizy, inaczej co 15 s; wyniki po każdej przeanalizowanej rolce. */
export function useAi(): AiState {
  const [status, setStatus] = React.useState<AiStatus | null>(null)
  const [results, setResults] = React.useState<AiResults>(EMPTY)
  const [error, setError] = React.useState("")
  const lastDone = React.useRef("")

  const refresh = React.useCallback(async (tools = false) => {
    try {
      const s = await fetchAiStatus(tools)
      setStatus(s)
      setError("")
      const mark = `${s.job?.id}:${s.job?.done}:${s.job?.running}:${s.analyzed}`
      if (mark !== lastDone.current) {
        lastDone.current = mark
        setResults(await fetchAiResults())
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  const running = !!(status?.job?.running || status?.pull?.running)
  React.useEffect(() => {
    const first = setTimeout(() => void refresh(), 0)
    const t = setInterval(() => void refresh(), running ? 2000 : 15000)
    return () => {
      clearTimeout(first)
      clearInterval(t)
    }
  }, [refresh, running])

  return { status, results, error, refresh }
}

/* --------------------------------- Pomocnicze --------------------------------- */

function Ok({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span className="flex items-start gap-1.5">
      {ok ? (
        <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-status-good" />
      ) : (
        <XCircleIcon className="mt-0.5 size-3.5 shrink-0 text-status-warn" />
      )}
      <span className="min-w-0">{children}</span>
    </span>
  )
}

export function TopicChips({
  a,
  labels,
  className,
}: {
  a: ReelAnalysis
  labels: AiResults["topics"]
  className?: string
}) {
  return (
    <span className={cn("flex flex-wrap items-center gap-1", className)}>
      {a.topics.map((t, i) => (
        <span
          key={t.id}
          className={cn(
            "border px-1.5 py-px text-[10px]",
            i === 0
              ? "border-primary/40 bg-primary/10 font-medium"
              : "text-muted-foreground"
          )}
        >
          {labels.find((x) => x.id === t.id)?.label ?? t.id}
        </span>
      ))}
      {a.kind && a.kind !== "inne" && (
        <span className="text-[10px] text-muted-foreground">· {a.kind}</span>
      )}
    </span>
  )
}

/* ------------------------------- Ustawienia silnika ------------------------------- */

export function AiSettings({
  ai,
  onClose,
  initialTab = "engine",
}: {
  ai: AiState
  onClose: () => void
  initialTab?: "engine" | "prompts"
}) {
  const [tab, setTab] = React.useState(initialTab)
  const s = ai.status
  const [cfg, setCfg] = React.useState<AiConfig | null>(s?.config ?? null)
  const [saving, setSaving] = React.useState(false)
  React.useEffect(() => {
    if (s?.config && !cfg) setTimeout(() => setCfg(s.config), 0)
  }, [s, cfg])
  if (!s || !cfg) return <Spinner className="m-4" />
  const { hw, rec, ollama, ffmpeg, whisper, tesseract } = s.tools
  const pull = s.pull
  const set = <K extends keyof AiConfig>(k: K, v: AiConfig[K]) =>
    setCfg({ ...cfg, [k]: v })

  async function save() {
    setSaving(true)
    try {
      // Tylko ustawienia silnika — instrukcje zapisuje osobno edytor instrukcji.
      const { ollamaUrl, model, frames, transcribe, useSession, ffmpeg, whisperCmd, whisperModel, maxAudioSeconds, keepFrames, ocr, tesseract, embedModel } = cfg!
      setCfg(await saveAiConfig({ ollamaUrl, model, frames, transcribe, useSession, ffmpeg, whisperCmd, whisperModel, maxAudioSeconds, keepFrames, ocr, tesseract, embedModel }))
      await ai.refresh(true)
      toast.success("Zapisano ustawienia analizy AI")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  async function doPull(kind: "ollama" | "whisper", name: string) {
    try {
      await pullAiModel(kind, name)
      await ai.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section className="flex flex-col gap-4 border bg-card p-4 text-xs">
      <div className="flex items-center gap-2">
        <CpuIcon className="size-4" />
        <h2 className="text-sm font-semibold">Analiza AI</h2>
        <span className="flex border">
          {(["engine", "prompts"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn(
                "px-2.5 py-1",
                tab === t
                  ? "bg-primary text-primary-foreground"
                  : "hover:bg-muted"
              )}
            >
              {t === "engine"
                ? "Silnik i narzędzia"
                : "Instrukcje modelu i presety"}
            </button>
          ))}
        </span>
        <span className="hidden text-muted-foreground xl:inline">
          wszystko działa na tym komputerze; z internetu tylko dane i wideo
          rolki (przez sesję IG)
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          className="ml-auto"
          onClick={() => void ai.refresh(true)}
          aria-label="Sprawdź ponownie"
        >
          <RefreshCwIcon />
        </Button>
        <Button size="xs" variant="ghost" onClick={onClose}>
          Zamknij
        </Button>
      </div>

      {tab === "prompts" ? (
        <PromptEditor />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <h3 className="font-semibold">Komputer</h3>
            <span>
              {hw.ramGB} GB RAM · {hw.cores} wątków
            </span>
            <span className="truncate text-muted-foreground" title={hw.cpu}>
              {hw.cpu}
            </span>
            <span>
              Karta graficzna:{" "}
              {hw.gpu
                ? `${hw.gpu.name}${hw.gpu.vramGB ? ` (${hw.gpu.vramGB} GB)` : ""}${hw.gpu.accel ? "" : " — bez przyspieszenia"}`
                : "nie wykryto — praca na procesorze"}
            </span>
            <p className="mt-1 border-l-2 border-primary pl-2">
              Zalecany model: <b>{rec.model}</b> (~{rec.sizeGB} GB
              {rec.vision ? ", widzi obraz" : ", tylko tekst"}). {rec.note}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="font-semibold">Narzędzia</h3>
            <Ok ok={ollama.ok && !!ollama.model}>
              <b>Ollama</b> (model AI):{" "}
              {ollama.ok
                ? ollama.model
                  ? `${ollama.model}${ollama.vision ? " · obraz + tekst" : " · tekst"}`
                  : ollama.error
                : ollama.error}
              {!ollama.ok && (
                <button
                  className="ml-1 inline-flex items-center underline"
                  onClick={() =>
                    void openExternal("https://ollama.com/download")
                  }
                >
                  pobierz Ollamę <ArrowUpRightIcon className="size-3" />
                </button>
              )}
              {ollama.ok &&
                !ollama.models.some((m) => m.name.startsWith(rec.model)) && (
                  <Button
                    size="xs"
                    variant="outline"
                    className="mt-1"
                    disabled={!!pull?.running}
                    onClick={() => void doPull("ollama", rec.model)}
                  >
                    <DownloadIcon data-icon="inline-start" />
                    Pobierz {rec.model} (~{rec.sizeGB} GB)
                  </Button>
                )}
            </Ok>
            <Ok ok={ffmpeg.ok}>
              <b>ffmpeg</b> (klatki i dźwięk):{" "}
              {ffmpeg.ok
                ? ffmpeg.version?.replace(/ Copyright.*/, "")
                : `${ffmpeg.error} — bez niego tylko miniatura`}
              {!ffmpeg.ok && (
                <button
                  className="ml-1 inline-flex items-center underline"
                  onClick={() =>
                    void openExternal("https://ffmpeg.org/download.html")
                  }
                >
                  ffmpeg.org <ArrowUpRightIcon className="size-3" />
                </button>
              )}
            </Ok>
            <Ok ok={whisper.ok}>
              <b>Whisper</b> (transkrypcja):{" "}
              {whisper.ok
                ? `${whisper.kind}${whisper.model ? ` · ${whisper.model.split(/[\\/]/).pop()}` : ""}`
                : whisper.error}
              {!whisper.path && (
                <button
                  className="ml-1 inline-flex items-center underline"
                  onClick={() =>
                    void openExternal(
                      "https://github.com/ggml-org/whisper.cpp/releases"
                    )
                  }
                >
                  whisper.cpp <ArrowUpRightIcon className="size-3" />
                </button>
              )}
              {whisper.path &&
                whisper.kind === "whisper.cpp" &&
                !whisper.model && (
                  <Button
                    size="xs"
                    variant="outline"
                    className="mt-1"
                    disabled={!!pull?.running}
                    onClick={() => void doPull("whisper", rec.whisper)}
                  >
                    <DownloadIcon data-icon="inline-start" />
                    Pobierz model {rec.whisper}
                  </Button>
                )}
            </Ok>
            <Ok ok={tesseract.ok}>
              <b>Tesseract</b> (napisy z klatek, opcjonalny):{" "}
              {tesseract.ok
                ? `${tesseract.version?.replace(/^tesseract\s*/i, "") ?? ""} · ${tesseract.langs}${tesseract.error ? ` — ${tesseract.error}` : ""}`
                : tesseract.error}
              {!tesseract.ok && (
                <button
                  className="ml-1 inline-flex items-center underline"
                  onClick={() =>
                    void openExternal(
                      "https://tesseract-ocr.github.io/tessdoc/Installation.html"
                    )
                  }
                >
                  instalacja <ArrowUpRightIcon className="size-3" />
                </button>
              )}
            </Ok>
            <Ok ok={!!ollama.embedModel}>
              <b>Model embeddingów</b> (grupy podobnych rolek, opcjonalny):{" "}
              {ollama.embedModel ||
                "brak — grupowanie po słowach i tagach (mniej trafne)"}
              {ollama.ok && !ollama.embedModel && (
                <Button
                  size="xs"
                  variant="outline"
                  className="mt-1"
                  disabled={!!pull?.running}
                  onClick={() => void doPull("ollama", "nomic-embed-text")}
                >
                  <DownloadIcon data-icon="inline-start" />
                  Pobierz nomic-embed-text (~0,3 GB)
                </Button>
              )}
            </Ok>
            {pull && (
              <div className="flex flex-col gap-1">
                <span>
                  {pull.running
                    ? "Pobieram"
                    : pull.error
                      ? "Błąd pobierania"
                      : "Pobrano"}{" "}
                  {pull.name}: {pull.error || pull.status}
                  {pull.total > 0 &&
                    ` · ${Math.round((pull.completed / pull.total) * 100)}% z ${(pull.total / 1e9).toFixed(1)} GB`}
                </span>
                {pull.running && (
                  <Progress
                    value={pull.total ? (pull.completed / pull.total) * 100 : 5}
                  />
                )}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="font-semibold">Ustawienia</h3>
            <label className="flex items-center justify-between gap-2">
              Model
              <select
                value={cfg.model}
                onChange={(e) => set("model", e.target.value)}
                className="h-7 max-w-[60%] border bg-background px-1.5"
              >
                <option value="">automatycznie ({rec.model})</option>
                {ollama.models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name} {m.params && `· ${m.params}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center justify-between gap-2">
              Klatek z wideo na rolkę
              <Input
                type="number"
                min={0}
                max={8}
                value={cfg.frames}
                onChange={(e) => set("frames", Number(e.target.value))}
                className="h-7 w-16 text-xs"
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              Transkrypcja mowy
              <Switch
                checked={cfg.transcribe}
                onCheckedChange={(v) => set("transcribe", v)}
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              Pobieraj wideo i dane rolki przez sesję IG
              <Switch
                checked={cfg.useSession}
                onCheckedChange={(v) => set("useSession", v)}
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              Czytaj napisy z klatek (OCR)
              <Switch
                checked={cfg.ocr}
                onCheckedChange={(v) => set("ocr", v)}
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              Model do grup podobnych rolek
              <select
                value={cfg.embedModel}
                onChange={(e) => set("embedModel", e.target.value)}
                className="h-7 max-w-[60%] border bg-background px-1.5"
              >
                <option value="">
                  automatycznie ({ollama.embedModel || "nomic-embed-text"})
                </option>
                {ollama.models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center justify-between gap-2">
              Zachowaj klatki do podglądu
              <Switch
                checked={cfg.keepFrames}
                onCheckedChange={(v) => set("keepFrames", v)}
              />
            </label>
            <details>
              <summary className="cursor-pointer text-muted-foreground">
                Ścieżki (gdy programy nie są w PATH)
              </summary>
              <div className="mt-2 flex flex-col gap-1.5">
                <Input
                  placeholder="Adres Ollamy"
                  value={cfg.ollamaUrl}
                  onChange={(e) => set("ollamaUrl", e.target.value)}
                  className="h-7 text-xs"
                />
                <Input
                  placeholder="ffmpeg (np. C:\ffmpeg\bin\ffmpeg.exe)"
                  value={cfg.ffmpeg}
                  onChange={(e) => set("ffmpeg", e.target.value)}
                  className="h-7 text-xs"
                />
                <Input
                  placeholder="whisper-cli (z whisper.cpp)"
                  value={cfg.whisperCmd}
                  onChange={(e) => set("whisperCmd", e.target.value)}
                  className="h-7 text-xs"
                />
                <Input
                  placeholder="plik modelu ggml-base.bin"
                  value={cfg.whisperModel}
                  onChange={(e) => set("whisperModel", e.target.value)}
                  className="h-7 text-xs"
                />
                <Input
                  placeholder="tesseract (np. C:\Program Files\Tesseract-OCR\tesseract.exe)"
                  value={cfg.tesseract}
                  onChange={(e) => set("tesseract", e.target.value)}
                  className="h-7 text-xs"
                />
              </div>
            </details>
            <Button
              size="xs"
              onClick={() => void save()}
              disabled={saving}
              className="self-start"
            >
              {saving ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SaveIcon data-icon="inline-start" />
              )}
              Zapisz
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}

/* ------------------------------ Sekcja w karcie osoby ------------------------------ */

function EstimateBox({
  est,
  onStart,
  onCancel,
  starting,
  force,
  setForce,
}: {
  est: AiEstimate
  onStart: () => void
  onCancel: () => void
  starting: boolean
  force: boolean
  setForce: (v: boolean) => void
}) {
  return (
    <div className="flex flex-col gap-2 border border-primary/40 bg-primary/5 p-3 text-xs">
      <p className="text-sm">
        Do analizy: <b>{est.todo}</b> z {est.total} rolek
        {est.cached > 0 && <> ({est.cached} już przeanalizowane — z pamięci)</>}
        . Szacowany czas:{" "}
        <b className="text-base">
          {est.todo ? fmtDuration(est.seconds) : "0 s"}
        </b>
        {est.todo > 0 && (
          <span className="text-muted-foreground">
            {" "}
            (ok. {fmtDuration(est.perReel).slice(1)} na rolkę)
          </span>
        )}
      </p>
      <ul className="grid gap-x-4 gap-y-0.5 sm:grid-cols-2">
        <li>Silnik: {est.engine}</li>
        <li>Wideo do pobrania: {est.counts.video}</li>
        <li>Transkrypcje mowy: {est.counts.transcribe}</li>
        <li>Obrazów dla modelu: {est.counts.frames}</li>
        <li>Rolek z OCR napisów: {est.counts.ocr ?? 0}</li>
      </ul>
      {est.warnings.map((w) => (
        <p key={w} className="text-status-warn">
          {w}
        </p>
      ))}
      <p className="text-muted-foreground">
        Czas jest przybliżony i uczy się z każdej analizy na tym komputerze.
        Można przerwać w dowolnej chwili — gotowe rolki zostają.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          onClick={onStart}
          disabled={starting || (!est.todo && !force)}
        >
          {starting ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SparklesIcon data-icon="inline-start" />
          )}
          Start
        </Button>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Anuluj
        </Button>
        <label className="ml-auto flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={force}
            onChange={(e) => setForce(e.target.checked)}
          />
          przeanalizuj wszystkie od nowa
        </label>
      </div>
    </div>
  )
}

let handledAuto = 0

export function AiPersonSection({
  p,
  ai,
  autoEstimate,
  onOpenSettings,
}: {
  p: PersonSummary
  ai: AiState
  autoEstimate: { key: string; n: number }
  onOpenSettings: () => void
}) {
  const base = useApiBase()
  const hasSession = useStore((s) => !!s.session.cookie)
  const [est, setEst] = React.useState<AiEstimate | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [force, setForce] = React.useState(false)
  const [showAll, setShowAll] = React.useState(false)
  const job = ai.status?.job
  const mine = job && job.person === p.key
  const profile = ai.results.profiles[p.key]
  const interests = React.useMemo(
    () => interestProfile(p.rows, ai.results),
    [p.rows, ai.results]
  )
  const reelKeys = [...new Set(p.rows.map((r) => r.reelKey))]
  const analyzed = reelKeys
    .map((k) => ai.results.analyses[k])
    .filter(Boolean) as ReelAnalysis[]
  const missing = reelKeys.length - analyzed.length

  const estimate = React.useCallback(
    async (f = force) => {
      setBusy(true)
      try {
        setEst(await estimateAi(p.key, f))
      } catch (e) {
        toast.error(e instanceof Error ? e.message : String(e))
      } finally {
        setBusy(false)
      }
    },
    [p.key, force]
  )
  // Kliknięcie ✨ przy osobie na liście otwiera od razu szacunek (raz na kliknięcie).
  React.useEffect(() => {
    if (autoEstimate.key === p.key && autoEstimate.n > handledAuto) {
      handledAuto = autoEstimate.n
      setTimeout(() => void estimate(), 0)
    }
  }, [autoEstimate, p.key, estimate])

  async function start() {
    setBusy(true)
    try {
      await startAi(
        p.key,
        p.username ? `@${p.username}` : (p.names[0] ?? p.key),
        force
      )
      setEst(null)
      await ai.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const maxShare = Math.max(0.01, ...interests.topics.map((t) => t.share))
  const shown = showAll ? analyzed : analyzed.slice(0, 6)

  return (
    <section className="flex min-w-0 flex-col gap-3 border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <SparklesIcon className="size-4 text-primary" />
        <h3 className="text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">
          Analiza AI — czym się interesuje
        </h3>
        <span className="text-xs text-muted-foreground">
          {analyzed.length}/{reelKeys.length} rolek przeanalizowanych
        </span>
        <div className="ml-auto flex gap-2">
          {!mine && !est && (
            <Button
              size="xs"
              onClick={() => void estimate()}
              disabled={busy || !!job?.running}
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SparklesIcon data-icon="inline-start" />
              )}
              {analyzed.length
                ? missing
                  ? `Dokończ (${missing} nowych)`
                  : "Analizuj ponownie"
                : "Analizuj zebrany ślad"}
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={onOpenSettings}
            aria-label="Ustawienia silnika AI"
            title="Ustawienia silnika AI"
          >
            <CpuIcon />
          </Button>
        </div>
      </div>

      {job?.running && !mine && (
        <p className="text-xs text-muted-foreground">
          Trwa analiza {job.label} — ta osoba poczeka w kolejce, aż tamta się
          skończy.
        </p>
      )}
      {!hasSession && !analyzed.length && (
        <p className="text-xs text-status-warn">
          Bez połączonej sesji IG analiza użyje tylko opisów i zrzutów ekranu —
          połącz sesję, żeby pobrać wideo, klatki i mowę.
        </p>
      )}

      {est && !mine && (
        <EstimateBox
          est={est}
          starting={busy}
          force={force}
          setForce={(v) => {
            setForce(v)
            void estimate(v)
          }}
          onStart={() => void start()}
          onCancel={() => setEst(null)}
        />
      )}

      {mine && job && (
        <div className="flex flex-col gap-2 border p-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {job.running ? (
              <Spinner />
            ) : (
              <CheckCircle2Icon className="size-4 text-status-good" />
            )}
            <b className="text-sm tnum">
              {job.done}/{job.total} rolek
            </b>
            {job.running ? (
              <span>
                {job.current ? <>@{job.current.owner || "?"} · </> : null}
                <span className="text-primary">{job.step}</span>
              </span>
            ) : (
              <span>
                {job.error
                  ? `błąd: ${job.error}`
                  : `zakończono${job.failed ? `, ${job.failed} błędów` : ""}`}
              </span>
            )}
            <span className="ml-auto text-muted-foreground tnum">
              minęło {fmtDuration(job.elapsed).slice(1)}
              {job.running && <> · zostało {fmtDuration(job.eta)}</>}
            </span>
            {job.running && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void stopAi().then(() => ai.refresh())}
                disabled={job.stopRequested}
              >
                <SquareIcon data-icon="inline-start" />
                {job.stopRequested ? "Kończę rolkę…" : "Stop"}
              </Button>
            )}
          </div>
          <Progress
            value={job.total ? (job.done / job.total) * 100 : 100}
            className="h-1"
          />
          <ul className="flex max-h-28 flex-col gap-0.5 overflow-y-auto text-[11px]">
            {job.log
              .slice(-8)
              .reverse()
              .map((l, i) => (
                <li
                  key={i}
                  className={cn(
                    l.level === "error" && "text-status-bad",
                    l.level === "warn" && "text-status-warn",
                    l.level === "ok" && "text-foreground",
                    l.level === "info" && "text-muted-foreground"
                  )}
                >
                  {new Date(l.at).toLocaleTimeString("pl-PL")} {l.msg}
                </li>
              ))}
          </ul>
        </div>
      )}

      {analyzed.length > 0 && (
        <>
          {profile?.summary && (
            <div className="flex flex-col gap-1.5 border-l-2 border-primary pl-3">
              <p className="text-sm">{profile.summary}</p>
              {profile.interests.length > 0 && (
                <ul className="flex flex-wrap gap-1.5">
                  {profile.interests.map((x) => (
                    <li
                      key={x.label}
                      className="border bg-muted/50 px-2 py-0.5 text-xs"
                      title={x.evidence}
                    >
                      {x.label}
                    </li>
                  ))}
                </ul>
              )}
              <span className="text-[10px] text-muted-foreground">
                podsumowanie modelu {profile.model} z {profile.reels} rolek ·{" "}
                {new Date(profile.at).toLocaleString("pl-PL")}
                {profile.formats.length > 0 && (
                  <> · lubi formy: {profile.formats.join(", ")}</>
                )}{" "}
                · to próbka z karty Znajomi, nie pełny obraz
              </span>
            </div>
          )}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="flex flex-col gap-1.5">
              <h4 className="text-xs font-semibold">
                Tematy (ważone: komentarz 2×, polubienie 1×)
              </h4>
              <ul className="flex flex-col gap-1">
                {interests.topics.slice(0, 10).map((t) => (
                  <li
                    key={t.id}
                    className="grid grid-cols-[10rem_1fr_6.5rem] items-center gap-2 text-xs"
                  >
                    <span className="truncate">{t.label}</span>
                    <span
                      className="h-2 bg-primary/70"
                      style={{ width: `${(t.share / maxShare) * 100}%` }}
                    />
                    <span
                      className="text-right text-muted-foreground tnum"
                      title={`${t.reels} rolek; ${t.lift.toFixed(1)}× częściej niż średnio w bazie`}
                    >
                      {Math.round(t.share * 100)}%
                      {t.lift >= 1.5 && analyzed.length >= 3 && (
                        <b className="ml-1 text-status-good">
                          {t.lift.toFixed(1)}×
                        </b>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              <span className="text-[10px] text-muted-foreground">
                „2.1×” = ten temat pojawia się u tej osoby ponad 2 razy częściej
                niż średnio we wszystkich przeanalizowanych rolkach — to ją
                wyróżnia.
              </span>
            </div>
            {interests.tags.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <h4 className="text-xs font-semibold">Najczęstsze tagi</h4>
                <div className="flex flex-wrap gap-1">
                  {interests.tags.map((t) => (
                    <span
                      key={t.tag}
                      className="border px-1.5 py-0.5"
                      style={{ fontSize: `${Math.min(14, 10 + t.n * 1.5)}px` }}
                    >
                      {t.tag}
                      {t.n > 1 && (
                        <span className="text-muted-foreground"> ×{t.n}</span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {(interests.brands.length > 0 || interests.places.length > 0) && (
            <div className="grid gap-4 sm:grid-cols-2">
              {[
                { title: "Marki i logo w rolkach", list: interests.brands },
                { title: "Miejsca w rolkach", list: interests.places },
              ]
                .filter((x) => x.list.length > 0)
                .map((x) => (
                  <div key={x.title} className="flex flex-col gap-1.5">
                    <h4 className="text-xs font-semibold">{x.title}</h4>
                    <div className="flex flex-wrap gap-1">
                      {x.list.map((e) => (
                        <span
                          key={e.label}
                          className="border px-1.5 py-0.5 text-xs"
                          title={`${e.reels} rolek, waga aktywności ${e.weight}`}
                        >
                          {e.label}
                          {e.reels > 1 && (
                            <span className="text-muted-foreground">
                              {" "}
                              ×{e.reels}
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
            </div>
          )}

          {analyzed.length >= 3 && (
            <ReelGroupsBox
              key={`${p.key}-${analyzed.length}`}
              person={p.key}
              results={ai.results}
              compact
            />
          )}

          <div className="flex flex-col gap-2">
            <h4 className="text-xs font-semibold">Przeanalizowane rolki</h4>
            <ul className="flex flex-col divide-y">
              {shown.map((a) => (
                <li key={a.reelKey} className="flex gap-3 py-2 text-xs">
                  <div className="flex shrink-0 gap-0.5">
                    {base !== null &&
                      a.frames
                        .slice(0, 3)
                        .map((f) => (
                          <img
                            key={f}
                            src={frameUrl(base, a.reelKey, f)}
                            alt="Klatka z rolki"
                            loading="lazy"
                            className="h-20 w-11 border object-cover"
                          />
                        ))}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-x-2">
                      <b>@{a.owner || "?"}</b>
                      <TopicChips a={a} labels={ai.results.topics} />
                      {a.link && (
                        <button
                          className="inline-flex items-center gap-0.5 text-muted-foreground hover:underline"
                          onClick={() => void openExternal(a.link)}
                        >
                          rolka <ArrowUpRightIcon className="size-3" />
                        </button>
                      )}
                    </span>
                    {a.summary && <span>{a.summary}</span>}
                    {a.tags.length > 0 && (
                      <span className="text-muted-foreground">
                        {a.tags
                          .map((t) => `#${t.replace(/\s+/g, "")}`)
                          .join(" ")}
                      </span>
                    )}
                    {((a.brands?.length ?? 0) > 0 ||
                      (a.places?.length ?? 0) > 0 ||
                      (a.objects?.length ?? 0) > 0) && (
                      <span className="text-muted-foreground">
                        {[
                          a.places?.length && `📍 ${a.places.join(", ")}`,
                          a.brands?.length && `marki: ${a.brands.join(", ")}`,
                          a.objects?.length && `widać: ${a.objects.join(", ")}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                    <span className="text-[10px] text-muted-foreground">
                      {[
                        a.music && `♪ ${a.music}`,
                        !a.places?.length && a.location && `📍 ${a.location}`,
                        a.takenAt &&
                          `opublikowana ${new Date(a.takenAt).toLocaleDateString("pl-PL")}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      {" · "}
                      {a.engine}
                      {a.sources.frames > 0
                        ? ` · ${a.sources.frames} klatek`
                        : a.sources.screenshot
                          ? " · zrzut ekranu"
                          : a.sources.thumb
                            ? " · miniatura"
                            : ""}
                      {` · pewność ${Math.round(a.confidence * 100)}%`}
                    </span>
                    {a.ocr && (
                      <details>
                        <summary className="cursor-pointer text-muted-foreground">
                          <ScanTextIcon className="mr-1 inline size-3 align-[-2px]" />
                          tekst z klatek
                        </summary>
                        <p className="mt-1 border-l pl-2 whitespace-pre-line">
                          {a.ocr}
                        </p>
                      </details>
                    )}
                    {a.transcript && (
                      <details>
                        <summary className="cursor-pointer text-muted-foreground">
                          <FileAudioIcon className="mr-1 inline size-3 align-[-2px]" />
                          transkrypcja ({a.transcript.split(/\s+/).length} słów)
                        </summary>
                        <p className="mt-1 border-l pl-2 italic">
                          {a.transcript}
                        </p>
                      </details>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {analyzed.length > 6 && (
              <Button
                size="xs"
                variant="ghost"
                className="self-start"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll
                  ? "Pokaż mniej"
                  : `Pokaż wszystkie (${analyzed.length})`}
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  )
}
