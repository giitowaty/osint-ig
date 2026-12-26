/* Zmiany obserwujących: ile osób przybyło / ubyło od ostatniego sprawdzenia i kto to jest. Zapis = raporty PDF/HTML. */

import * as React from "react"
import {
  ArrowUpRightIcon,
  ClockIcon,
  FileTextIcon,
  FolderOpenIcon,
  GitCompareIcon,
  RefreshCwIcon,
  ScanSearchIcon,
  Trash2Icon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react"
import { toast } from "sonner"

import { PageBody, Panel } from "@/components/profile-parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { analyze } from "@/lib/actions"
import { openExternal } from "@/lib/runtime"
import { navigate, useStore } from "@/lib/store"
import { cn } from "@/lib/utils"
import {
  checkFollowers,
  compareReports,
  deleteReport,
  fetchWatch,
  reportUrl,
  type ListDiff,
  type ListKind,
  type WatchPerson,
  type WatchReport,
} from "@/lib/watch"
import { clearAutoFocus, dismissFound, markAutoSeen, useAuto } from "@/lib/watch-auto"
import { AutoPanel } from "@/views/watch-auto-panel"

const LABEL: Record<ListKind, { title: string; plus: string; minus: string }> = {
  followers: { title: "Obserwujący", plus: "nowych obserwujących", minus: "przestało obserwować" },
  following: { title: "Obserwowani", plus: "nowo obserwowanych", minus: "już nieobserwowanych" },
}

const fmt = (s: string) =>
  new Date(s).toLocaleString("pl-PL", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })

const open = (name: string) => void reportUrl(name).then(openExternal)

function People({ list, empty }: { list: WatchPerson[]; empty: string }) {
  const [all, setAll] = React.useState(false)
  if (!list.length) return <p className="text-xs text-muted-foreground">{empty}</p>
  const shown = all ? list : list.slice(0, 60)
  return (
    <>
      <ul className="grid gap-x-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((p) => (
          <li key={p.username} className="flex min-w-0 items-center gap-1.5 py-0.5 text-xs">
            <button
              className="truncate font-semibold hover:underline"
              title="Otwórz profil na Instagramie"
              onClick={() => void openExternal(`https://www.instagram.com/${p.username}/`)}
            >
              @{p.username}
            </button>
            <span className="truncate text-muted-foreground">{p.fullName}</span>
            <button
              className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
              title="Analizuj ten profil w OSINT-IG"
              onClick={() => void analyze(p.username, { focus: true })}
            >
              <ScanSearchIcon className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
      {list.length > 60 && (
        <Button size="xs" variant="ghost" className="self-start" onClick={() => setAll((v) => !v)}>
          {all ? "Pokaż mniej" : `Pokaż wszystkich (${list.length})`}
        </Button>
      )}
    </>
  )
}

function DiffView({ diff }: { diff: Partial<Record<ListKind, ListDiff | null>> }) {
  return (
    <div className="flex flex-col gap-4">
      {(Object.keys(LABEL) as ListKind[])
        .filter((k) => diff[k] !== undefined)
        .map((k) => {
          const d = diff[k]
          return (
            <section key={k} className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">
                {LABEL[k].title}
                {d && (
                  <span className="ml-2 font-normal text-muted-foreground tnum">
                    {d.before.toLocaleString("pl-PL")} → {d.after.toLocaleString("pl-PL")} pobranych
                    {d.countBefore != null && d.countAfter != null && (
                      <> · licznik na profilu {d.countBefore.toLocaleString("pl-PL")} → {d.countAfter.toLocaleString("pl-PL")}</>
                    )}
                  </span>
                )}
              </h3>
              {!d ? (
                <p className="text-xs text-muted-foreground">
                  Pierwszy raport z tą listą — następne sprawdzenie pokaże zmiany względem tego stanu.
                </p>
              ) : (
                <>
                  <div className="flex gap-3">
                    <span className="flex items-center gap-1.5 border px-3 py-1.5">
                      <UserPlusIcon className="size-4 text-status-good" />
                      <b className="font-heading text-xl text-status-good tnum">+{d.added.length}</b>
                      <span className="text-xs text-muted-foreground">{LABEL[k].plus}</span>
                    </span>
                    <span className="flex items-center gap-1.5 border px-3 py-1.5">
                      <UserMinusIcon className="size-4 text-status-bad" />
                      <b className="font-heading text-xl text-status-bad tnum">−{d.removed.length}</b>
                      <span className="text-xs text-muted-foreground">
                        {LABEL[k].minus}
                        {d.truncated && "*"}
                      </span>
                    </span>
                  </div>
                  {d.truncated && (
                    <p className="text-[11px] text-muted-foreground">
                      * Lista była ucięta limitem — „ubyło” liczone tylko w porównanym zakresie. Nowe osoby są pewne
                      (Instagram podaje listę od najnowszych). Większy limit = dokładniej, ale dłużej.
                    </p>
                  )}
                  <h4 className="text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">
                    Przybyło ({d.added.length})
                  </h4>
                  <People list={d.added} empty="Nikt nowy." />
                  <h4 className="text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">
                    Ubyło ({d.removed.length})
                  </h4>
                  <People list={d.removed} empty="Nikt nie ubył." />
                </>
              )}
            </section>
          )
        })}
    </div>
  )
}

function ChangeBadge({ r }: { r: WatchReport }) {
  const c = r.change?.followers
  if (!c) return <span className="text-muted-foreground">pierwszy</span>
  return (
    <span className="tnum">
      <b className="text-status-good">+{c.added}</b> <b className="text-status-bad">−{c.removed}</b>
    </span>
  )
}

export function WatchView() {
  const cookie = useStore((s) => s.session.cookie)
  const order = useStore((s) => s.order)
  const [data, setData] = React.useState<Awaited<ReturnType<typeof fetchWatch>> | null>(null)
  const [selected, setSelected] = React.useState("")
  const [reports, setReports] = React.useState<WatchReport[]>([])
  const [username, setUsername] = React.useState("")
  const [lists, setLists] = React.useState<Record<ListKind, boolean>>({ followers: true, following: true })
  const [limit, setLimit] = React.useState(1000)
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState<{
    title: string
    diff: Partial<Record<ListKind, ListDiff | null>>
    html?: string
    pdf?: string
    pdfError?: string
  } | null>(null)
  const [pick, setPick] = React.useState<string[]>([])
  const unseen = useAuto((s) => s.unseen)
  const focus = useAuto((s) => s.focus)
  const found = useAuto((s) => s.found)
  const autoEntries = useAuto((s) => s.entries)

  const load = React.useCallback(async (user = selected) => {
    try {
      const d = await fetchWatch(user)
      setData(d)
      setReports(d.reports)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }, [selected])
  React.useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load])

  const select = (u: string) => {
    setSelected(u)
    setUsername(u)
    setPick([])
  }

  // Widok otwarty = wykryte automatycznie zmiany obejrzane (znika licznik w menu).
  React.useEffect(() => {
    if (unseen) markAutoSeen()
  }, [unseen])
  // Kliknięte powiadomienie: zaznacz konto, którego dotyczy.
  React.useEffect(() => {
    if (!focus) return
    const t = setTimeout(() => {
      setSelected(focus)
      setUsername(focus)
      setPick([])
      setResult(null)
      clearAutoFocus()
    }, 0)
    return () => clearTimeout(t)
  }, [focus])

  async function run() {
    const u = username.trim().replace(/^@/, "").toLowerCase()
    const ls = (Object.keys(lists) as ListKind[]).filter((k) => lists[k])
    if (!u || !ls.length) return
    setBusy(true)
    try {
      const r = await checkFollowers(u, ls, limit)
      setResult({
        title: `@${r.username} · ${fmt(r.takenAt)}${r.previous ? ` · porównanie z ${fmt(r.previous.takenAt)}` : ""}`,
        diff: Object.fromEntries(ls.map((k) => [k, r.diff[k]])),
        html: r.report.html,
        pdf: r.report.pdf,
        pdfError: r.report.pdfError,
      })
      setSelected(r.username)
      await load(r.username)
    } catch (e) {
      toast.error("Sprawdzenie nie wyszło", { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }

  async function compare() {
    if (pick.length !== 2) return
    try {
      const c = await compareReports(pick[0], pick[1])
      setResult({ title: `@${c.username} · ${fmt(c.from)} → ${fmt(c.to)}`, diff: c.diff })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }

  const suggestions = [...new Set([...(data?.watched.map((w) => w.username) ?? []), ...order])]
  const autoSet = new Set(autoEntries.map((e) => e.username))
  // Wynik ręcznego sprawdzenia albo ostatnie zmiany wykryte automatycznie.
  const shown =
    result ??
    (found
      ? {
          title: `automatycznie · @${found.username} · ${fmt(found.at)}`,
          diff: found.diff,
          html: found.html,
          pdf: found.pdf,
          pdfError: undefined,
          auto: true,
        }
      : null)

  return (
    <PageBody>
      <div>
        <h1 className="font-heading text-2xl font-semibold">Zmiany obserwujących</h1>
        <p className="text-sm text-muted-foreground">
          Ile osób przybyło i ubyło od ostatniego sprawdzenia profilu — i kto to jest. Każde sprawdzenie zapisuje raport
          PDF (i HTML z listą do porównań); nie ma osobnej bazy.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[340px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <Panel title="Sprawdź teraz">
            <div className="flex flex-col gap-3 text-xs">
              <Input
                list="watch-users"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void run()}
                placeholder="nazwa konta, np. marka.pl"
                className="h-8 text-sm"
              />
              <datalist id="watch-users">
                {suggestions.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
              <div className="flex flex-wrap gap-4">
                {(Object.keys(LABEL) as ListKind[]).map((k) => (
                  <label key={k} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={lists[k]}
                      onChange={(e) => setLists({ ...lists, [k]: e.target.checked })}
                    />
                    {LABEL[k].title.toLowerCase()}
                  </label>
                ))}
              </div>
              <label className="flex items-center justify-between gap-2">
                Limit kont na listę
                <select
                  value={limit}
                  onChange={(e) => setLimit(Number(e.target.value))}
                  className="h-7 border bg-background px-1.5"
                >
                  <option value={300}>300 (szybko)</option>
                  <option value={1000}>1000</option>
                  <option value={2000}>2000 (najdokładniej)</option>
                </select>
              </label>
              <Button size="sm" disabled={busy || !cookie || !username.trim()} onClick={() => void run()}>
                {busy ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
                Sprawdź i zapisz raport
              </Button>
              {!cookie ? (
                <p className="text-status-warn">
                  Potrzebna sesja IG.{" "}
                  <button className="underline" onClick={() => navigate("session")}>
                    Ustaw sesję
                  </button>
                </p>
              ) : (
                <p className="text-muted-foreground">
                  Listy pobierane są w losowym tempie (ochrona konta) — 1000 kont to zwykle kilka minut. Postęp widać w
                  panelu aktywności (Ctrl J). Konto prywatne pokazuje listy tylko obserwującym.
                </p>
              )}
            </div>
          </Panel>

          <AutoPanel initialUser={username.trim()} onSelect={select} />

          <Panel title="Sprawdzane konta" description={data ? `raporty w ${data.dir}` : undefined}>
            {!data ? (
              <Spinner />
            ) : !data.watched.length ? (
              <p className="text-xs text-muted-foreground">Jeszcze nic — sprawdź pierwsze konto.</p>
            ) : (
              <ul className="-mx-1 flex flex-col text-xs">
                {data.watched.map((w) => (
                  <li key={w.username}>
                    <button
                      onClick={() => select(w.username)}
                      className={cn(
                        "flex w-full items-center gap-2 px-1 py-1.5 text-left hover:bg-muted",
                        selected === w.username && "bg-muted"
                      )}
                    >
                      <b className="min-w-0 flex-1 truncate">@{w.username}</b>
                      {autoSet.has(w.username) && (
                        <ClockIcon className="size-3 shrink-0 text-muted-foreground" aria-label="sprawdzane automatycznie" />
                      )}
                      <ChangeBadge r={w.last} />
                      <span className="text-muted-foreground">{fmt(w.last.takenAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {shown && (
            <Panel
              title={"auto" in shown ? "Wykryte zmiany" : "Wynik"}
              description={shown.title}
              action={
                <span className="flex gap-1.5">
                  {shown.pdf && (
                    <Button size="xs" variant="outline" onClick={() => open(shown.pdf!)}>
                      <FileTextIcon data-icon="inline-start" />
                      PDF
                    </Button>
                  )}
                  {shown.html && (
                    <Button size="xs" variant="outline" onClick={() => open(shown.html!)}>
                      <ArrowUpRightIcon data-icon="inline-start" />
                      HTML
                    </Button>
                  )}
                  {"auto" in shown && (
                    <Button size="xs" variant="ghost" onClick={dismissFound}>
                      Ukryj
                    </Button>
                  )}
                </span>
              }
            >
              {shown.pdfError && <p className="mb-3 text-xs text-status-warn">{shown.pdfError}</p>}
              <DiffView diff={shown.diff} />
            </Panel>
          )}

          {selected && (
            <Panel
              title={`Raporty @${selected}`}
              description="Zaznacz dwa, żeby porównać dowolne daty."
              action={
                <Button size="xs" variant="outline" disabled={pick.length !== 2} onClick={() => void compare()}>
                  <GitCompareIcon data-icon="inline-start" />
                  Porównaj zaznaczone
                </Button>
              }
            >
              <table className="w-full text-xs">
                <thead className="text-left text-[11px] tracking-wider text-muted-foreground uppercase">
                  <tr>
                    <th className="w-6" />
                    <th className="py-1">Kiedy</th>
                    <th>Obserwujący</th>
                    <th>Obserwowani</th>
                    <th>Zmiana obs.</th>
                    <th />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {reports.map((r) => (
                    <tr key={r.name}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label="Zaznacz do porównania"
                          checked={pick.includes(r.name)}
                          onChange={(e) =>
                            setPick((p) => (e.target.checked ? [...p, r.name].slice(-2) : p.filter((x) => x !== r.name)))
                          }
                        />
                      </td>
                      <td className="py-1.5">{fmt(r.takenAt)}</td>
                      <td className="tnum">
                        {r.counts.followers?.toLocaleString("pl-PL") ?? "—"}
                        {r.fetched.followers != null && (
                          <span className="text-muted-foreground"> ({r.fetched.followers} pobr.)</span>
                        )}
                      </td>
                      <td className="tnum">
                        {r.counts.following?.toLocaleString("pl-PL") ?? "—"}
                        {r.change?.following && (
                          <span className="ml-1">
                            <span className="text-status-good">+{r.change.following.added}</span>{" "}
                            <span className="text-status-bad">−{r.change.following.removed}</span>
                          </span>
                        )}
                      </td>
                      <td>
                        <ChangeBadge r={r} />
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {r.pdf && (
                          <Button size="xs" variant="ghost" onClick={() => open(r.pdf)}>
                            PDF
                          </Button>
                        )}
                        <Button size="xs" variant="ghost" onClick={() => open(r.name)}>
                          HTML
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Usuń raport"
                          onClick={() => {
                            if (!confirm("Usunąć ten raport (PDF i HTML)?")) return
                            void deleteReport(r.name).then(() => load(selected), (e) => toast.error(String(e)))
                          }}
                        >
                          <Trash2Icon />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}

          {!shown && !selected && (
            <div className="flex flex-col items-center gap-2 border border-dashed p-10 text-center text-sm text-muted-foreground">
              <FolderOpenIcon className="size-6" />
              Wpisz konto i kliknij „Sprawdź i zapisz raport”. Pierwszy raport to punkt odniesienia — każdy następny pokaże,
              kto przybył, a kto ubył.
            </div>
          )}
        </div>
      </div>
    </PageBody>
  )
}
