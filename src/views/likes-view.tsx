import * as React from "react"
import {
  DownloadIcon,
  ExternalLinkIcon,
  HeartIcon,
  InfoIcon,
  PlayIcon,
  SquareIcon,
  Trash2Icon,
  UserCheckIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"

import { IgImage } from "@/components/ig-image"
import { PageBody, Panel } from "@/components/profile-parts"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { useNow } from "@/hooks/use-now"
import { fmtCompact } from "@/lib/analysis"
import { downloadText } from "@/lib/exporters"
import {
  byFriend,
  checkReels,
  clearReels,
  exportCsv,
  exportJson,
  friendHits,
  hydrateReels,
  loadFriendsFromSession,
  parseUserList,
  removeReel,
  scanProfiles,
  setFriends,
  stopReels,
  useReels,
  type FriendHit,
} from "@/lib/reels"
import { openExternal } from "@/lib/runtime"
import { navigate, useStore } from "@/lib/store"
import { cn } from "@/lib/utils"

/* --------------------------------- Pomocnicze -------------------------------- */

function ReelLink({ url, label }: { url: string; label?: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(e) => {
        e.preventDefault()
        void openExternal(url)
      }}
      className="inline-flex min-w-0 items-center gap-1 underline-offset-2 hover:underline"
      title={url}
    >
      <span className="truncate">{label ?? url.replace(/^https:\/\/www\./, "")}</span>
      <ExternalLinkIcon className="size-3 shrink-0 opacity-60" />
    </a>
  )
}

function Via({ via }: { via: FriendHit["via"] }) {
  return (
    <span className="inline-flex gap-1">
      {via.includes("lista") && (
        <Badge variant="outline" className="px-1 text-[10px]" title="Znaleziony na liście polubień rolki i na liście znajomych">
          lista
        </Badge>
      )}
      {via.includes("ig") && (
        <Badge variant="secondary" className="px-1 text-[10px]" title="Instagram sam wskazał go jako obserwowanego, który polubił (Lubi to: …)">
          IG
        </Badge>
      )}
    </span>
  )
}

const refsFromText = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /instagram\.com\/|^[A-Za-z0-9_-]{5,60}$/.test(s))

/* ---------------------------------- Znajomi ---------------------------------- */

function FriendsPanel() {
  const friends = useReels((s) => s.friends)
  const account = useStore((s) => s.session.account)
  const order = useStore((s) => s.order)
  const listJob = useStore((s) => s.jobs.find((j) => j.kind === "list" && j.status === "running" && j.target === account))
  const [text, setText] = React.useState("")
  return (
    <Panel
      title="Znajomi"
      description="Z kim porównywać polubienia. Domyślnie: konta obserwowane przez Twoje konto sesji — tych IG pokazuje jako „Lubi to: …”."
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <UsersIcon className="size-4 text-muted-foreground" />
          {friends ? (
            <span>
              <span className="tnum font-semibold">{friends.users.length.toLocaleString("pl-PL")}</span> kont ·{" "}
              <span className="text-muted-foreground">{friends.source}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">Brak listy — liczą się tylko osoby wskazane przez IG.</span>
          )}
          {friends && (
            <Button size="icon-xs" variant="ghost" className="ml-auto" onClick={() => setFriends([], "")} aria-label="Wyczyść listę znajomych">
              <XIcon />
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="xs" disabled={!account || !!listJob} onClick={() => void loadFriendsFromSession()}>
            {listJob ? <Spinner data-icon="inline-start" /> : <UserCheckIcon data-icon="inline-start" />}
            {account ? `Pobierz obserwowanych @${account}` : "Połącz sesję IG"}
          </Button>
          <Button size="xs" variant="outline" disabled={!order.length} onClick={() => setFriends(order, "profile z sesji badawczej")}>
            Użyj profili z sesji ({order.length})
          </Button>
        </div>
        <div className="flex flex-col gap-2">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            placeholder="…albo wklej listę kont (@nick, link do profilu, po przecinku lub w liniach)"
            className="text-xs"
          />
          <div className="flex gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!parseUserList(text).length}
              onClick={() => {
                setFriends(parseUserList(text), "wklejona lista")
                setText("")
              }}
            >
              Ustaw wklejoną listę ({parseUserList(text).length})
            </Button>
            {friends && (
              <Button
                size="xs"
                variant="ghost"
                disabled={!parseUserList(text).length}
                onClick={() => {
                  setFriends([...friends.users, ...parseUserList(text)], `${friends.source} + wklejone`)
                  setText("")
                }}
              >
                Dopisz do obecnej
              </Button>
            )}
          </div>
        </div>
      </div>
    </Panel>
  )
}

/* ---------------------------------- Źródła ---------------------------------- */

function SourcePanel() {
  const run = useReels((s) => s.run)
  const cookie = useStore((s) => s.session.cookie)
  const order = useStore((s) => s.order)
  const now = useNow(run.running)
  const [links, setLinks] = React.useState("")
  const [profiles, setProfiles] = React.useState("")
  const [perProfile, setPerProfile] = React.useState(12)
  const refs = refsFromText(links)
  const users = parseUserList(profiles)

  return (
    <Panel
      title="Rolki do sprawdzenia"
      description="Dla każdej rolki pobieramy listę polubień (z Twojej sesji IG) i szukamy w niej znajomych. Między rolkami losowa pauza 2–8 s."
    >
      <div className="flex flex-col gap-3 text-sm">
        {!cookie && (
          <Alert>
            <InfoIcon />
            <AlertTitle>Wymagana sesja IG</AlertTitle>
            <AlertDescription>
              Listy polubień są widoczne tylko po zalogowaniu.{" "}
              <button className="underline" onClick={() => navigate("session")}>
                Połącz konto
              </button>{" "}
              (najlepiej pomocnicze — to scraping przez sesję, IG może zablokować konto).
            </AlertDescription>
          </Alert>
        )}
        <Tabs defaultValue="links">
          <TabsList>
            <TabsTrigger value="links">Linki do rolek</TabsTrigger>
            <TabsTrigger value="profiles">Rolki profili</TabsTrigger>
          </TabsList>
          <TabsContent value="links" className="flex flex-col gap-2 pt-2">
            <Textarea
              value={links}
              onChange={(e) => setLinks(e.target.value)}
              rows={5}
              placeholder={"https://www.instagram.com/reel/KOD/\nhttps://www.instagram.com/reel/INNY/\n(z telefonu: Udostępnij → Kopiuj link)"}
              className="font-mono text-xs"
            />
            <Button
              size="xs"
              className="w-fit"
              disabled={!cookie || run.running || !refs.length}
              onClick={() => void checkReels(refs.map((ref) => ({ ref, source: "link" })))}
            >
              <HeartIcon data-icon="inline-start" />
              Sprawdź polubienia ({refs.length})
            </Button>
          </TabsContent>
          <TabsContent value="profiles" className="flex flex-col gap-2 pt-2">
            <Textarea
              value={profiles}
              onChange={(e) => setProfiles(e.target.value)}
              rows={4}
              placeholder="@konto1, @konto2… — ich ostatnie rolki zostaną sprawdzone"
              className="text-xs"
            />
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                Rolek na profil
                <Input
                  type="number"
                  min={1}
                  max={60}
                  value={perProfile}
                  onChange={(e) => setPerProfile(Math.min(60, Math.max(1, Number(e.target.value) || 1)))}
                  className="h-7 w-16 text-xs"
                />
              </label>
              <Button size="xs" variant="ghost" disabled={!order.length} onClick={() => setProfiles(order.map((u) => "@" + u).join("\n"))}>
                Wstaw profile z sesji
              </Button>
              <Button
                size="xs"
                className="ml-auto"
                disabled={!cookie || run.running || !users.length}
                onClick={() => void scanProfiles(users, perProfile)}
              >
                <PlayIcon data-icon="inline-start" />
                Skanuj {users.length ? `${users.length} × ${perProfile}` : ""}
              </Button>
            </div>
          </TabsContent>
        </Tabs>

        {(run.running || run.total > 0) && (
          <div className="flex flex-col gap-2 border-t pt-3" aria-live="polite">
            <div className="flex items-center gap-2 text-xs">
              {run.running ? <Spinner className="size-3.5" /> : null}
              <span className="tnum">
                {run.done}/{run.total}
              </span>
              <span className="min-w-0 truncate text-muted-foreground">
                {run.running
                  ? run.waitingUntil
                    ? `pauza ${Math.max(0, Math.ceil((run.waitingUntil - now) / 1000))} s (ochrona przed limitem)`
                    : run.current
                  : run.stopReason
                    ? `zatrzymano: ${run.stopReason}`
                    : "zakończono"}
              </span>
              {run.running && (
                <Button size="xs" variant="outline" className="ml-auto" onClick={stopReels}>
                  <SquareIcon data-icon="inline-start" />
                  Zatrzymaj
                </Button>
              )}
            </div>
            <Progress value={(run.done / Math.max(1, run.total)) * 100} className="h-1" />
            {run.failed.length > 0 && (
              <ul className="flex flex-col gap-0.5 text-xs text-status-bad">
                {run.failed.slice(-5).map((f, i) => (
                  <li key={i} className="truncate" title={`${f.ref}: ${f.message}`}>
                    {f.ref}: {f.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Panel>
  )
}

/* ---------------------------------- Wyniki ---------------------------------- */

function ByFriend({ filter }: { filter: string }) {
  const records = useReels((s) => s.records)
  const order = useReels((s) => s.order)
  const friends = useReels((s) => s.friends)
  const rows = React.useMemo(() => byFriend({ records, order, friends }), [records, order, friends])
  const q = filter.trim().toLowerCase().replace(/^@/, "")
  const shown = q ? rows.filter((r) => r.username.includes(q) || r.reels.some((x) => x.owner.includes(q))) : rows
  if (!shown.length) {
    return <p className="py-6 text-center text-sm text-muted-foreground">Nikt ze znajomych nie polubił sprawdzonych rolek.</p>
  }
  return (
    <ul className="divide-y">
      {shown.map((f) => (
        <li key={f.username} className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:gap-4">
          <div className="flex w-48 shrink-0 items-baseline gap-2">
            <button className="truncate font-semibold hover:underline" onClick={() => void openExternal(`https://www.instagram.com/${f.username}/`)}>
              @{f.username}
            </button>
            <span className="tnum text-xs text-muted-foreground">{f.reels.length} ♥</span>
          </div>
          <ul className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
            {f.reels.map((r) => (
              <li key={r.code} className="flex min-w-0 items-center gap-2">
                <ReelLink url={r.url} />
                <span className="shrink-0 text-muted-foreground">@{r.owner}</span>
                {r.takenAt && <span className="shrink-0 text-muted-foreground">{new Date(r.takenAt).toLocaleDateString("pl-PL")}</span>}
                <Via via={r.via} />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

function ByReel({ filter }: { filter: string }) {
  const records = useReels((s) => s.records)
  const order = useReels((s) => s.order)
  const friends = useReels((s) => s.friends)
  const set = React.useMemo(() => new Set(friends?.users ?? []), [friends])
  const q = filter.trim().toLowerCase().replace(/^@/, "")
  const items = order
    .map((c) => records[c])
    .filter(Boolean)
    .map((rec) => ({ rec, hits: friendHits(rec, set) }))
    .filter(({ rec, hits }) => !q || rec.reel.owner.includes(q) || rec.reel.code.toLowerCase().includes(q) || hits.some((h) => h.username.includes(q)))
  if (!items.length) return <p className="py-6 text-center text-sm text-muted-foreground">Brak sprawdzonych rolek.</p>
  return (
    <ul className="divide-y">
      {items.map(({ rec, hits }) => (
        <li key={rec.reel.code || rec.reel.id} className="flex gap-3 py-2.5">
          <IgImage src={rec.reel.thumb} className="h-20 w-14 shrink-0 object-cover" />
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
              <span className="font-semibold">@{rec.reel.owner || "?"}</span>
              <ReelLink url={rec.reel.url} />
              <span className="text-muted-foreground">
                {rec.reel.likesHidden ? "licznik ukryty" : `${fmtCompact(rec.likerCount)} ♥`}
                {rec.reel.playCount != null && ` · ${fmtCompact(rec.reel.playCount)} odtw.`}
                {rec.truncated && ` · pobrano ${rec.likers.length} polubień`}
              </span>
              <span className="text-muted-foreground">źródło: {rec.source}</span>
            </div>
            {rec.reel.caption && <p className="line-clamp-1 text-muted-foreground">{rec.reel.caption}</p>}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn("font-semibold", hits.length ? "text-status-good" : "text-muted-foreground")}>
                {hits.length ? `Polubili (${hits.length}):` : "Brak znajomych wśród polubień"}
              </span>
              {hits.map((h) => (
                <span key={h.username} className="inline-flex items-center gap-1 border px-1.5 py-0.5">
                  @{h.username}
                  <Via via={h.via} />
                </span>
              ))}
            </div>
          </div>
          <Button size="icon-xs" variant="ghost" onClick={() => removeReel(rec.reel.code || rec.reel.id)} aria-label="Usuń rolkę z wyników">
            <Trash2Icon />
          </Button>
        </li>
      ))}
    </ul>
  )
}

function Results() {
  const records = useReels((s) => s.records)
  const order = useReels((s) => s.order)
  const friends = useReels((s) => s.friends)
  const [filter, setFilter] = React.useState("")
  const total = order.length
  const snapshot = { records, order, friends }
  const friendCount = React.useMemo(() => byFriend({ records, order, friends }).length, [records, order, friends])
  const stamp = new Date().toISOString().slice(0, 10)

  return (
    <Panel
      title="Kto co polubił"
      description={`${total} sprawdzonych rolek · ${friendCount} znajomych z polubieniami`}
      action={
        <div className="flex gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={!total}
            onClick={() => {
              downloadText(`polubienia-rolek-${stamp}.csv`, exportCsv(snapshot), "text/csv")
              toast.success("Zapisano CSV")
            }}
          >
            <DownloadIcon data-icon="inline-start" />
            CSV
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!total}
            onClick={() => downloadText(`polubienia-rolek-${stamp}.json`, JSON.stringify(exportJson(snapshot), null, 2), "application/json")}
          >
            JSON
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!total}
            onClick={() => {
              if (confirm("Usunąć wszystkie zapisane wyniki polubień rolek?")) clearReels()
            }}
          >
            <Trash2Icon data-icon="inline-start" />
            Wyczyść
          </Button>
        </div>
      }
    >
      <Tabs defaultValue="friend">
        <div className="flex flex-wrap items-center gap-2">
          <TabsList>
            <TabsTrigger value="friend">Wg znajomego</TabsTrigger>
            <TabsTrigger value="reel">Wg rolki</TabsTrigger>
          </TabsList>
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtruj: @konto, autor, kod rolki…"
            className="ml-auto h-8 w-64 text-xs"
            aria-label="Filtruj wyniki"
          />
        </div>
        <TabsContent value="friend">
          <ByFriend filter={filter} />
        </TabsContent>
        <TabsContent value="reel">
          <ByReel filter={filter} />
        </TabsContent>
      </Tabs>
    </Panel>
  )
}

/* ----------------------------------- Widok ----------------------------------- */

export function LikesView() {
  const hydrated = useReels((s) => s.hydrated)
  React.useEffect(() => void hydrateReels(), [])
  return (
    <PageBody>
      <div>
        <h1 className="font-heading text-2xl font-semibold">Polubienia rolek</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Kto z Twoich znajomych polubił jaką rolkę — z linkiem do każdej rolki. Instagram pokazuje polubienia zalogowanym
          (chyba że autor ukrył licznik), a przy rolce wskazuje obserwowanych, którzy ją polubili. Tego, kto rolkę{" "}
          <em>obejrzał</em>, Instagram nie udostępnia nikomu poza zbiorczym licznikiem — ten moduł zbiera wyłącznie polubienia.
        </p>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <SourcePanel />
        <FriendsPanel />
      </div>
      {hydrated ? <Results /> : <Spinner className="mx-auto" />}
    </PageBody>
  )
}
