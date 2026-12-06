/* Grupy podobnych rolek (treść): dla jednej osoby albo całej bazy. Backend: /api/ai/groups. */

import * as React from "react"
import { ArrowUpRightIcon, LayersIcon, RefreshCwIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useApiBase } from "@/hooks/use-api-base"
import {
  fetchReelGroups,
  frameUrl,
  type AiResults,
  type ReelGroups,
} from "@/lib/reel-ai"
import { openExternal } from "@/lib/runtime"

export function ReelGroupsBox({
  person = "",
  results,
  likers,
  onPerson,
  compact = false,
  autoLoad = false,
}: {
  /** Klucz osoby; pusty = wszystkie przeanalizowane rolki. */
  person?: string
  results: AiResults
  /** Kto ze znajomych polubił rolkę (dla widoku całej bazy). */
  likers?: Map<string, string[]>
  onPerson?: (key: string) => void
  compact?: boolean
  /** Policz od razu po otwarciu (widok całej bazy). */
  autoLoad?: boolean
}) {
  const base = useApiBase()
  const [data, setData] = React.useState<ReelGroups | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [open, setOpen] = React.useState<number | null>(null)

  const load = React.useCallback(async () => {
    setBusy(true)
    try {
      setData(await fetchReelGroups(person))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [person])
  React.useEffect(() => {
    if (!autoLoad) return
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [autoLoad, load])

  if (!data)
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button
          size="xs"
          variant="outline"
          onClick={() => void load()}
          disabled={busy}
        >
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <LayersIcon data-icon="inline-start" />
          )}
          Pokaż grupy podobnych rolek
        </Button>
        <span className="text-muted-foreground">
          rolki o tym samym (miejsce, marka, rodzaj treści) zebrane razem
        </span>
      </div>
    )

  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <LayersIcon className="size-3.5 text-primary" />
        <h4 className="font-semibold">Grupy podobnych rolek</h4>
        <span className="text-muted-foreground">
          {data.groups.length}{" "}
          {data.groups.length === 1
            ? "grupa"
            : [2, 3, 4].includes(data.groups.length % 10) &&
                ![12, 13, 14].includes(data.groups.length % 100)
              ? "grupy"
              : "grup"}{" "}
          z {data.total} rolek
          {data.ungrouped > 0 && <> · {data.ungrouped} bez pary</>} ·{" "}
          {data.method === "embeddings"
            ? `po znaczeniu (${data.model})`
            : "po słowach i tagach"}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          className="ml-auto"
          onClick={() => void load()}
          disabled={busy}
          aria-label="Przelicz grupy"
          title="Przelicz grupy"
        >
          {busy ? <Spinner /> : <RefreshCwIcon />}
        </Button>
      </div>
      {data.note && <p className="text-muted-foreground">{data.note}</p>}
      {data.skipped > 0 && (
        <p className="text-muted-foreground">
          Policzono {data.total} najnowszych rolek ({data.skipped} starszych
          pominięto).
        </p>
      )}
      {!data.groups.length && (
        <p className="text-muted-foreground">
          {data.total < 2
            ? "Za mało przeanalizowanych rolek."
            : "Brak wyraźnie podobnych rolek — każda jest o czymś innym."}
        </p>
      )}
      <ul className="flex flex-col divide-y border">
        {data.groups.slice(0, compact ? 6 : 40).map((g, i) => {
          const isOpen = open === i
          const reels = g.reels.map((k) => results.analyses[k]).filter(Boolean)
          const people = likers
            ? [...new Set(g.reels.flatMap((k) => likers.get(k) ?? []))]
            : []
          return (
            <li key={i} className="flex flex-col gap-1.5 p-2">
              <button
                className="flex items-center gap-2 text-left"
                onClick={() => setOpen(isOpen ? null : i)}
              >
                <span className="flex shrink-0 gap-0.5">
                  {base !== null &&
                    reels.slice(0, 4).map((a) =>
                      a.frames[0] ? (
                        <img
                          key={a.reelKey}
                          src={frameUrl(base, a.reelKey, a.frames[0])}
                          alt=""
                          loading="lazy"
                          className="h-10 w-6 border object-cover"
                        />
                      ) : null
                    )}
                </span>
                <span className="min-w-0 flex-1">
                  <b className="text-sm">{g.label}</b>
                  <span className="block truncate text-muted-foreground">
                    {g.size} rolek
                    {g.topics.length > 0 &&
                      ` · ${g.topics.map((t) => t.label).join(", ")}`}
                    {people.length > 0 &&
                      ` · znajomi: ${people.slice(0, 4).map((p) => `@${p}`).join(", ")}${people.length > 4 ? ` +${people.length - 4}` : ""}`}
                  </span>
                </span>
                <span
                  className="text-muted-foreground tnum"
                  title="Średnie podobieństwo rolek w grupie (0–1)"
                >
                  {g.cohesion.toFixed(2)}
                </span>
              </button>
              {isOpen && (
                <div className="flex flex-col gap-1 border-l-2 border-primary/50 pl-2">
                  {(g.brands.length > 0 ||
                    g.places.length > 0 ||
                    g.tags.length > 0) && (
                    <span className="text-muted-foreground">
                      {[
                        g.places.length && `📍 ${g.places.join(", ")}`,
                        g.brands.length && `marki: ${g.brands.join(", ")}`,
                        g.tags.length && `tagi: ${g.tags.join(", ")}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                  <ul className="flex flex-col gap-0.5">
                    {reels.map((a) => (
                      <li key={a.reelKey} className="flex gap-2">
                        <b className="shrink-0">@{a.owner || "?"}</b>
                        <span className="min-w-0 flex-1 truncate">
                          {a.summary || a.caption || "(bez opisu)"}
                        </span>
                        {likers && onPerson && (
                          <span className="shrink-0">
                            {(likers.get(a.reelKey) ?? []).slice(0, 3).map((l) => (
                              <button
                                key={l}
                                className="ml-1 text-muted-foreground hover:underline"
                                onClick={() => onPerson(l)}
                              >
                                @{l}
                              </button>
                            ))}
                          </span>
                        )}
                        {a.link && (
                          <button
                            className="inline-flex shrink-0 items-center text-muted-foreground hover:underline"
                            onClick={() => void openExternal(a.link)}
                          >
                            rolka <ArrowUpRightIcon className="size-3" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
