/* Panel „Automatyczne sprawdzanie” w widoku Zmiany obserwujących: lista kont, harmonogram, powiadomienia. */

import * as React from "react"
import { BellIcon, PauseIcon, PlayIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { Panel } from "@/components/profile-parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { askNotify, notifyState, type NotifyState } from "@/lib/notify"
import { navigate, useStore } from "@/lib/store"
import { cn } from "@/lib/utils"
import type { ListKind } from "@/lib/watch"
import {
  addAutoEntry,
  removeAutoEntry,
  resumeAuto,
  runAutoCheck,
  setAutoEnabled,
  setAutoEntryEnabled,
  setAutoNotify,
  syncAutoFromServer,
  useAuto,
} from "@/lib/watch-auto"
import {
  agoWords,
  DEFAULT_EVERY_HOURS,
  DEFAULT_LIMIT,
  EVERY_OPTIONS,
  everyLabel,
  inWords,
  LIMIT_OPTIONS,
  nextRunAt,
  upcoming,
  type AutoEntry,
} from "@/lib/watch-auto-core"

const LIST_LABEL: Record<ListKind, string> = { followers: "obserwujący", following: "obserwowani" }

const clock = (t: number) => new Date(t).toLocaleString("pl-PL", { weekday: "short", hour: "2-digit", minute: "2-digit" })

/** Odświeża „za 3 godz.” i „2 godz. temu” co pół minuty. */
function useNow() {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])
  return now
}

function LastResult({ e, now }: { e: AutoEntry; now: number }) {
  if (!e.last) return <span>jeszcze nie sprawdzane</span>
  const f = e.last.change.followers
  const g = e.last.change.following
  return (
    <span className="tnum">
      ostatnio {agoWords(now - Date.parse(e.last.at))}:{" "}
      {e.last.first ? (
        "pierwszy raport"
      ) : (
        <>
          {f && (
            <>
              <b className="text-status-good">+{f.added}</b> <b className="text-status-bad">−{f.removed}</b>
            </>
          )}
          {g && (
            <span className="text-muted-foreground">
              {f && " · "}obserwowani +{g.added} −{g.removed}
            </span>
          )}
        </>
      )}
    </span>
  )
}

function EntryRow({ e, now, onSelect }: { e: AutoEntry; now: number; onSelect: (u: string) => void }) {
  const running = useAuto((s) => s.running)
  const serverAt = useAuto((s) => s.serverLast[e.username])
  const paused = useAuto((s) => s.pausedUntil)
  const enabled = useAuto((s) => s.enabled)
  const next = nextRunAt(e, serverAt)
  const busy = running === e.username
  return (
    <li className={cn("flex flex-col gap-0.5 py-1.5", !e.enabled && "opacity-60")}>
      <div className="flex items-center gap-1">
        <button className="min-w-0 flex-1 truncate text-left font-semibold hover:underline" onClick={() => onSelect(e.username)}>
          @{e.username}
        </button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Sprawdź teraz @${e.username}`}
          title="Sprawdź teraz"
          disabled={!!running}
          onClick={() => void runAutoCheck(e.username)}
        >
          {busy ? <Spinner /> : <RefreshCwIcon />}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={e.enabled ? `Wstrzymaj @${e.username}` : `Wznów @${e.username}`}
          title={e.enabled ? "Wstrzymaj to konto" : "Wznów to konto"}
          onClick={() => setAutoEntryEnabled(e.username, !e.enabled)}
        >
          {e.enabled ? <PauseIcon /> : <PlayIcon />}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Usuń @${e.username} z automatycznego sprawdzania`}
          title="Usuń z automatycznego sprawdzania (raporty zostają)"
          onClick={() => removeAutoEntry(e.username)}
        >
          <Trash2Icon />
        </Button>
      </div>
      <div className="text-muted-foreground">
        {everyLabel(e.everyHours)} · {e.lists.map((k) => LIST_LABEL[k]).join(" + ")} · do {e.limit} kont
      </div>
      <div className="flex flex-wrap justify-between gap-x-2">
        <LastResult e={e} now={now} />
        {busy ? (
          <span>sprawdzam…</span>
        ) : e.enabled && enabled && !(paused && paused > now) ? (
          <span className="text-muted-foreground">następne: {inWords(next - now)}</span>
        ) : null}
      </div>
      {e.error && e.failures > 0 && (
        <div className="text-status-warn">
          Nie wyszło ({e.failures}×): {e.error}
        </div>
      )}
    </li>
  )
}

function Status({ now, hasSession }: { now: number; hasSession: boolean }) {
  const s = useAuto((x) => x)
  if (!s.enabled) return <p className="text-muted-foreground">Wyłączone: program nie sprawdza kont sam.</p>
  if (s.running) return <p>Sprawdzam @{s.running}… Postęp widać w panelu aktywności (Ctrl J).</p>
  if (s.pausedUntil && s.pausedUntil > now)
    return (
      <div className="flex flex-col gap-1.5 border border-status-warn/40 p-2 text-status-warn">
        <p>
          Wstrzymane do {clock(s.pausedUntil)}. {s.pauseReason}
        </p>
        <Button size="xs" variant="outline" className="self-start" onClick={resumeAuto}>
          <PlayIcon data-icon="inline-start" />
          Wznów teraz
        </Button>
      </div>
    )
  if (!s.entries.length) return <p className="text-muted-foreground">Dodaj konta, które program ma sprawdzać sam.</p>
  if (!hasSession)
    return (
      <p className="text-status-warn">
        Czeka na sesję IG.{" "}
        <button className="underline" onClick={() => navigate("session")}>
          Połącz konto
        </button>
      </p>
    )
  const next = upcoming(s, s.serverLast)
  if (!next) return <p className="text-muted-foreground">Wszystkie konta są wstrzymane.</p>
  return (
    <p>
      Następne: <b>@{next.entry.username}</b> {inWords(next.at - now)}
    </p>
  )
}

function Notifications() {
  const notify = useAuto((s) => s.notify)
  const [perm, setPerm] = React.useState<NotifyState>(() => notifyState())
  if (perm === "unsupported" || perm === "denied")
    return (
      <p className="text-muted-foreground">
        {perm === "denied" ? "Przeglądarka blokuje powiadomienia systemowe" : "Tu nie ma powiadomień systemowych"}: zmiany
        zobaczysz w programie (komunikat i licznik przy „Zmiany obserwujących”).
      </p>
    )
  if (perm === "default")
    return (
      <Button
        size="xs"
        variant="outline"
        className="self-start"
        onClick={() =>
          void askNotify().then((p) => {
            setPerm(p)
            if (p === "granted") setAutoNotify(true)
          })
        }
      >
        <BellIcon data-icon="inline-start" />
        Włącz powiadomienia systemowe
      </Button>
    )
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1.5">
        <BellIcon className="size-3.5" />
        Powiadomienia systemowe o zmianach
      </span>
      <Switch size="sm" checked={notify} onCheckedChange={setAutoNotify} aria-label="Powiadomienia systemowe" />
    </label>
  )
}

/** Podpowiedzi kont bierze z listy <datalist id="watch-users"> widoku Zmiany obserwujących. */
export function AutoPanel({ initialUser, onSelect }: { initialUser: string; onSelect: (username: string) => void }) {
  const enabled = useAuto((s) => s.enabled)
  const entries = useAuto((s) => s.entries)
  const hasSession = useStore((s) => s.sessions.some((e) => !!e.cookie))
  const now = useNow()
  const [user, setUser] = React.useState("")
  const [every, setEvery] = React.useState(DEFAULT_EVERY_HOURS)
  const [limit, setLimit] = React.useState<number>(DEFAULT_LIMIT)
  const [lists, setLists] = React.useState<Record<ListKind, boolean>>({ followers: true, following: false })

  React.useEffect(() => {
    void syncAutoFromServer(true)
  }, [])

  const add = () => {
    const err = addAutoEntry({
      username: user || initialUser,
      lists: (Object.keys(lists) as ListKind[]).filter((k) => lists[k]),
      limit,
      everyHours: every,
    })
    if (err) toast.error(err)
    else setUser("")
  }

  return (
    <Panel
      title="Automatyczne sprawdzanie"
      description="program sam sprawdza wybrane konta i daje znać o zmianach"
      action={<Switch checked={enabled} onCheckedChange={setAutoEnabled} aria-label="Automatyczne sprawdzanie" />}
    >
      <div className="flex flex-col gap-3 text-xs">
        <Status now={now} hasSession={hasSession} />

        {entries.length > 0 && (
          <ul className="-my-1 flex flex-col divide-y" aria-label="Konta sprawdzane automatycznie">
            {entries.map((e) => (
              <EntryRow key={e.username} e={e} now={now} onSelect={onSelect} />
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-2 border-t pt-3">
          <div className="flex gap-1.5">
            <Input
              list="watch-users"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              placeholder={initialUser ? `@${initialUser.replace(/^@/, "")}` : "konto do sprawdzania"}
              aria-label="Konto do automatycznego sprawdzania"
              className="h-7 min-w-0 flex-1 text-xs"
            />
            <select
              value={every}
              onChange={(e) => setEvery(Number(e.target.value))}
              className="h-7 border bg-background px-1"
              aria-label="Jak często"
            >
              {EVERY_OPTIONS.map((o) => (
                <option key={o.hours} value={o.hours}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {(Object.keys(LIST_LABEL) as ListKind[]).map((k) => (
              <label key={k} className="flex items-center gap-1">
                <input type="checkbox" checked={lists[k]} onChange={(e) => setLists({ ...lists, [k]: e.target.checked })} />
                {LIST_LABEL[k]}
              </label>
            ))}
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="ml-auto h-7 border bg-background px-1"
              aria-label="Limit kont na listę"
            >
              {LIMIT_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  do {n} kont
                </option>
              ))}
            </select>
          </div>
          <Button size="sm" variant="outline" disabled={!(user || initialUser).trim()} onClick={add}>
            <PlusIcon data-icon="inline-start" />
            Dodaj do automatycznego sprawdzania
          </Button>
        </div>

        <Notifications />

        <p className="text-muted-foreground">
          Działa, gdy program jest otwarty (karta przeglądarki albo aplikacja). Po otwarciu nadrabia zaległe
          sprawdzenia, jedno po drugim, z kilkuminutowymi przerwami. Każde sprawdzenie liczy się do dziennego limitu
          konta, a gdy Instagram zaczyna ograniczać zapytania, harmonogram sam się wstrzymuje.
        </p>
      </div>
    </Panel>
  )
}
