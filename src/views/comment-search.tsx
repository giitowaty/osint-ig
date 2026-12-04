/* Wyszukiwarka po zebranych komentarzach (i opcjonalnie opisach / transkrypcjach rolek). */

import * as React from "react"
import {
  ArrowUpRightIcon,
  DownloadIcon,
  MessageCircleIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useNow } from "@/hooks/use-now"
import type { EmuComments, EmuItem } from "@/lib/emulator"
import { csv, downloadText } from "@/lib/exporters"
import type { AiResults } from "@/lib/reel-ai"
import { openExternal } from "@/lib/runtime"

type Kind = "komentarz" | "opis rolki" | "transkrypcja" | "streszczenie AI"

interface Hit {
  kind: Kind
  username: string
  text: string
  at: string | null
  approx: boolean
  reelKey: string
  owner: string
  link: string
}

/** Małe litery bez polskich znaków, znak po znaku — indeksy zgadzają się z oryginałem (podświetlanie). */
const foldChar = (c: string) =>
  c === "ł" || c === "Ł"
    ? "l"
    : (c.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")[0] ?? c)
const fold = (s: string) => Array.from(s, foldChar).join("")

/** „słowo "cała fraza" -wyklucz” → wymagane / wykluczone fragmenty. */
export function parseQuery(q: string): { need: string[]; not: string[] } {
  const need: string[] = []
  const not: string[] = []
  for (const m of q.matchAll(/(-?)"([^"]+)"|(-?)(\S+)/g)) {
    const neg = (m[1] || m[3]) === "-"
    const term = fold((m[2] ?? m[4] ?? "").trim())
    if (!term) continue
    ;(neg ? not : need).push(term)
  }
  return { need, not }
}

export function matches(text: string, q: { need: string[]; not: string[] }) {
  const t = fold(text)
  return q.need.every((n) => t.includes(n)) && !q.not.some((n) => t.includes(n))
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const chars = Array.from(text)
  const f = chars.map(foldChar).join("")
  const mark = new Array(chars.length).fill(false)
  for (const term of terms) {
    let i = f.indexOf(term)
    while (i >= 0 && term) {
      for (let j = i; j < i + term.length; j++) mark[j] = true
      i = f.indexOf(term, i + term.length)
    }
  }
  const out: React.ReactNode[] = []
  let buf = ""
  let on = false
  chars.forEach((c, i) => {
    if (mark[i] !== on) {
      if (buf)
        out.push(
          on ? (
            <mark key={i} className="bg-status-warn/30 text-foreground">
              {buf}
            </mark>
          ) : (
            buf
          )
        )
      buf = ""
      on = mark[i]
    }
    buf += c
  })
  if (buf)
    out.push(
      on ? (
        <mark key="end" className="bg-status-warn/30 text-foreground">
          {buf}
        </mark>
      ) : (
        buf
      )
    )
  return <>{out}</>
}

const fmtDT = (s: string) =>
  new Date(s).toLocaleString("pl-PL", {
    day: "numeric",
    month: "short",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })

export function CommentSearch({
  items,
  comments,
  ai,
  onPerson,
  onClose,
}: {
  items: EmuItem[]
  comments: EmuComments
  ai: AiResults
  onPerson: (key: string) => void
  onClose: () => void
}) {
  const [q, setQ] = React.useState("")
  const [who, setWho] = React.useState("")
  const [days, setDays] = React.useState(0)
  const [withReels, setWithReels] = React.useState(false)

  const all = React.useMemo(() => {
    const reel = new Map<
      string,
      { owner: string; link: string; caption: string; likers: string[] }
    >()
    for (const i of items) {
      const r = reel.get(i.reelKey) ?? {
        owner: i.owner,
        link: i.link,
        caption: i.caption,
        likers: [],
      }
      if (i.link && !r.link) r.link = i.link
      const name = i.username || i.actor
      if (!r.likers.includes(name)) r.likers.push(name)
      reel.set(i.reelKey, r)
    }
    const hits: Hit[] = []
    for (const [reelKey, list] of Object.entries(comments)) {
      const r = reel.get(reelKey)
      for (const c of list) {
        hits.push({
          kind: "komentarz",
          username: c.username,
          text: c.text,
          at: c.at ?? c.firstSeenAt,
          approx: c.approx || !c.at,
          reelKey,
          owner: r?.owner ?? "",
          link: r?.link ?? "",
        })
      }
    }
    const reelHits: Hit[] = []
    for (const [reelKey, r] of reel) {
      const a = ai.analyses[reelKey]
      const base = {
        username: "",
        at: a?.takenAt ?? null,
        approx: false,
        reelKey,
        owner: a?.owner || r.owner,
        link: a?.link || r.link,
      }
      const cap = a?.caption || r.caption
      if (cap) reelHits.push({ ...base, kind: "opis rolki", text: cap })
      if (a?.transcript)
        reelHits.push({ ...base, kind: "transkrypcja", text: a.transcript })
      if (a?.summary)
        reelHits.push({ ...base, kind: "streszczenie AI", text: a.summary })
    }
    const people = [...new Set(hits.map((h) => h.username))].sort()
    return { hits, reelHits, reel, people }
  }, [items, comments, ai])

  const query = React.useMemo(() => parseQuery(q), [q])
  const now = useNow(true, 60000)
  const since = days ? now - days * 86400000 : 0
  const results = React.useMemo(() => {
    const pool = withReels ? [...all.hits, ...all.reelHits] : all.hits
    return pool
      .filter(
        (h) =>
          !who ||
          h.username === who ||
          (h.kind !== "komentarz" &&
            all.reel.get(h.reelKey)?.likers.includes(who))
      )
      .filter((h) => !since || (h.at && Date.parse(h.at) >= since))
      .filter((h) => matches(h.text, query))
      .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
  }, [all, withReels, who, since, query])

  const exportCsv = () =>
    downloadText(
      `wyszukiwanie-${new Date().toISOString().slice(0, 10)}.csv`,
      csv([
        [
          "rodzaj",
          "osoba",
          "treść",
          "czas",
          "przybliżony",
          "autor rolki",
          "link",
        ],
        ...results.map((h) => [
          h.kind,
          h.username,
          h.text,
          h.at ?? "",
          h.approx ? "tak" : "",
          h.owner,
          h.link,
        ]),
      ]),
      "text/csv"
    )

  return (
    <section className="flex max-h-[60vh] min-h-0 flex-col gap-3 border bg-card p-4 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <MessageCircleIcon className="size-4 text-status-warn" />
        <h2 className="text-sm font-semibold">Szukaj w komentarzach</h2>
        <span className="text-muted-foreground">
          {all.hits.length} komentarzy od {all.people.length} osób
        </span>
        <span className="ml-auto flex gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={!results.length}
            onClick={exportCsv}
          >
            <DownloadIcon data-icon="inline-start" />
            CSV ({results.length})
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={onClose}
            aria-label="Zamknij wyszukiwarkę"
          >
            <XIcon />
          </Button>
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-64 flex-1">
          <SearchIcon className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder='np. wakacje   "gdzie to jest"   -spam'
            className="h-8 pl-7 text-xs"
          />
        </div>
        <select
          value={who}
          onChange={(e) => setWho(e.target.value)}
          className="h-8 border bg-background px-1.5"
          aria-label="Osoba"
        >
          <option value="">Wszystkie osoby</option>
          {all.people.map((p) => (
            <option key={p} value={p}>
              @{p}
            </option>
          ))}
        </select>
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="h-8 border bg-background px-1.5"
          aria-label="Okres"
        >
          <option value={0}>Cały okres</option>
          <option value={1}>Ostatnia doba</option>
          <option value={7}>7 dni</option>
          <option value={30}>30 dni</option>
        </select>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={withReels}
            onChange={(e) => setWithReels(e.target.checked)}
          />
          także opisy, transkrypcje i streszczenia rolek
        </label>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Wielkość liter i polskie znaki nie mają znaczenia. Kilka słów =
        wszystkie muszą wystąpić; „cudzysłów” = dokładna fraza; minus = wyklucz.
      </p>

      <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
        {results.slice(0, 300).map((h, i) => {
          const r = all.reel.get(h.reelKey)
          return (
            <li key={i} className="flex flex-col gap-0.5 py-2">
              <span className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                {h.kind === "komentarz" ? (
                  <button
                    className="font-semibold text-foreground hover:underline"
                    onClick={() => onPerson(h.username)}
                    title="Otwórz kartę osoby"
                  >
                    @{h.username}
                  </button>
                ) : (
                  <span className="border px-1 text-[10px]">{h.kind}</span>
                )}
                {h.at && (
                  <span className="tnum">
                    {h.approx ? "ok. " : ""}
                    {fmtDT(h.at)}
                  </span>
                )}
                <span>
                  {h.kind === "komentarz" ? "pod rolką" : "rolka"} @
                  {h.owner || "?"}
                </span>
                {h.link && (
                  <button
                    className="inline-flex items-center gap-0.5 hover:underline"
                    onClick={() => void openExternal(h.link)}
                  >
                    link <ArrowUpRightIcon className="size-3" />
                  </button>
                )}
                {h.kind !== "komentarz" && r && r.likers.length > 0 && (
                  <span>
                    · znajomi:{" "}
                    {r.likers.slice(0, 5).map((l) => (
                      <button
                        key={l}
                        className="mr-1 hover:underline"
                        onClick={() => onPerson(l)}
                      >
                        @{l}
                      </button>
                    ))}
                  </span>
                )}
              </span>
              <span
                className={h.kind === "komentarz" ? "text-sm" : "line-clamp-3"}
              >
                <Highlight text={h.text} terms={query.need} />
              </span>
            </li>
          )
        })}
        {!results.length && (
          <li className="p-4 text-center text-muted-foreground">
            {q ? "Nic nie znaleziono." : "Brak zebranych komentarzy."}
          </li>
        )}
        {results.length > 300 && (
          <li className="p-2 text-center text-muted-foreground">
            Pokazano 300 z {results.length} — zawęź wyszukiwanie albo pobierz
            CSV.
          </li>
        )}
      </ul>
    </section>
  )
}
