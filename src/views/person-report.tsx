/* Raport osoby: pobranie jako HTML (samodzielny plik) albo wydruk / zapis do PDF. */

import * as React from "react"
import { DownloadIcon, PrinterIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { useApiBase } from "@/hooks/use-api-base"
import type { PersonSummary } from "@/lib/emulator"
import { downloadText } from "@/lib/exporters"
import { buildPersonReport, reportFileName, type ReportInput } from "@/lib/person-report"
import { fetchReelGroups, frameUrl, type AiResults } from "@/lib/reel-ai"

/** Obraz z backendu jako data: URL (raport ma działać bez programu i internetu). */
async function toDataUrl(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(String(res.status))
  const blob = await res.blob()
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

/** Drukuje HTML w ukrytej ramce — okno drukowania pozwala też „Zapisz jako PDF”. */
function printHtml(html: string) {
  const f = document.createElement("iframe")
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0"
  f.srcdoc = html
  f.onload = () => {
    setTimeout(() => {
      f.contentWindow?.focus()
      f.contentWindow?.print()
      setTimeout(() => f.remove(), 60000)
    }, 300)
  }
  document.body.appendChild(f)
}

export function PersonReport({
  p,
  ai,
  profile,
  onClose,
}: {
  p: PersonSummary
  ai: AiResults
  profile: ReportInput["profile"]
  onClose: () => void
}) {
  const base = useApiBase()
  const [note, setNote] = React.useState("")
  const [withFrames, setWithFrames] = React.useState(true)
  const [withGroups, setWithGroups] = React.useState(true)
  const [busy, setBusy] = React.useState<"" | "html" | "print">("")
  const analyzed = [...new Set(p.rows.map((r) => r.reelKey))].filter((k) => ai.analyses[k])

  async function build(): Promise<string> {
    const thumbs: Record<string, string> = {}
    if (withFrames && base !== null) {
      const keys = analyzed.filter((k) => ai.analyses[k].frames.length).slice(0, 80)
      await Promise.all(
        keys.map(async (k) => {
          try {
            thumbs[k] = await toDataUrl(frameUrl(base, k, ai.analyses[k].frames[0]))
          } catch {
            /* klatka mogła zostać usunięta */
          }
        })
      )
    }
    let groups = null
    if (withGroups && analyzed.length >= 3) {
      try {
        groups = await fetchReelGroups(p.key)
      } catch {
        /* raport bez grup */
      }
    }
    return buildPersonReport({ p, ai, groups, thumbs, profile, note })
  }

  async function run(kind: "html" | "print") {
    setBusy(kind)
    try {
      const html = await build()
      if (kind === "html") {
        downloadText(reportFileName(p), html, "text/html")
        toast.success("Zapisano raport HTML", { description: "Otwórz go w przeglądarce; można go też wydrukować do PDF." })
      } else {
        printHtml(html)
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy("")
    }
  }

  return (
    <section className="flex flex-col gap-3 border border-primary/40 bg-card p-4 text-xs">
      <div className="flex items-center gap-2">
        <PrinterIcon className="size-4 text-primary" />
        <h3 className="text-sm font-semibold">Raport osoby</h3>
        <span className="text-muted-foreground">
          karta, liczby, godziny, autorzy, analiza AI, grupy rolek, komentarze i pełna historia — w jednym pliku
        </span>
        <Button size="icon-xs" variant="ghost" className="ml-auto" onClick={onClose} aria-label="Zamknij raport">
          <XIcon />
        </Button>
      </div>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Notatka na początku raportu (opcjonalnie): cel, sygnatura sprawy, wnioski…"
        rows={3}
        maxLength={3000}
        className="border bg-background p-2 text-xs"
      />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex items-center gap-2">
          <Switch checked={withFrames} onCheckedChange={setWithFrames} />
          klatki z rolek ({analyzed.filter((k) => ai.analyses[k].frames.length).length})
        </label>
        <label className="flex items-center gap-2">
          <Switch checked={withGroups} onCheckedChange={setWithGroups} disabled={analyzed.length < 3} />
          grupy podobnych rolek
        </label>
        <span className="ml-auto flex gap-2">
          <Button size="xs" variant="outline" disabled={!!busy} onClick={() => void run("print")}>
            {busy === "print" ? <Spinner data-icon="inline-start" /> : <PrinterIcon data-icon="inline-start" />}
            Drukuj / PDF
          </Button>
          <Button size="xs" disabled={!!busy} onClick={() => void run("html")}>
            {busy === "html" ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
            Pobierz HTML
          </Button>
        </span>
      </div>
      <p className="text-muted-foreground">
        PDF: w oknie drukowania wybierz „Zapisz jako PDF”. Plik HTML działa offline — klatki są w środku.
      </p>
    </section>
  )
}
