/* „Baza znajomych”: wszystkie konta, o których moduł emulatora coś zebrał, i karta każdej osoby. */

import * as React from "react"
import {
  ArrowUpRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  HeartIcon,
  LayersIcon,
  PrinterIcon,
  MessageCircleIcon,
  MonitorSmartphoneIcon,
  RefreshCwIcon,
  Repeat2Icon,
  ScanSearchIcon,
  SearchIcon,
  SparklesIcon,
  CpuIcon,
  UsersIcon,
} from "lucide-react"

import { IgImage } from "@/components/ig-image"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useNow } from "@/hooks/use-now"
import { analyze } from "@/lib/actions"
import {
  activityCsv,
  activityRows,
  buildPeople,
  fetchComments,
  fetchItems,
  fetchPeople,
  takePendingPerson,
  type EmuComments,
  type EmuItem,
  type PersonSummary,
} from "@/lib/emulator"
import { downloadText } from "@/lib/exporters"
import { openExternal } from "@/lib/runtime"
import { navigate, useStore } from "@/lib/store"
import { cn } from "@/lib/utils"
import {
  AiPersonSection,
  AiSettings,
  TopicChips,
  useAi,
  type AiState,
} from "@/views/ai-panel"
import { CommentSearch } from "@/views/comment-search"
import { PersonReport } from "@/views/person-report"
import { ReelGroupsBox } from "@/views/reel-groups"
import { ActivityLine, Heatmap } from "@/views/emulator-extras"

/* --------------------------------- Pomocnicze --------------------------------- */

function ago(iso: string, now: number) {
  if (!iso) return "—"
  const m = Math.round((now - Date.parse(iso)) / 60000)
  if (m < 1) return "przed chwilą"
  if (m < 60) return `${m} min temu`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} godz. temu`
  const d = Math.round(h / 24)
  return d < 30 ? `${d} dni temu` : new Date(iso).toLocaleDateString("pl-PL")
}

const fmtDT = (s: string) =>
  s
    ? new Date(s).toLocaleString("pl-PL", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—"

function Avatar({ p, size = "size-9" }: { p: PersonSummary; size?: string }) {
  const profile = useStore((s) =>
    p.username ? s.profiles[p.username]?.data?.profile : undefined
  )
  const letter = (p.fullName || p.username || p.names[0] || "?")
    .replace(/^@/, "")[0]
    ?.toUpperCase()
  return profile?.avatar ? (
    <IgImage
      src={profile.avatar}
      className={cn(size, "shrink-0 rounded-full object-cover")}
      fallback={<span>{letter}</span>}
    />
  ) : (
    <span
      className={cn(
        size,
        "flex shrink-0 items-center justify-center rounded-full bg-muted font-heading font-semibold",
        !p.username && "text-status-warn"
      )}
    >
      {letter}
    </span>
  )
}

const title = (p: PersonSummary) =>
  p.username ? `@${p.username}` : (p.names[0] ?? p.key)

function Counts({ p, className }: { p: PersonSummary; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 text-[11px] text-muted-foreground tnum",
        className
      )}
    >
      <span className="inline-flex items-center gap-0.5" title="polubienia">
        <HeartIcon className="size-3 text-status-bad" />
        {p.likes}
      </span>
      <span className="inline-flex items-center gap-0.5" title="komentarze">
        <MessageCircleIcon className="size-3 text-status-warn" />
        {p.comments}
      </span>
      <span className="inline-flex items-center gap-0.5" title="udostępnienia">
        <Repeat2Icon className="size-3 text-status-good" />
        {p.shares}
      </span>
    </span>
  )
}

/* ------------------------------------ Lista ------------------------------------ */

type Sort = "last" | "most" | "name"

function PeopleList({
  people,
  selected,
  onSelect,
  onAnalyze,
  aiDone,
}: {
  people: PersonSummary[]
  selected: string | null
  onSelect: (k: string) => void
  onAnalyze: (k: string) => void
  aiDone: Record<string, unknown>
}) {
  const now = useNow(true, 60000)
  const [q, setQ] = React.useState("")
  const [sort, setSort] = React.useState<Sort>("last")
  const [only, setOnly] = React.useState<"all" | "comments" | "unresolved">(
    "all"
  )
  const needle = q.trim().toLowerCase().replace(/^@/, "")
  const list = people
    .filter(
      (p) =>
        !needle ||
        p.username.includes(needle) ||
        p.fullName.toLowerCase().includes(needle) ||
        p.names.some((n) => n.toLowerCase().includes(needle))
    )
    .filter((p) =>
      only === "comments"
        ? p.comments > 0
        : only === "unresolved"
          ? !p.username
          : true
    )
    .sort((a, b) =>
      sort === "name"
        ? title(a).localeCompare(title(b))
        : sort === "most"
          ? b.rows.length - a.rows.length || b.last.localeCompare(a.last)
          : b.last.localeCompare(a.last)
    )

  return (
    <aside className="flex min-h-0 flex-col border bg-card">
      <div className="flex flex-col gap-2 border-b p-3">
        <div className="relative">
          <SearchIcon className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Szukaj: nick, imię…"
            className="h-8 pl-7 text-xs"
          />
        </div>
        <div className="flex gap-2 text-xs">
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
            className="h-7 flex-1 border bg-background px-1.5"
            aria-label="Sortowanie"
          >
            <option value="last">Ostatnio aktywni</option>
            <option value="most">Najwięcej interakcji</option>
            <option value="name">Alfabetycznie</option>
          </select>
          <select
            value={only}
            onChange={(e) => setOnly(e.target.value as typeof only)}
            className="h-7 flex-1 border bg-background px-1.5"
            aria-label="Filtr"
          >
            <option value="all">Wszyscy</option>
            <option value="comments">Z komentarzami</option>
            <option value="unresolved">Bez nicku</option>
          </select>
        </div>
        <span className="text-[11px] text-muted-foreground">
          {list.length} z {people.length} kont
        </span>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {list.map((p) => (
          <li key={p.key} className="group relative">
            <button
              onClick={() => onSelect(p.key)}
              className={cn(
                "flex w-full items-center gap-2.5 border-b px-3 py-2 text-left hover:bg-muted/60",
                selected === p.key && "bg-muted",
                p.empty && "opacity-60"
              )}
            >
              <Avatar p={p} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-baseline gap-1.5">
                  <span className="truncate text-sm font-semibold">
                    {title(p)}
                  </span>
                  {!p.username && (
                    <span
                      className="text-xs text-status-warn"
                      title="Nick nierozpoznany"
                    >
                      ?
                    </span>
                  )}
                </span>
                <span className="truncate text-[11px] text-muted-foreground">
                  {p.fullName ||
                    p.names.filter((n) => n !== p.username).join(", ") ||
                    " "}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-0.5">
                {p.empty ? (
                  <span className="text-[11px] text-muted-foreground">
                    brak aktywności
                  </span>
                ) : (
                  <Counts p={p} />
                )}
                {!p.empty && (
                  <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                    {aiDone[p.key] ? (
                      <SparklesIcon
                        className="size-3 text-primary"
                        aria-label="przeanalizowana"
                      />
                    ) : null}
                    {ago(p.last, now)}
                  </span>
                )}
              </span>
            </button>
            {!p.empty && (
              <Button
                size="xs"
                className="absolute top-1/2 right-2 hidden -translate-y-1/2 shadow group-hover:inline-flex"
                onClick={() => onAnalyze(p.key)}
                title="Analiza AI zebranego śladu: szacunek czasu i start"
              >
                <SparklesIcon data-icon="inline-start" />
                Analizuj AI
              </Button>
            )}
          </li>
        ))}
        {!list.length && (
          <li className="p-4 text-center text-xs text-muted-foreground">
            Brak pasujących kont.
          </li>
        )}
      </ul>
    </aside>
  )
}

/* ------------------------------------ Karta osoby ------------------------------------ */

function Tile({
  label,
  value,
  sub,
  className,
}: {
  label: string
  value: React.ReactNode
  sub?: React.ReactNode
  className?: string
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border bg-card p-3">
      <span className="text-[10px] font-semibold tracking-widest text-muted-foreground uppercase">
        {label}
      </span>
      <span
        className={cn("font-heading text-2xl font-semibold tnum", className)}
      >
        {value}
      </span>
      {sub && (
        <span className="truncate text-[11px] text-muted-foreground">
          {sub}
        </span>
      )}
    </div>
  )
}

function Section({
  title,
  children,
  className,
}: {
  title: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-2 border bg-card p-4",
        className
      )}
    >
      <h3 className="text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  )
}

function PersonCard({
  p,
  reload,
  ai,
  auto,
  onOpenSettings,
}: {
  p: PersonSummary
  reload: () => void
  ai: AiState
  auto: { key: string; n: number }
  onOpenSettings: () => void
}) {
  const now = useNow(true, 60000)
  const [showReport, setShowReport] = React.useState(false)
  const entry = useStore((s) =>
    p.username ? s.profiles[p.username] : undefined
  )
  const profile = entry?.data?.profile
  const maxAuthor = Math.max(1, ...p.authors.map((a) => a.n))
  const comments = p.rows
    .flatMap((r) => r.comments.map((c) => ({ c, r })))
    .sort((a, b) => (b.c.at ?? "").localeCompare(a.c.at ?? ""))
  const days = React.useMemo(() => {
    const m = new Map<string, typeof p.rows>()
    for (const r of p.rows) {
      const d = new Date(r.time).toLocaleDateString("pl-PL", {
        weekday: "long",
        day: "numeric",
        month: "long",
      })
      m.set(d, [...(m.get(d) ?? []), r])
    }
    return [...m.entries()]
  }, [p])

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* Nagłówek */}
      <header className="flex flex-wrap items-center gap-4 border bg-card p-4">
        <Avatar p={p} size="size-16 text-2xl" />
        <div className="min-w-0 flex-1">
          <h2 className="font-heading text-3xl font-semibold">
            {title(p)}
            {!p.username && (
              <span className="ml-2 text-base text-status-warn">
                nick nierozpoznany
              </span>
            )}
          </h2>
          <p className="text-sm text-muted-foreground">
            {profile?.fullName || p.fullName || "—"}
            {p.names.filter((n) => n !== p.username).length > 0 && (
              <>
                {" "}
                · na ekranie IG:{" "}
                {p.names.filter((n) => n !== p.username).join(", ")}
              </>
            )}
          </p>
          {profile && (
            <p className="mt-0.5 text-xs text-muted-foreground tnum">
              {profile.followers?.toLocaleString("pl-PL") ?? "?"} obserwujących
              · {profile.following?.toLocaleString("pl-PL") ?? "?"} obserwuje ·{" "}
              {profile.posts?.toLocaleString("pl-PL") ?? "?"} postów
              {profile.private ? " · prywatne" : ""}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {p.username && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void openExternal(`https://www.instagram.com/${p.username}/`)
              }
            >
              <ExternalLinkIcon data-icon="inline-start" />
              Profil IG
            </Button>
          )}
          {p.username && (
            <Button
              size="xs"
              variant="outline"
              disabled={entry?.status === "loading"}
              onClick={() =>
                entry?.data
                  ? navigate("overview", p.username)
                  : void analyze(p.username, { focus: false })
              }
            >
              {entry?.status === "loading" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <ScanSearchIcon data-icon="inline-start" />
              )}
              {entry?.data ? "Otwórz analizę" : "Analizuj profil"}
            </Button>
          )}
          {!p.empty && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                downloadText(
                  `znajomy-${p.username || "nieznany"}-${new Date().toISOString().slice(0, 10)}.csv`,
                  activityCsv(p.rows),
                  "text/csv"
                )
              }
            >
              <DownloadIcon data-icon="inline-start" />
              CSV
            </Button>
          )}
          {!p.empty && (
            <Button
              size="xs"
              variant={showReport ? "secondary" : "outline"}
              onClick={() => setShowReport((v) => !v)}
            >
              <PrinterIcon data-icon="inline-start" />
              Raport
            </Button>
          )}
        </div>
      </header>
      {showReport && (
        <PersonReport
          key={p.key}
          p={p}
          ai={ai.results}
          profile={profile ?? null}
          onClose={() => setShowReport(false)}
        />
      )}

      {p.empty ? (
        <Section title="Aktywność">
          <p className="text-sm text-muted-foreground">
            Ta osoba jest na liście obserwowanych, ale program nie zauważył
            jeszcze jej polubień ani komentarzy w karcie Znajomi.
          </p>
        </Section>
      ) : (
        <>
          {/* Liczby */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            <Tile
              label="Polubienia"
              value={p.likes}
              className="text-status-bad"
            />
            <Tile
              label="Komentarze"
              value={p.comments}
              className="text-status-warn"
            />
            <Tile
              label="Udostępnienia"
              value={p.shares}
              className="text-status-good"
            />
            <Tile
              label="Rolek"
              value={p.reels}
              sub={`${p.authors.length} różnych autorów`}
            />
            <Tile
              label="Ostatnio"
              value={<span className="text-base">{ago(p.last, now)}</span>}
              sub={fmtDT(p.last)}
            />
            <Tile
              label="Pierwszy raz"
              value={<span className="text-base">{ago(p.first, now)}</span>}
              sub={fmtDT(p.first)}
            />
          </div>

          <AiPersonSection
            key={p.key}
            p={p}
            ai={ai}
            autoEstimate={auto}
            onOpenSettings={onOpenSettings}
          />

          <div className="grid gap-4 xl:grid-cols-2">
            <Section title="Czyje rolki lubi najczęściej">
              <ul className="flex flex-col gap-1.5">
                {p.authors.slice(0, 10).map((a) => (
                  <li
                    key={a.owner}
                    className="grid grid-cols-[9rem_1fr_2rem] items-center gap-2 text-xs"
                  >
                    <button
                      className="truncate text-left hover:underline"
                      onClick={() =>
                        void openExternal(
                          `https://www.instagram.com/${a.owner}/`
                        )
                      }
                    >
                      @{a.owner}
                    </button>
                    <span
                      className="h-2 bg-status-bad/70"
                      style={{ width: `${(a.n / maxAuthor) * 100}%` }}
                    />
                    <span className="text-right text-muted-foreground tnum">
                      {a.n}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
            <Section title="Kiedy jest aktywna (dzień × godzina)">
              <Heatmap dates={p.rows.map((r) => r.time)} />
            </Section>
          </div>

          {comments.length > 0 && (
            <Section title={`Komentarze (${comments.length})`}>
              <ul className="flex flex-col divide-y">
                {comments.map(({ c, r }, i) => (
                  <li key={i} className="flex flex-col gap-0.5 py-2 text-sm">
                    <q className="italic">{c.text}</q>
                    <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      <span className="tnum">
                        {c.at
                          ? `${c.approx ? "ok. " : ""}${fmtDT(c.at)}`
                          : "czas nieznany"}
                      </span>
                      <span>pod rolką @{r.owner || "?"}</span>
                      {r.link && (
                        <button
                          className="inline-flex items-center gap-0.5 hover:underline"
                          onClick={() => void openExternal(r.link)}
                        >
                          {r.link.replace(/^https:\/\/www\./, "")}
                          <ArrowUpRightIcon className="size-3" />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section title={`Historia (${p.rows.length})`}>
            <ol className="flex flex-col gap-3">
              {days.map(([day, list]) => (
                <li key={day}>
                  <p className="py-1 text-xs font-semibold capitalize">{day}</p>
                  <ul className="ml-1 flex flex-col gap-2 border-l pl-3">
                    {list.map((r) => (
                      <li key={r.key} className="relative">
                        <span className="absolute top-1.5 -left-[17px] size-2 rounded-full bg-status-bad" />
                        <ActivityLine
                          row={r}
                          showPerson={false}
                          onLinkSaved={reload}
                        />
                        {ai.results.analyses[r.reelKey] && (
                          <div className="mt-0.5 flex flex-col gap-0.5 pl-[3.1rem] text-[11px]">
                            <TopicChips
                              a={ai.results.analyses[r.reelKey]}
                              labels={ai.results.topics}
                            />
                            {ai.results.analyses[r.reelKey].summary && (
                              <span className="text-muted-foreground">
                                {ai.results.analyses[r.reelKey].summary}
                              </span>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </Section>
        </>
      )}
    </div>
  )
}

/* ------------------------------------- Widok ------------------------------------- */

export function PeopleView() {
  const [items, setItems] = React.useState<EmuItem[] | null>(null)
  const [comments, setComments] = React.useState<EmuComments>({})
  const [directory, setDirectory] = React.useState<Record<string, string>>({})
  const [withEmpty, setWithEmpty] = React.useState(false)
  const [selected, setSelected] = React.useState<string | null>(() =>
    takePendingPerson()
  )
  const [error, setError] = React.useState("")
  const ai = useAi()
  const [showAi, setShowAi] = React.useState<false | "engine" | "prompts">(
    false
  )
  const [showSearch, setShowSearch] = React.useState(false)
  const [showGroups, setShowGroups] = React.useState(false)
  const [auto, setAuto] = React.useState({ key: "", n: 0 })
  const analyzePerson = (k: string) => {
    setSelected(k)
    setAuto((a) => ({ key: k, n: a.n + 1 }))
  }

  const load = React.useCallback(async () => {
    try {
      const [it, cm, dir] = await Promise.all([
        fetchItems(),
        fetchComments(),
        fetchPeople(),
      ])
      setItems(it)
      setComments(cm)
      setDirectory(dir)
      setError("")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setItems((x) => x ?? [])
    }
  }, [])
  React.useEffect(() => {
    const first = setTimeout(() => void load(), 0)
    const t = setInterval(() => void load(), 20000)
    return () => {
      clearTimeout(first)
      clearInterval(t)
    }
  }, [load])

  const people = React.useMemo(
    () =>
      items
        ? buildPeople(activityRows(items, comments), directory, withEmpty)
        : [],
    [items, comments, directory, withEmpty]
  )
  const active =
    people.find((p) => p.key === selected) ??
    people
      .filter((p) => !p.empty)
      .sort((a, b) => b.last.localeCompare(a.last))[0]
  const stats = React.useMemo(() => {
    const act = people.filter((p) => !p.empty)
    return {
      people: act.length,
      likes: act.reduce((n, p) => n + p.likes, 0),
      comments: act.reduce((n, p) => n + p.comments, 0),
      reels: new Set(act.flatMap((p) => p.rows.map((r) => r.reelKey))).size,
    }
  }, [people])

  /** Kto ze znajomych (nick) był przy rolce — do widoku grup całej bazy. */
  const likers = React.useMemo(() => {
    const m = new Map<string, string[]>()
    for (const i of items ?? []) {
      if (!i.username) continue
      const l = m.get(i.reelKey) ?? []
      if (!l.includes(i.username)) l.push(i.username)
      m.set(i.reelKey, l)
    }
    return m
  }, [items])

  if (!items) return <Spinner className="m-8" />

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 xl:p-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <h1 className="font-heading text-2xl font-semibold">
            Baza znajomych
          </h1>
          <p className="text-sm text-muted-foreground">
            Konta, o których emulator coś zebrał: polubienia, komentarze,
            udostępnienia i kiedy.
          </p>
        </div>
        <div className="flex gap-5 text-sm tnum">
          <span>
            <b className="font-heading text-xl">{stats.people}</b> kont
          </span>
          <span>
            <b className="font-heading text-xl text-status-bad">
              {stats.likes}
            </b>{" "}
            polubień
          </span>
          <span>
            <b className="font-heading text-xl text-status-warn">
              {stats.comments}
            </b>{" "}
            komentarzy
          </span>
          <span>
            <b className="font-heading text-xl">{stats.reels}</b> rolek
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs lg:ml-auto">
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={withEmpty}
              onChange={(e) => setWithEmpty(e.target.checked)}
            />
            pokaż obserwowanych bez aktywności ({Object.keys(directory).length})
          </label>
          <Button
            size="xs"
            variant={showSearch ? "secondary" : "outline"}
            onClick={() => setShowSearch((v) => !v)}
          >
            <SearchIcon data-icon="inline-start" />
            Szukaj w komentarzach
          </Button>
          <Button
            size="xs"
            variant={showGroups ? "secondary" : "outline"}
            onClick={() => setShowGroups((v) => !v)}
            disabled={!Object.keys(ai.results.analyses).length}
            title="Grupy podobnych rolek w całej bazie (z analiz AI)"
          >
            <LayersIcon data-icon="inline-start" />
            Grupy rolek
          </Button>
          <Button
            size="xs"
            variant={showAi === "prompts" ? "secondary" : "outline"}
            onClick={() =>
              setShowAi((v) => (v === "prompts" ? false : "prompts"))
            }
          >
            <SparklesIcon data-icon="inline-start" />
            Instrukcje AI
          </Button>
          <Button
            size="xs"
            variant={showAi === "engine" ? "secondary" : "outline"}
            onClick={() =>
              setShowAi((v) => (v === "engine" ? false : "engine"))
            }
          >
            <CpuIcon data-icon="inline-start" />
            Silnik AI
            <span
              className={cn(
                "size-1.5 rounded-full",
                ai.status?.tools.ollama.ok && ai.status.tools.ollama.model
                  ? "bg-status-good"
                  : ai.status
                    ? "bg-status-warn"
                    : "bg-muted-foreground"
              )}
            />
            {ai.status?.job?.running && (
              <span className="tnum">
                {ai.status.job.done}/{ai.status.job.total}
              </span>
            )}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={() => void load()}
            aria-label="Odśwież"
          >
            <RefreshCwIcon />
          </Button>
        </div>
      </div>
      {error && <p className="text-xs text-status-bad">Silnik: {error}</p>}
      {showAi && (
        <AiSettings
          key={showAi}
          ai={ai}
          initialTab={showAi}
          onClose={() => setShowAi(false)}
        />
      )}
      {showGroups && (
        <section className="max-h-[60vh] overflow-y-auto border bg-card p-4">
          <ReelGroupsBox
            autoLoad
            results={ai.results}
            likers={likers}
            onPerson={(k) =>
              setSelected(people.some((p) => p.key === k) ? k : `?${k}`)
            }
          />
        </section>
      )}
      {showSearch && items && (
        <CommentSearch
          items={items}
          comments={comments}
          ai={ai.results}
          onClose={() => setShowSearch(false)}
          onPerson={(k) =>
            setSelected(people.some((p) => p.key === k) ? k : `?${k}`)
          }
        />
      )}

      {!people.length ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon />
            </EmptyMedia>
            <EmptyTitle>Baza jest pusta</EmptyTitle>
            <EmptyDescription>
              Uruchom przeglądanie Rolki → Znajomi w zakładce Emulator — każda
              osoba, którą program zauważy, pojawi się tutaj.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" onClick={() => navigate("emulator")}>
            <MonitorSmartphoneIcon data-icon="inline-start" />
            Przejdź do emulatora
          </Button>
        </Empty>
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
          <PeopleList
            people={people}
            selected={active?.key ?? null}
            onSelect={setSelected}
            onAnalyze={analyzePerson}
            aiDone={ai.results.profiles}
          />
          <div className="min-h-0 overflow-y-auto">
            {active && (
              <PersonCard
                p={active}
                reload={() => void load()}
                ai={ai}
                auto={auto}
                onOpenSettings={() => setShowAi("engine")}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
