/* Edytor instrukcji modelu AI z presetami (wbudowane + własne, eksport/import). */

import * as React from "react"
import {
  CopyPlusIcon,
  DownloadIcon,
  LockIcon,
  PlusIcon,
  RotateCcwIcon,
  SaveIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { downloadText } from "@/lib/exporters"
import {
  applyPreset,
  deletePreset,
  fetchAiStatus,
  fetchPresets,
  fetchPrompts,
  saveAiConfig,
  savePreset,
  type AiPreset,
  type AiPromptFields,
  type AiPrompts,
} from "@/lib/reel-ai"
import { cn } from "@/lib/utils"

interface Draft {
  guide: string
  personGuide: string
  examples: boolean
  customTopics: { label: string; kw: string }[]
  disabledTopics: string[]
}

const toDraft = (c: AiPromptFields, p: AiPrompts): Draft => ({
  guide: c.guide || p.defaults.guide,
  personGuide: c.personGuide || p.defaults.personGuide,
  examples: c.examples,
  customTopics: (c.customTopics ?? []).map((t) => ({
    label: t.label,
    kw: t.kw.join(", "),
  })),
  disabledTopics: [...(c.disabledTopics ?? [])],
})

const toFields = (d: Draft) => ({
  guide: d.guide,
  personGuide: d.personGuide,
  examples: d.examples,
  customTopics: d.customTopics
    .filter((t) => t.label.trim())
    .map((t) => ({
      label: t.label.trim(),
      kw: t.kw
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean),
    })),
  disabledTopics: d.disabledTopics,
})

const same = (a: Draft, b: Draft) =>
  JSON.stringify(toFields(a)) === JSON.stringify(toFields(b))

function Block({
  title,
  hint,
  children,
  action,
}: {
  title: string
  hint?: string
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline gap-2">
        <h4 className="font-semibold">{title}</h4>
        {hint && <span className="text-muted-foreground">{hint}</span>}
        <span className="ml-auto">{action}</span>
      </div>
      {children}
    </div>
  )
}

export function PromptEditor() {
  const [prompts, setPrompts] = React.useState<AiPrompts | null>(null)
  const [presets, setPresets] = React.useState<{
    list: AiPreset[]
    active: string
  }>({ list: [], active: "domyslny" })
  const [saved, setSaved] = React.useState<Draft | null>(null)
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [newName, setNewName] = React.useState<string | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)

  const load = React.useCallback(async () => {
    const [p, s, pl] = await Promise.all([
      fetchPrompts(),
      fetchAiStatus(),
      fetchPresets(),
    ])
    const d = toDraft(s.config, p)
    setPrompts(p)
    setSaved(d)
    setDraft(d)
    setPresets({ list: pl.presets, active: pl.active })
  }, [])
  React.useEffect(() => {
    const t = setTimeout(
      () =>
        void load().catch((e) =>
          toast.error(String(e instanceof Error ? e.message : e))
        ),
      0
    )
    return () => clearTimeout(t)
  }, [load])

  if (!prompts || !draft || !saved) return <Spinner className="m-4" />
  const active = presets.list.find((p) => p.id === presets.active)
  const dirty = !same(draft, saved)
  const activeDraft = active ? toDraft(active, prompts) : null
  const differsFromPreset = activeDraft ? !same(draft, activeDraft) : false
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) =>
    setDraft({ ...draft, [k]: v })

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true)
    try {
      await fn()
      await load()
      toast.success(ok)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const applyDraft = () => saveAiConfig(toFields(draft!))

  const choose = (id: string) => {
    if (
      dirty &&
      !window.confirm(
        "Masz niezapisane zmiany w instrukcjach. Przełączyć preset i je porzucić?"
      )
    )
      return
    void run(() => applyPreset(id), "Wczytano preset")
  }
  const exportPreset = () => {
    const name = active?.name ?? "instrukcje"
    downloadText(
      `preset-ai-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`,
      JSON.stringify(
        { name, note: active?.note ?? "", ...toFields(draft) },
        null,
        2
      ),
      "application/json"
    )
  }
  const importPreset = async (f: File) => {
    try {
      const data = JSON.parse(await f.text())
      if (!data || typeof data !== "object" || !data.name)
        throw new Error("To nie jest plik presetu (brak nazwy).")
      await run(
        () => savePreset({ data }),
        `Zaimportowano preset „${data.name}”`
      )
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="flex flex-col gap-4 text-xs">
      {/* Presety */}
      <div className="flex flex-wrap items-center gap-2 border bg-muted/30 p-2.5">
        <span className="font-semibold">Preset:</span>
        <select
          value={presets.active}
          onChange={(e) => choose(e.target.value)}
          disabled={busy}
          className="h-7 min-w-56 border bg-background px-1.5"
          aria-label="Preset instrukcji"
        >
          <optgroup label="Wbudowane">
            {presets.list
              .filter((p) => p.builtin)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </optgroup>
          {presets.list.some((p) => !p.builtin) && (
            <optgroup label="Moje">
              {presets.list
                .filter((p) => !p.builtin)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
          )}
        </select>
        {differsFromPreset && (
          <span className="text-status-warn">zmienione względem presetu</span>
        )}
        {active?.note && (
          <span className="text-muted-foreground">{active.note}</span>
        )}
        <span className="ml-auto flex flex-wrap gap-1.5">
          {active && !active.builtin && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !differsFromPreset}
              onClick={() =>
                void run(async () => {
                  await applyDraft()
                  await savePreset({ id: active.id })
                }, `Zapisano preset „${active.name}”`)
              }
            >
              <SaveIcon data-icon="inline-start" />
              Zapisz w presecie
            </Button>
          )}
          {newName === null ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() =>
                setNewName(
                  active?.builtin ? `${active.name} — moja wersja` : ""
                )
              }
            >
              <CopyPlusIcon data-icon="inline-start" />
              Zapisz jako nowy
            </Button>
          ) : (
            <span className="flex items-center gap-1">
              <Input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Nazwa presetu"
                className="h-7 w-48 text-xs"
                onKeyDown={(e) => e.key === "Escape" && setNewName(null)}
              />
              <Button
                size="xs"
                disabled={busy || !newName.trim()}
                onClick={() =>
                  void run(async () => {
                    await applyDraft()
                    await savePreset({ name: newName! })
                    setNewName(null)
                  }, "Utworzono preset")
                }
              >
                Zapisz
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => setNewName(null)}
                aria-label="Anuluj"
              >
                <XIcon />
              </Button>
            </span>
          )}
          {active && !active.builtin && (
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label="Usuń preset"
              title="Usuń preset"
              onClick={() =>
                window.confirm(`Usunąć preset „${active.name}”?`) &&
                void run(() => deletePreset(active.id), "Usunięto preset")
              }
            >
              <Trash2Icon />
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={exportPreset}
            aria-label="Eksportuj preset do pliku"
            title="Eksportuj do pliku"
          >
            <DownloadIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={() => fileRef.current?.click()}
            aria-label="Importuj preset z pliku"
            title="Importuj z pliku"
          >
            <UploadIcon />
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ""
              if (f) void importPreset(f)
            }}
          />
        </span>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <div className="flex flex-col gap-4">
          <Block
            title="Wskazówki dla modelu — analiza rolki"
            hint={`${draft.guide.length}/4000`}
            action={
              <Button
                size="xs"
                variant="ghost"
                onClick={() => set("guide", prompts.defaults.guide)}
              >
                <RotateCcwIcon data-icon="inline-start" />
                domyślne
              </Button>
            }
          >
            <Textarea
              value={draft.guide}
              onChange={(e) => set("guide", e.target.value)}
              rows={12}
              className="font-mono text-[11px]"
              maxLength={4000}
            />
          </Block>
          <Block
            title="Polecenie — podsumowanie osoby"
            hint={`${draft.personGuide.length}/2000`}
            action={
              <Button
                size="xs"
                variant="ghost"
                onClick={() => set("personGuide", prompts.defaults.personGuide)}
              >
                <RotateCcwIcon data-icon="inline-start" />
                domyślne
              </Button>
            }
          >
            <Textarea
              value={draft.personGuide}
              onChange={(e) => set("personGuide", e.target.value)}
              rows={4}
              className="font-mono text-[11px]"
              maxLength={2000}
            />
          </Block>
          <label className="flex items-center justify-between gap-2">
            <span>
              Dołącz przykładowe odpowiedzi{" "}
              <span className="text-muted-foreground">
                (pomagają małym modelom, wydłużają instrukcję)
              </span>
            </span>
            <Switch
              checked={draft.examples}
              onCheckedChange={(v) => set("examples", v)}
            />
          </label>
        </div>

        <div className="flex flex-col gap-4">
          <Block
            title="Tematy"
            hint="kliknij, żeby wyłączyć; model wybiera tylko z włączonych"
          >
            <div className="flex flex-wrap gap-1">
              {prompts.topics
                .filter((t) => !t.custom)
                .map((t) => {
                  const off = draft.disabledTopics.includes(t.id)
                  const locked = t.id === "inne"
                  return (
                    <button
                      key={t.id}
                      disabled={locked}
                      title={
                        t.kw.length
                          ? `słowa: ${t.kw.slice(0, 12).join(", ")}…`
                          : undefined
                      }
                      onClick={() =>
                        set(
                          "disabledTopics",
                          off
                            ? draft.disabledTopics.filter((x) => x !== t.id)
                            : [...draft.disabledTopics, t.id]
                        )
                      }
                      className={cn(
                        "border px-1.5 py-0.5",
                        off
                          ? "text-muted-foreground line-through opacity-60"
                          : "border-primary/40 bg-primary/10",
                        locked && "cursor-default"
                      )}
                    >
                      {t.label}
                    </button>
                  )
                })}
            </div>
          </Block>
          <Block
            title="Własne tematy"
            hint="nazwa + słowa kluczowe po przecinku (zapas bez modelu AI)"
          >
            <ul className="flex flex-col gap-1.5">
              {draft.customTopics.map((t, i) => (
                <li key={i} className="flex gap-1.5">
                  <Input
                    value={t.label}
                    placeholder="np. Wędkarstwo"
                    className="h-7 w-40 text-xs"
                    onChange={(e) =>
                      set(
                        "customTopics",
                        draft.customTopics.map((x, j) =>
                          j === i ? { ...x, label: e.target.value } : x
                        )
                      )
                    }
                  />
                  <Input
                    value={t.kw}
                    placeholder="ryby, wędka, karp, spinning"
                    className="h-7 flex-1 text-xs"
                    onChange={(e) =>
                      set(
                        "customTopics",
                        draft.customTopics.map((x, j) =>
                          j === i ? { ...x, kw: e.target.value } : x
                        )
                      )
                    }
                  />
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Usuń temat"
                    onClick={() =>
                      set(
                        "customTopics",
                        draft.customTopics.filter((_, j) => j !== i)
                      )
                    }
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
            <Button
              size="xs"
              variant="outline"
              className="self-start"
              disabled={draft.customTopics.length >= 15}
              onClick={() =>
                set("customTopics", [
                  ...draft.customTopics,
                  { label: "", kw: "" },
                ])
              }
            >
              <PlusIcon data-icon="inline-start" />
              Dodaj temat
            </Button>
          </Block>

          <details className="border p-2.5">
            <summary className="cursor-pointer font-semibold">
              <LockIcon className="mr-1 inline size-3 align-[-1px]" />
              Stałe części instrukcji (nieedytowalne)
            </summary>
            <div className="mt-2 flex flex-col gap-2 text-muted-foreground">
              <p>
                <b className="text-foreground">Rola i format:</b>{" "}
                {prompts.fixed.role}
              </p>
              <p>
                <b className="text-foreground">
                  Zasady nadrzędne (zawsze na końcu, mają pierwszeństwo):
                </b>{" "}
                {prompts.fixed.guard}
              </p>
              <p>
                <b className="text-foreground">Przy podsumowaniu osoby:</b>{" "}
                {prompts.fixed.personGuard}
              </p>
              <p>
                Format odpowiedzi (tematy z listy, rodzaj, ton) wymusza program
                — model nie może zwrócić innych pól.
              </p>
            </div>
          </details>
          <details className="border p-2.5">
            <summary className="cursor-pointer font-semibold">
              Podgląd: co dokładnie dostaje model (po zapisaniu)
            </summary>
            <pre className="mt-2 max-h-80 overflow-auto bg-muted/40 p-2 text-[10px] whitespace-pre-wrap">
              {`— INSTRUKCJA SYSTEMOWA —\n${prompts.preview.system}\n\n— WIADOMOŚĆ Z ROLKĄ (przykład) —\n${prompts.preview.reel}\n\n— PODSUMOWANIE OSOBY —\n${prompts.preview.person}`}
            </pre>
          </details>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button
          size="xs"
          disabled={busy || !dirty}
          onClick={() =>
            void run(
              applyDraft,
              "Zapisano instrukcje — działają przy kolejnych analizach"
            )
          }
        >
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SaveIcon data-icon="inline-start" />
          )}
          Zastosuj instrukcje
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy || !dirty}
          onClick={() => setDraft(saved)}
        >
          Cofnij zmiany
        </Button>
        <span className="text-muted-foreground">
          Zmiany działają dla nowych analiz. Żeby przeliczyć już przeanalizowane
          rolki, użyj „przeanalizuj wszystkie od nowa” przy osobie.
        </span>
      </div>
    </div>
  )
}
