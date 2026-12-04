import * as React from "react"
import {
  DownloadIcon,
  LinkIcon,
  MessageCircleIcon,
  MonitorSmartphoneIcon,
  PlayIcon,
  RefreshCwIcon,
  ScanSearchIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { PageBody, Panel } from "@/components/profile-parts"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useApiBase } from "@/hooks/use-api-base"
import {
  clearItems,
  diagnose,
  emuGet,
  fetchItems,
  fillMissingLinks,
  groupByReel,
  launchAvd,
  startRun,
  stopRun,
  activityCsv,
  activityRows,
  fetchComments,
  fetchCommentsFromSession,
  setPendingPerson,
  type EmuActivity,
  type EmuComments,
  type EmuDiagnosis,
  type EmuItem,
  type EmuStatus,
} from "@/lib/emulator"
import { downloadText } from "@/lib/exporters"
import { ActivityLine, LinkCell, NamesPanel, SchedulePanel, Timeline } from "@/views/emulator-extras"
import { navigate, useStore } from "@/lib/store"
import { cn } from "@/lib/utils"


/* --------------------------------- Urządzenie --------------------------------- */

function DevicePanel({ status, serial, setSerial, refresh }: {
  status: EmuStatus | null
  serial: string
  setSerial: (s: string) => void
  refresh: (avds?: boolean) => void
}) {
  const base = useApiBase()
  const [preview, setPreview] = React.useState(false)
  const [tick, setTick] = React.useState(0)
  const [diag, setDiag] = React.useState<EmuDiagnosis | null>(null)
  const [diagBusy, setDiagBusy] = React.useState(false)
  React.useEffect(() => {
    if (!preview) return
    const t = setInterval(() => setTick((x) => x + 1), 2500)
    return () => clearInterval(t)
  }, [preview])
  const online = status?.devices.filter((d) => d.state === "device") ?? []

  return (
    <Panel
      title="Emulator / telefon"
      description="Android z zainstalowanym Instagramem, na którym SAM logujesz się na konto (najlepiej pomocnicze). Program tylko przewija i czyta ekran."
      action={
        <Button size="icon-xs" variant="ghost" onClick={() => refresh(true)} aria-label="Odśwież urządzenia">
          <RefreshCwIcon />
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {!status ? (
          <Spinner />
        ) : !status.adb.ok ? (
          <Alert variant="destructive">
            <AlertTitle>Nie znaleziono adb</AlertTitle>
            <AlertDescription>
              Zainstaluj Android Studio (zawiera emulator i adb) albo same „platform-tools”. Program szuka adb w PATH, w
              ANDROID_HOME i w domyślnym katalogu SDK; możesz też wskazać plik zmienną OSINT_ADB. ({status.adb.error})
            </AlertDescription>
          </Alert>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">{status.adb.version}</p>
            {online.length ? (
              <div className="flex flex-col gap-1">
                {status.devices.map((d) => (
                  <label key={d.serial} className={cn("flex items-center gap-2", d.state !== "device" && "opacity-50")}>
                    <input type="radio" name="emu-dev" checked={serial === d.serial} disabled={d.state !== "device"} onChange={() => setSerial(d.serial)} />
                    <MonitorSmartphoneIcon className="size-4" />
                    <span className="font-mono text-xs">{d.serial}</span>
                    <span className="text-xs text-muted-foreground">
                      {d.model || (d.emulator ? "emulator" : "telefon")} · {d.state}
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-status-warn">Brak podłączonego urządzenia. Uruchom emulator albo podłącz telefon z debugowaniem USB.</p>
            )}
            {status.deviceError && <p className="text-xs text-status-bad">{status.deviceError}</p>}
            {status.avds && status.avds.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">Emulatory (AVD):</span>
                {status.avds.map((a) => (
                  <Button
                    key={a}
                    size="xs"
                    variant="outline"
                    onClick={async () => {
                      await launchAvd(a).catch((e) => toast.error(String(e)))
                      toast.info(`Uruchamiam ${a}… to może potrwać minutę.`)
                      setTimeout(() => refresh(), 15000)
                    }}
                  >
                    <PlayIcon data-icon="inline-start" />
                    {a}
                  </Button>
                ))}
              </div>
            )}
          </>
        )}

        {serial && (
          <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="outline" onClick={() => setPreview((p) => !p)}>
              {preview ? "Ukryj podgląd" : "Podgląd ekranu"}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={diagBusy}
              onClick={async () => {
                setDiagBusy(true)
                try {
                  setDiag(await diagnose(serial))
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : String(e))
                } finally {
                  setDiagBusy(false)
                }
              }}
            >
              {diagBusy ? <Spinner data-icon="inline-start" /> : <ScanSearchIcon data-icon="inline-start" />}
              Co program widzi na ekranie?
            </Button>
          </div>
        )}
        {preview && serial && base !== null && (
          <img
            src={`${base}/api/emu/screen?serial=${encodeURIComponent(serial)}&t=${tick}`}
            alt="Podgląd ekranu urządzenia"
            className="max-h-[480px] w-fit border object-contain"
          />
        )}
        {diag && (
          <div className="flex flex-col gap-1 border p-2 text-xs">
            <p>
              Instagram na ekranie: <b>{diag.igForeground ? "tak" : "NIE"}</b> · autor: <b>@{diag.owner || "?"}</b>
              {diag.end && " · koniec listy"}
            </p>
            <p>
              Znajomi:{" "}
              {diag.social.length ? diag.social.map((s) => `${s.actor} ${s.action}${s.others ? ` (+${s.others})` : ""}`).join(", ") : <i>nie wykryto</i>}
            </p>
            <details>
              <summary className="cursor-pointer text-muted-foreground">Wszystkie teksty z ekranu ({diag.nodes.length}) — przydatne, gdy IG zmieni wygląd</summary>
              <pre className="max-h-64 overflow-auto font-mono text-[10px] whitespace-pre-wrap">
                {diag.nodes.map((n) => `${n.text || ""}${n.desc ? ` [${n.desc}]` : ""}${n.id ? `  #${n.id}` : ""}`).join("\n")}
              </pre>
            </details>
          </div>
        )}
      </div>
    </Panel>
  )
}

/* ------------------------------------ Sterowanie ------------------------------------ */

function RunPanel({ status, serial, onChanged }: { status: EmuStatus | null; serial: string; onChanged: () => void }) {
  const run = status?.run
  const [max, setMax] = React.useState(50)
  const [minWait, setMinWait] = React.useState(4)
  const [maxWait, setMaxWait] = React.useState(11)
  const [openTab, setOpenTab] = React.useState(true)
  const [copyLinks, setCopyLinks] = React.useState(true)
  const [readComments, setReadComments] = React.useState(true)
  const [commentPages, setCommentPages] = React.useState(2)
  const num = (v: string, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number(v) || lo))

  return (
    <Panel title="Przeglądanie Rolki → Znajomi" description="Program otwiera kartę Znajomi w Rolkach, ogląda każdą rolkę losowy czas i zapisuje, co IG pokazuje o Twoich znajomych.">
      <div className="flex flex-col gap-3 text-sm">
        <div className="grid grid-cols-3 gap-2 text-xs">
          <label className="flex flex-col gap-1">
            Ile rolek
            <Input type="number" value={max} min={1} max={1000} onChange={(e) => setMax(num(e.target.value, 1, 1000))} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            Oglądanie od (s)
            <Input type="number" value={minWait} min={2} max={60} onChange={(e) => setMinWait(num(e.target.value, 2, 60))} className="h-8" />
          </label>
          <label className="flex flex-col gap-1">
            do (s)
            <Input type="number" value={maxWait} min={3} max={120} onChange={(e) => setMaxWait(num(e.target.value, 3, 120))} className="h-8" />
          </label>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <Switch checked={openTab} onCheckedChange={setOpenTab} />
          Sam otwórz Instagram → Rolki → Znajomi (wyłącz, jeśli otworzyłeś kartę ręcznie)
        </label>
        <label className="flex items-center gap-2 text-xs">
          <Switch checked={copyLinks} onCheckedChange={setCopyLinks} />
          Kopiuj link do rolki (Udostępnij → Kopiuj link; wymaga wspólnego schowka emulatora z komputerem)
        </label>
        <label className="flex flex-wrap items-center gap-2 text-xs">
          <Switch checked={readComments} onCheckedChange={setReadComments} />
          Czytaj komentarze znajomych pod rolką (otwiera komentarze, przewija
          <Input type="number" min={1} max={6} value={commentPages} onChange={(e) => setCommentPages(num(e.target.value, 1, 6))} className="h-6 w-12 text-xs" />
          ekr.)
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {run?.running ? (
            <Button size="sm" variant="outline" onClick={() => void stopRun().then(onChanged)}>
              <SquareIcon data-icon="inline-start" />
              Zatrzymaj
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={!serial}
              onClick={async () => {
                try {
                  await startRun({ serial, max, openTab, copyLinks, readComments, commentPages, minWait, maxWait: Math.max(maxWait, minWait + 1) })
                  onChanged()
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : String(e))
                }
              }}
            >
              <PlayIcon data-icon="inline-start" />
              Start
            </Button>
          )}
          {run && (
            <span className="flex items-center gap-2 text-xs">
              {run.running && <Spinner className="size-3.5" />}
              <span>{run.running ? run.phase : run.stopReason ? `Zakończono: ${run.stopReason}` : "Gotowy"}</span>
              <span className="tnum text-muted-foreground">
                · rolek {run.scanned} · ze znajomymi {run.withFriends} · nowych wpisów {run.found}
              </span>
            </span>
          )}
        </div>
        {run?.error && <p className="text-xs text-status-bad">{run.error}</p>}
        {run && run.log.length > 0 && (
          <pre className="max-h-48 overflow-auto border bg-muted/30 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
            {[...run.log]
              .reverse()
              .map((l) => `${l.at.slice(11, 19)} ${l.level === "error" ? "✖" : l.level === "warn" ? "!" : l.level === "ok" ? "♥" : "·"} ${l.msg}`)
              .join("\n")}
          </pre>
        )}
        {run?.dataDir && <p className="text-[11px] text-muted-foreground">Wyniki i zrzuty ekranu: {run.dataDir}</p>}
      </div>
    </Panel>
  )
}

/* -------------------------------------- Wyniki -------------------------------------- */

function Results({ items, comments, reload }: { items: EmuItem[]; comments: EmuComments; reload: () => void }) {
  const base = useApiBase()
  const cookie = useStore((s) => s.session.cookie)
  const [filter, setFilter] = React.useState("")
  const [filling, setFilling] = React.useState(false)
  const [fetchingComments, setFetchingComments] = React.useState(false)
  const rowsAll = React.useMemo(() => activityRows(items, comments), [items, comments])
  const q = filter.trim().toLowerCase().replace(/^@/, "")
  const rows = q
    ? rowsAll.filter((r) => r.username.includes(q) || r.names.some((n) => n.toLowerCase().includes(q)) || r.owner.includes(q) ||
        r.caption.toLowerCase().includes(q) || r.comments.some((c) => c.text.toLowerCase().includes(q)))
    : rowsAll
  const byPerson = React.useMemo(() => {
    const m = new Map<string, EmuActivity[]>()
    for (const r of rows) m.set(r.username || r.label, [...(m.get(r.username || r.label) ?? []), r])
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length)
  }, [rows])
  const byReel = React.useMemo(() => {
    const m = new Map<string, EmuActivity[]>()
    for (const r of rows) m.set(r.reelKey, [...(m.get(r.reelKey) ?? []), r])
    return [...m.values()]
  }, [rows])
  const missing = groupByReel(items).filter((r) => !r.link).length
  const withLink = groupByReel(items).length - missing
  const commentCount = rowsAll.reduce((n, r) => n + r.comments.length, 0)
  const stamp = new Date().toISOString().slice(0, 10)

  return (
    <Panel
      title="Co robili znajomi"
      description={`${byPerson.length} znajomych · ${byReel.length} rolek · ${commentCount} komentarzy${missing ? ` · ${missing} rolek bez linku` : ""}`}
      action={
        <div className="flex flex-wrap gap-1">
          {missing > 0 && (
            <Button
              size="xs"
              variant="outline"
              disabled={filling}
              title={cookie ? "Szuka rolki wśród ostatnich rolek autora (sesja IG) po opisie" : "Wymaga sesji IG"}
              onClick={async () => {
                if (!cookie) return navigate("session")
                setFilling(true)
                await fillMissingLinks(items)
                setFilling(false)
                reload()
              }}
            >
              {filling ? <Spinner data-icon="inline-start" /> : <LinkIcon data-icon="inline-start" />}
              Uzupełnij linki
            </Button>
          )}
          {withLink > 0 && (
            <Button
              size="xs"
              variant="outline"
              disabled={fetchingComments}
              title={cookie ? "Pobiera komentarze pod rolkami (sesja IG) — dokładna godzina i treść" : "Wymaga sesji IG"}
              onClick={async () => {
                if (!cookie) return navigate("session")
                setFetchingComments(true)
                await fetchCommentsFromSession(items)
                setFetchingComments(false)
                reload()
              }}
            >
              {fetchingComments ? <Spinner data-icon="inline-start" /> : <MessageCircleIcon data-icon="inline-start" />}
              Uzupełnij komentarze
            </Button>
          )}
          <Button size="xs" variant="outline" disabled={!rowsAll.length} onClick={() => downloadText(`znajomi-rolki-${stamp}.csv`, activityCsv(rowsAll), "text/csv")}>
            <DownloadIcon data-icon="inline-start" />
            CSV
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!rowsAll.length}
            onClick={() => downloadText(`znajomi-rolki-${stamp}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), activity: rowsAll }, null, 2), "application/json")}
          >
            JSON
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!items.length}
            onClick={async () => {
              if (!confirm("Usunąć wszystkie wyniki, komentarze i zrzuty ekranu z emulatora?")) return
              await clearItems()
              reload()
            }}
          >
            <Trash2Icon data-icon="inline-start" />
            Wyczyść
          </Button>
        </div>
      }
    >
      <Tabs defaultValue="timeline">
        <div className="flex flex-wrap items-center gap-2">
          <TabsList>
            <TabsTrigger value="timeline">Oś czasu</TabsTrigger>
            <TabsTrigger value="friend">Wg znajomego</TabsTrigger>
            <TabsTrigger value="reel">Wg rolki</TabsTrigger>
          </TabsList>
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filtruj: znajomy, autor, opis, komentarz…" className="ml-auto h-8 w-64 text-xs" />
        </div>

        <TabsContent value="timeline">
          <Timeline rows={rows} onLinkSaved={reload} />
        </TabsContent>

        <TabsContent value="friend">
          {!byPerson.length ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Brak wyników — uruchom przeglądanie.</p>
          ) : (
            <ul className="divide-y">
              {byPerson.map(([key, list]) => {
                const p = list[0]
                return (
                  <li key={key} className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:gap-4">
                    <div className="flex w-52 shrink-0 flex-col">
                      <div className="flex items-baseline gap-2">
                        {p.username ? (
                          <button className="font-semibold hover:underline" title="Otwórz kartę w Bazie znajomych" onClick={() => { setPendingPerson(p.username); navigate("people") }}>
                            @{p.username}
                          </button>
                        ) : (
                          <span className="font-semibold" title="Nie rozpoznano nicku — przypisz go w panelu „Imiona → nicki”">
                            {p.label} <span className="text-status-warn">?</span>
                          </span>
                        )}
                        <span className="tnum text-xs text-muted-foreground">{list.length}</span>
                      </div>
                      {p.names.some((n) => n !== p.username) && (
                        <span className="truncate text-[11px] text-muted-foreground">{p.names.filter((n) => n !== p.username).join(", ")}</span>
                      )}
                    </div>
                    <ul className="flex min-w-0 flex-1 flex-col gap-1.5">
                      {list.map((r) => (
                        <li key={r.key}>
                          <ActivityLine row={r} showPerson={false} onLinkSaved={reload} />
                        </li>
                      ))}
                    </ul>
                  </li>
                )
              })}
            </ul>
          )}
        </TabsContent>

        <TabsContent value="reel">
          <ul className="divide-y">
            {byReel.map((list) => {
              const r = list[0]
              return (
                <li key={r.reelKey} className="flex gap-3 py-2.5">
                  {base !== null && r.shot && (
                    <a href={`${base}/api/emu/shot?id=${r.shot}`} target="_blank" rel="noreferrer" className="shrink-0">
                      <img src={`${base}/api/emu/shot?id=${r.shot}`} alt="Zrzut ekranu rolki" loading="lazy" className="h-28 w-14 border object-cover" />
                    </a>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-x-3">
                      <span className="font-semibold">Rolka @{r.owner || "?"}</span>
                      <LinkCell item={r} onSaved={reload} />
                    </div>
                    {r.caption && <p className="line-clamp-2 text-muted-foreground">{r.caption}</p>}
                    <ul className="flex flex-col gap-1.5">
                      {list.map((x) => (
                        <li key={x.key}>
                          <ActivityLine row={x} showReel={false} onLinkSaved={reload} />
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              )
            })}
          </ul>
        </TabsContent>
      </Tabs>
    </Panel>
  )
}

/* --------------------------------------- Widok --------------------------------------- */

export function EmulatorView() {
  const [status, setStatus] = React.useState<EmuStatus | null>(null)
  const [items, setItems] = React.useState<EmuItem[]>([])
  const [comments, setComments] = React.useState<EmuComments>({})
  const [serial, setSerial] = React.useState("")
  const lastFound = React.useRef(-1)

  const refresh = React.useCallback(async (avds = false) => {
    try {
      const s = await emuGet<EmuStatus>(`/api/emu/status${avds ? "?avds=1" : ""}`)
      setStatus((prev) => ({ ...s, avds: s.avds ?? prev?.avds }))
      setSerial((cur) => {
        const ok = s.devices.filter((d) => d.state === "device")
        return ok.some((d) => d.serial === cur) ? cur : (s.run.running && s.run.serial) || ok[0]?.serial || ""
      })
      const sig = s.run.found + s.run.total * 1000 + ((s.run as { comments?: number }).comments ?? 0) * 7
      if (sig !== lastFound.current) {
        lastFound.current = sig
        const [it, cm] = await Promise.all([fetchItems(), fetchComments()])
        setItems(it)
        setComments(cm)
      }
    } catch (e) {
      setStatus(null)
      toast.error(`Silnik: ${e instanceof Error ? e.message : String(e)}`)
    }
  }, [])
  const reload = React.useCallback(() => {
    void fetchItems().then(setItems)
    void fetchComments().then(setComments)
  }, [])

  React.useEffect(() => {
    const t = setTimeout(() => void refresh(true), 0)
    return () => clearTimeout(t)
  }, [refresh])
  const running = !!status?.run.running
  React.useEffect(() => {
    const t = setInterval(() => void refresh(), running ? 1500 : 6000)
    return () => clearInterval(t)
  }, [refresh, running])

  return (
    <PageBody>
      <div>
        <h1 className="font-heading text-2xl font-semibold">Emulator · rolki znajomych</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Program steruje emulatorem Androida (albo telefonem przez USB), na którym w Instagramie jesteś zalogowany na swoje
          konto. Przewija Rolki w karcie <b>Znajomi</b> i zapisuje to, co Instagram pokazuje nad rolką: kto ze znajomych ją
          polubił, udostępnił albo skomentował — i co napisał w komentarzu — razem z autorem, linkiem, godziną i zrzutem ekranu. Nic nie klika „Lubię to” ani nie
          obserwuje. Zalogujesz się sam, w oknie emulatora.
        </p>
      </div>
      <Alert>
        <AlertTitle>Pierwsze uruchomienie</AlertTitle>
        <AlertDescription>
          1) Zainstaluj Android Studio → Device Manager → utwórz urządzenie z obrazem <b>Google Play</b>. 2) Uruchom je, zainstaluj
          Instagram ze Sklepu Play i zaloguj się (najlepiej kontem pomocniczym). 3) Wróć tutaj, wybierz urządzenie i kliknij Start.
          Działa też prawdziwy telefon z włączonym debugowaniem USB.
        </AlertDescription>
      </Alert>
      <div className="grid gap-4 xl:grid-cols-2">
        <DevicePanel status={status} serial={serial} setSerial={setSerial} refresh={(a) => void refresh(a)} />
        <RunPanel status={status} serial={serial} onChanged={() => void refresh()} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <SchedulePanel status={status} />
        <NamesPanel items={items} reload={reload} />
      </div>
      <Results items={items} comments={comments} reload={reload} />
    </PageBody>
  )
}
