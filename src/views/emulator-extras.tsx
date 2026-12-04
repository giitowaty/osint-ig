/* Zakładka emulatora: harmonogram, słownik „imię → nick” i oś czasu polubień. */

import * as React from "react"
import { BookUserIcon, CalendarClockIcon, PlayIcon, SaveIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { Panel } from "@/components/profile-parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { useNow } from "@/hooks/use-now"
import {
  buildDirectoryFromSession,
  clearDirectory,
  fetchDirectory,
  fetchSchedule,
  groupByFriend,
  personKey,
  personLabel,
  runScheduleNow,
  saveSchedule,
  setAlias,
  type EmuDirectory,
  type EmuItem,
  type EmuSchedule,
  type EmuScheduleConfig,
  type EmuStatus,
} from "@/lib/emulator"
import { openExternal } from "@/lib/runtime"
import { useStore } from "@/lib/store"
import { cn } from "@/lib/utils"

const fmtDT = (s: string) => new Date(s).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
const fmtT = (s: string) => new Date(s).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" })
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

function inMinutes(ms: number) {
  if (ms <= 0) return "za chwilę"
  const m = Math.round(ms / 60000)
  return m < 60 ? `za ${m} min` : `za ${Math.floor(m / 60)} h ${m % 60} min`
}

/* ---------------------------------- Harmonogram ---------------------------------- */

export function SchedulePanel({ status }: { status: EmuStatus | null }) {
  const [sch, setSch] = React.useState<EmuSchedule | null>(null)
  const [draft, setDraft] = React.useState<EmuScheduleConfig | null>(null)
  const [saving, setSaving] = React.useState(false)
  const now = useNow(true)

  React.useEffect(() => {
    let alive = true
    const load = () =>
      fetchSchedule()
        .then((s) => {
          if (!alive) return
          setSch(s)
          setDraft((d) => d ?? s.config)
        })
        .catch(() => {})
    const first = setTimeout(load, 0)
    const t = setInterval(load, 5000)
    return () => {
      alive = false
      clearTimeout(first)
      clearInterval(t)
    }
  }, [])

  if (!sch || !draft) return <Panel title="Harmonogram">{<Spinner />}</Panel>
  const set = <K extends keyof EmuScheduleConfig>(k: K, v: EmuScheduleConfig[K]) => setDraft({ ...draft, [k]: v })
  const num = (k: keyof EmuScheduleConfig, lo: number, hi: number) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set(k, Math.min(hi, Math.max(lo, Number(e.target.value) || lo)) as never)
  const dirty = JSON.stringify(draft) !== JSON.stringify(sch.config)
  const save = async (patch: Partial<EmuScheduleConfig> = {}) => {
    setSaving(true)
    try {
      const s = await saveSchedule({ ...draft, ...patch })
      setSch(s)
      setDraft(s.config)
      toast.success(s.config.enabled ? "Harmonogram zapisany i włączony" : "Harmonogram zapisany")
    } catch (e) {
      toast.error(errMsg(e))
    } finally {
      setSaving(false)
    }
  }
  const devices = status?.devices.filter((d) => d.state === "device") ?? []
  const avds = status?.avds ?? []

  return (
    <Panel
      title="Harmonogram"
      description="Przegląd Rolki → Znajomi wykonywany automatycznie co jakiś czas — także gdy nie patrzysz. Działa, dopóki działa OSINT-IG (okno aplikacji / npm start)."
      action={<CalendarClockIcon className="size-4 text-muted-foreground" />}
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 font-medium">
            <Switch checked={sch.config.enabled} disabled={saving} onCheckedChange={(v) => void save({ enabled: v })} />
            {sch.config.enabled ? "Włączony" : "Wyłączony"}
          </label>
          <span className="text-xs text-muted-foreground">
            {sch.busy ? (
              <span className="inline-flex items-center gap-1">
                <Spinner className="size-3" /> {sch.phase || "w trakcie"}
              </span>
            ) : sch.config.enabled && sch.nextAt ? (
              <>
                następny przegląd {fmtDT(sch.nextAt)} ({inMinutes(Date.parse(sch.nextAt) - now)})
                {!sch.inWindow && " · teraz poza godzinami pracy"}
              </>
            ) : (
              "—"
            )}
          </span>
          <span className="ml-auto text-xs text-muted-foreground tnum">
            dziś: {sch.todayScanned}/{sch.config.dailyMaxReels} rolek
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <label className="flex flex-col gap-1">
            Co ile minut
            <Input type="number" min={15} max={1440} value={draft.everyMinutes} onChange={num("everyMinutes", 15, 1440)} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            Od godziny
            <Input type="number" min={0} max={23} value={draft.fromHour} onChange={num("fromHour", 0, 23)} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            Do godziny
            <Input type="number" min={0} max={24} value={draft.toHour} onChange={num("toHour", 0, 24)} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            Limit rolek / dzień
            <Input type="number" min={1} max={5000} value={draft.dailyMaxReels} onChange={num("dailyMaxReels", 1, 5000)} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            Rolek na przegląd
            <Input type="number" min={1} max={1000} value={draft.max} onChange={num("max", 1, 1000)} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            Oglądanie od (s)
            <Input type="number" min={2} max={60} value={draft.minWait} onChange={num("minWait", 2, 60)} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            do (s)
            <Input type="number" min={3} max={120} value={draft.maxWait} onChange={num("maxWait", 3, 120)} className="h-8" />
          </label>
        </div>

        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            Urządzenie
            <select value={draft.serial} onChange={(e) => set("serial", e.target.value)} className="h-8 border bg-background px-2">
              <option value="">pierwsze podłączone</option>
              {[...new Set([draft.serial, ...devices.map((d) => d.serial)].filter(Boolean))].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Uruchom emulator, gdy nic nie jest podłączone
            <select value={draft.avd} onChange={(e) => set("avd", e.target.value)} className="h-8 border bg-background px-2">
              <option value="">nie uruchamiaj</option>
              {[...new Set([draft.avd, ...avds].filter(Boolean))].map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex flex-col gap-1.5 text-xs">
          <label className="flex items-center gap-2">
            <Switch checked={draft.closeAfter} onCheckedChange={(v) => set("closeAfter", v)} />
            Zamknij emulator po przeglądzie (tylko jeśli harmonogram go uruchomił)
          </label>
          <label className="flex items-center gap-2">
            <Switch checked={draft.openTab} onCheckedChange={(v) => set("openTab", v)} />
            Sam otwórz Instagram → Rolki → Znajomi
          </label>
          <label className="flex items-center gap-2">
            <Switch checked={draft.copyLinks} onCheckedChange={(v) => set("copyLinks", v)} />
            Kopiuj linki do rolek
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="xs" disabled={!dirty || saving} onClick={() => void save()}>
            <SaveIcon data-icon="inline-start" />
            Zapisz ustawienia
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={sch.busy || !!status?.run.running}
            onClick={() =>
              void runScheduleNow()
                .then(setSch)
                .catch((e) => toast.error(errMsg(e)))
            }
          >
            <PlayIcon data-icon="inline-start" />
            Uruchom przegląd teraz
          </Button>
        </div>

        {sch.history.length > 0 && (
          <div className="border-t pt-2">
            <p className="mb-1 text-[10px] font-semibold tracking-widest text-muted-foreground uppercase">Ostatnie przeglądy</p>
            <ul className="flex max-h-40 flex-col gap-0.5 overflow-auto text-xs">
              {sch.history.map((h) => (
                <li key={h.startedAt} className="flex flex-wrap gap-x-2">
                  <span className="tnum">{fmtDT(h.startedAt)}</span>
                  <span className="text-muted-foreground">{h.reason}</span>
                  <span className="tnum">
                    {h.scanned} rolek · {h.withFriends} ze znajomymi · {h.found} nowych
                  </span>
                  <span className={cn("min-w-0 truncate", h.error ? "text-status-bad" : "text-muted-foreground")} title={h.error || h.stopReason}>
                    {h.error || h.stopReason}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Panel>
  )
}

/* --------------------------------- Imiona → nicki --------------------------------- */

function AliasRow({ name, candidates, method, count, onDone }: { name: string; candidates: string[]; method: string; count: number; onDone: () => void }) {
  const [v, setV] = React.useState(candidates[0] ?? "")
  return (
    <li className="flex flex-wrap items-center gap-2 py-1">
      <span className="w-40 truncate font-medium" title={name}>
        {name}
      </span>
      <span className="text-muted-foreground">{count}×</span>
      <span className={cn("text-[11px]", method === "niejednoznaczne" ? "text-status-warn" : "text-muted-foreground")}>{method}</span>
      <form
        className="ml-auto flex items-center gap-1"
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            const r = await setAlias(name, v)
            toast.success(`„${name}” → @${v.replace(/^@/, "")} (rozpoznane wpisy: ${r.resolved})`)
            onDone()
          } catch (err) {
            toast.error(errMsg(err))
          }
        }}
      >
        <Input list={`cand-${name}`} value={v} onChange={(e) => setV(e.target.value)} placeholder="nick" className="h-7 w-36 text-xs" />
        <datalist id={`cand-${name}`}>
          {candidates.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <Button size="xs" type="submit" disabled={!v.trim()}>
          Przypisz
        </Button>
      </form>
    </li>
  )
}

export function NamesPanel({ items, reload }: { items: EmuItem[]; reload: () => void }) {
  const account = useStore((s) => s.session.account)
  const [dir, setDir] = React.useState<EmuDirectory | null>(null)
  const [busy, setBusy] = React.useState(false)
  const load = React.useCallback(() => void fetchDirectory().then(setDir).catch(() => {}), [])
  React.useEffect(() => {
    const t = setTimeout(load, 0)
    return () => clearTimeout(t)
  }, [load])
  const after = () => {
    load()
    reload()
  }

  const unresolved = React.useMemo(() => {
    const m = new Map<string, { name: string; candidates: string[]; method: string; count: number }>()
    for (const i of items) {
      if (i.username) continue
      const k = i.actor.toLowerCase()
      const e = m.get(k) ?? { name: i.actor, candidates: i.candidates ?? [], method: i.resolveMethod || "nie sprawdzono", count: 0 }
      e.count++
      m.set(k, e)
    }
    return [...m.values()].sort((a, b) => b.count - a.count)
  }, [items])
  const resolvedByName = items.filter((i) => i.username && i.username !== i.actor).length

  return (
    <Panel
      title="Imiona → nicki"
      description="IG nad rolką pisze czasem imię zamiast nicku. Słownik z listy Twoich obserwowanych (z imionami) zamienia je na @nick; niejednoznaczne przypisujesz ręcznie."
      action={<BookUserIcon className="size-4 text-muted-foreground" />}
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-xs">
          Słownik: <b className="tnum">{dir?.count ?? "…"}</b> osób{dir?.source ? ` · ${dir.source}` : ""}
          {dir?.updatedAt ? ` · ${fmtDT(dir.updatedAt)}` : ""} · ręcznych przypisań: {Object.keys(dir?.aliases ?? {}).length} · zamieniono imię na nick w{" "}
          {resolvedByName} wpisach
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="xs"
            disabled={!account || busy}
            onClick={async () => {
              setBusy(true)
              await buildDirectoryFromSession()
              setBusy(false)
              after()
            }}
          >
            {busy ? <Spinner data-icon="inline-start" /> : <BookUserIcon data-icon="inline-start" />}
            {account ? `Zbuduj z obserwowanych @${account}` : "Połącz sesję IG"}
          </Button>
          {!!dir?.count && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                if (confirm("Wyczyścić słownik imion? Ręczne przypisania zostaną.")) void clearDirectory().then(after)
              }}
            >
              <Trash2Icon data-icon="inline-start" />
              Wyczyść słownik
            </Button>
          )}
        </div>
        {unresolved.length > 0 ? (
          <div>
            <p className="mb-1 text-[10px] font-semibold tracking-widest text-muted-foreground uppercase">Nierozpoznane ({unresolved.length})</p>
            <ul className="max-h-56 divide-y overflow-auto text-xs">
              {unresolved.map((u) => (
                <AliasRow key={u.name} {...u} onDone={after} />
              ))}
            </ul>
          </div>
        ) : (
          items.length > 0 && <p className="text-xs text-status-good">Wszystkie osoby mają rozpoznany nick.</p>
        )}
        {dir && Object.keys(dir.aliases).length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">Ręczne przypisania</summary>
            <ul className="mt-1 flex flex-col gap-0.5">
              {Object.entries(dir.aliases).map(([name, u]) => (
                <li key={name} className="flex items-center gap-2">
                  <span>{name}</span>→<span>@{u}</span>
                  <button className="ml-auto text-muted-foreground underline" onClick={() => void setAlias(name, "").then(after)}>
                    usuń
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  )
}

/* ------------------------------------ Oś czasu ------------------------------------ */

const DAYS = ["Pn", "Wt", "Śr", "Cz", "Pt", "So", "Nd"]

function Heatmap({ dates }: { dates: string[] }) {
  const { grid, max } = React.useMemo(() => {
    const g = Array.from({ length: 7 }, () => Array(24).fill(0) as number[])
    for (const s of dates) {
      const d = new Date(s)
      g[(d.getDay() + 6) % 7][d.getHours()]++
    }
    return { grid: g, max: Math.max(1, ...g.flat()) }
  }, [dates])
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[520px] grid-cols-[2rem_repeat(24,minmax(0,1fr))] gap-0.5 text-[10px] text-muted-foreground">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="text-center">
            {h % 3 === 0 ? h : ""}
          </span>
        ))}
        {grid.map((row, d) => (
          <React.Fragment key={d}>
            <span>{DAYS[d]}</span>
            {row.map((v, h) => (
              <span
                key={h}
                title={`${DAYS[d]} ${h}:00–${h + 1}:00 · ${v}`}
                className="aspect-square"
                style={{ background: v ? `color-mix(in oklab, var(--status-bad) ${20 + (v / max) * 80}%, transparent)` : "var(--muted)" }}
              />
            ))}
          </React.Fragment>
        ))}
      </div>
    </div>
  )
}

export function Timeline({ items }: { items: EmuItem[] }) {
  const people = React.useMemo(() => groupByFriend(items), [items])
  const [who, setWho] = React.useState("")
  const now = useNow(true, 60000)
  const shown = React.useMemo(
    () => (who ? items.filter((i) => personKey(i) === who) : items).slice().sort((a, b) => b.seenAt.localeCompare(a.seenAt)),
    [items, who]
  )
  const days = React.useMemo(() => {
    const m = new Map<string, EmuItem[]>()
    for (const i of shown) {
      const d = new Date(i.seenAt).toLocaleDateString("pl-PL", { weekday: "long", day: "numeric", month: "long", year: "numeric" })
      m.set(d, [...(m.get(d) ?? []), i])
    }
    return [...m.entries()]
  }, [shown])
  const daily = React.useMemo(() => {
    const out: { day: string; n: number }[] = []
    for (let k = 29; k >= 0; k--) {
      const d = new Date(now - k * 86400000)
      const key = d.toLocaleDateString("sv-SE")
      out.push({ day: key, n: shown.filter((i) => new Date(i.seenAt).toLocaleDateString("sv-SE") === key).length })
    }
    return out
  }, [shown, now])
  const maxDay = Math.max(1, ...daily.map((d) => d.n))

  if (!items.length) return <p className="py-6 text-center text-sm text-muted-foreground">Brak wyników — uruchom przeglądanie lub harmonogram.</p>

  return (
    <div className="flex flex-col gap-4 pt-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-2">
          Osoba
          <select value={who} onChange={(e) => setWho(e.target.value)} className="h-8 border bg-background px-2">
            <option value="">wszyscy znajomi ({people.length})</option>
            {people.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label} ({p.entries.length})
              </option>
            ))}
          </select>
        </label>
        <span className="text-muted-foreground">
          Czas polubienia znamy z dokładnością do odstępu między przeglądami — im częstszy harmonogram, tym dokładniej.
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-[10px] font-semibold tracking-widest text-muted-foreground uppercase">Ostatnie 30 dni</p>
          <div className="flex h-24 items-end gap-0.5">
            {daily.map((d) => (
              <span
                key={d.day}
                title={`${d.day}: ${d.n}`}
                className="flex-1 bg-status-bad/70"
                style={{ height: `${(d.n / maxDay) * 100}%`, minHeight: d.n ? 2 : 0 }}
              />
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1 text-[10px] font-semibold tracking-widest text-muted-foreground uppercase">Dzień tygodnia × godzina (kiedy zauważono)</p>
          <Heatmap dates={shown.map((i) => i.seenAt)} />
        </div>
      </div>

      <ol className="flex flex-col gap-3">
        {days.map(([day, list]) => (
          <li key={day}>
            <p className="sticky top-0 bg-card py-1 text-xs font-semibold capitalize">
              {day} <span className="font-normal text-muted-foreground">· {list.length}</span>
            </p>
            <ul className="ml-1 flex flex-col border-l pl-3 text-xs">
              {list.map((i) => (
                <li key={i.id} className="relative flex flex-wrap items-center gap-x-2 py-1">
                  <span className="absolute top-2.5 -left-[17px] size-2 rounded-full bg-status-bad" />
                  <span className="tnum min-w-28 shrink-0 text-muted-foreground" title={i.likedAfter ? `polubione między ${fmtDT(i.likedAfter)} a ${fmtDT(i.seenAt)}` : `polubione najpóźniej ${fmtDT(i.seenAt)}`}>
                    {i.likedAfter ? `${new Date(i.likedAfter).toDateString() === new Date(i.seenAt).toDateString() ? fmtT(i.likedAfter) : fmtDT(i.likedAfter)}–${fmtT(i.seenAt)}` : `do ${fmtT(i.seenAt)}`}
                  </span>
                  {!who && (
                    <button className="font-semibold hover:underline" onClick={() => setWho(personKey(i))}>
                      {personLabel(i)}
                    </button>
                  )}
                  <span>{i.action}</span>
                  <span>rolkę @{i.owner || "?"}</span>
                  {i.link ? (
                    <button className="underline-offset-2 hover:underline" onClick={() => void openExternal(i.link)}>
                      {i.link.replace(/^https:\/\/www\./, "")}
                    </button>
                  ) : (
                    <span className="text-muted-foreground">bez linku</span>
                  )}
                  {(i.sightings ?? 1) > 1 && (
                    <Badge variant="secondary" className="px-1 text-[10px]" title={`widziane w ${i.sightings} przeglądach, ostatnio ${fmtDT(i.lastSeenAt)}`}>
                      ×{i.sightings}
                    </Badge>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  )
}
