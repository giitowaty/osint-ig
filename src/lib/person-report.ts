/*
 * Raport osoby z Bazy znajomych: jeden samodzielny plik HTML (style i klatki w środku,
 * działa offline) — do zapisania, wysłania albo wydrukowania jako PDF.
 * Zawartość: dane z emulatora (aktywność, komentarze, autorzy, godziny) + analiza AI treści.
 */

import type { EmuActivity, PersonSummary } from "./emulator"
import { interestProfile, type AiResults, type ReelAnalysis, type ReelGroups } from "./reel-ai"

export interface ReportInput {
  p: PersonSummary
  ai: AiResults
  groups?: ReelGroups | null
  /** reelKey → obraz (data: URL) pierwszej klatki. */
  thumbs?: Record<string, string>
  /** Dane z analizy profilu IG, gdy była zrobiona. */
  profile?: { fullName?: string; followers?: number | null; following?: number | null; posts?: number | null; private?: boolean; bio?: string } | null
  /** Notatka analityka na początku raportu. */
  note?: string
  generatedAt?: Date
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

/** Tylko adresy http(s) i data:image — nic, co mogłoby wykonać kod w raporcie. */
const safeUrl = (u: string) => (/^https?:\/\//i.test(u) ? u : "")
const safeImg = (u: string) => (/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(u) ? u : "")

/** Polska odmiana: 1 grupa, 2 grupy, 5 grup. */
const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many

const DAYS = ["pn", "wt", "śr", "cz", "pt", "sb", "nd"]
const dt = (s: string | null | undefined, withTime = true) =>
  s
    ? new Date(s).toLocaleString("pl-PL", {
        day: "numeric",
        month: "short",
        year: "numeric",
        ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
      })
    : "—"

const actionsOf = (r: EmuActivity) =>
  [...new Set([...r.actions.map((a) => a.action), ...(r.comments.length ? ["skomentował"] : [])])]

function heatmap(dates: string[]) {
  const g = Array.from({ length: 7 }, () => Array(24).fill(0) as number[])
  for (const s of dates) {
    const d = new Date(s)
    if (!Number.isNaN(d.getTime())) g[(d.getDay() + 6) % 7][d.getHours()]++
  }
  const max = Math.max(1, ...g.flat())
  const head = `<tr><th></th>${Array.from({ length: 24 }, (_, h) => `<th>${h % 3 === 0 ? h : ""}</th>`).join("")}</tr>`
  const rows = g
    .map(
      (row, d) =>
        `<tr><th>${DAYS[d]}</th>${row
          .map((v, h) => `<td title="${DAYS[d]} ${h}:00 · ${v}" style="background:${v ? `rgba(196,64,52,${(0.2 + (v / max) * 0.8).toFixed(2)})` : "#f1efec"}"></td>`)
          .join("")}</tr>`
    )
    .join("")
  // Najaktywniejsze pory (do opisu słownego).
  const hours = Array(24).fill(0) as number[]
  g.forEach((row) => row.forEach((v, h) => (hours[h] += v)))
  const peak = hours
    .map((v, h) => ({ v, h }))
    .filter((x) => x.v)
    .sort((a, b) => b.v - a.v)
    .slice(0, 3)
    .map((x) => `${x.h}:00–${x.h + 1}:00`)
  return { html: `<table class="heat">${head}${rows}</table>`, peak }
}

function bar(share: number, max: number) {
  return `<span class="bar"><span style="width:${Math.round((share / Math.max(max, 0.01)) * 100)}%"></span></span>`
}

function chips(list: { label: string; n?: number }[]) {
  return `<div class="chips">${list.map((x) => `<span class="chip">${esc(x.label)}${x.n && x.n > 1 ? ` <i>×${x.n}</i>` : ""}</span>`).join("")}</div>`
}

function reelLine(a: ReelAnalysis | undefined, labelOf: (id: string) => string) {
  if (!a) return ""
  const meta = [
    a.topics.length ? a.topics.map((t) => labelOf(t.id)).join(", ") : "",
    a.places?.length ? `📍 ${a.places.join(", ")}` : "",
    a.brands?.length ? `marki: ${a.brands.join(", ")}` : "",
  ].filter(Boolean)
  return `<div class="ai">${a.summary ? `${esc(a.summary)} ` : ""}${meta.length ? `<span class="muted">[${esc(meta.join(" · "))}]</span>` : ""}</div>`
}

export function buildPersonReport(input: ReportInput): string {
  const { p, ai, groups, thumbs = {}, profile, note } = input
  const now = input.generatedAt ?? new Date()
  const labelOf = (id: string) => ai.topics.find((t) => t.id === id)?.label ?? id
  const name = p.username ? `@${p.username}` : (p.names[0] ?? p.key.replace(/^\?/, ""))
  const fullName = profile?.fullName || p.fullName
  const aiProfile = ai.profiles[p.key]
  const interests = interestProfile(p.rows, ai)
  const reelKeys = [...new Set(p.rows.map((r) => r.reelKey))]
  const analyzed = reelKeys.map((k) => ai.analyses[k]).filter(Boolean) as ReelAnalysis[]
  const dates = p.rows.flatMap((r) => [...r.actions.map((a) => a.seenAt), ...r.comments.map((c) => c.at ?? c.firstSeenAt)]).filter(Boolean)
  const heat = heatmap(dates)
  const comments = p.rows
    .flatMap((r) => r.comments.map((c) => ({ c, r })))
    .sort((a, b) => (b.c.at ?? b.c.firstSeenAt).localeCompare(a.c.at ?? a.c.firstSeenAt))
  const rows = [...p.rows].sort((a, b) => b.time.localeCompare(a.time))
  const maxAuthor = Math.max(1, ...p.authors.map((a) => a.n))
  const maxShare = Math.max(0.01, ...interests.topics.map((t) => t.share))

  const sections: string[] = []

  // Podsumowanie liczbowe.
  sections.push(`
<section>
  <h2>Podsumowanie</h2>
  <div class="stats">
    <div><b>${p.likes}</b><span>polubień</span></div>
    <div><b>${p.comments}</b><span>komentarzy</span></div>
    <div><b>${p.shares}</b><span>udostępnień</span></div>
    <div><b>${p.reels}</b><span>rolek</span></div>
    <div><b>${p.authors.length}</b><span>autorów</span></div>
  </div>
  <p>Aktywność zauważona od <b>${esc(dt(p.first))}</b> do <b>${esc(dt(p.last))}</b>.
  ${heat.peak.length ? `Najczęstsze pory: ${esc(heat.peak.join(", "))}.` : ""}</p>
  ${profile ? `<p class="muted">Profil IG: ${profile.followers?.toLocaleString("pl-PL") ?? "?"} obserwujących · ${profile.following?.toLocaleString("pl-PL") ?? "?"} obserwuje · ${profile.posts?.toLocaleString("pl-PL") ?? "?"} postów${profile.private ? " · konto prywatne" : ""}${profile.bio ? `<br>Bio: ${esc(profile.bio)}` : ""}</p>` : ""}
</section>`)

  // Analiza AI.
  if (analyzed.length) {
    const ent = (list: { label: string; reels: number }[]) => chips(list.map((e) => ({ label: e.label, n: e.reels })))
    sections.push(`
<section>
  <h2>Czym się interesuje — analiza treści rolek</h2>
  <p class="muted">${analyzed.length} z ${reelKeys.length} rolek przeanalizowanych${aiProfile?.model ? ` · model ${esc(aiProfile.model)}` : ""}. Wagi: komentarz 2×, udostępnienie 1,5×, polubienie 1×.</p>
  ${aiProfile?.summary ? `<blockquote>${esc(aiProfile.summary)}</blockquote>` : ""}
  ${aiProfile?.interests?.length ? `<ul class="interests">${aiProfile.interests.map((x) => `<li><b>${esc(x.label)}</b>${x.evidence ? ` — <span class="muted">${esc(x.evidence)}</span>` : ""}</li>`).join("")}</ul>` : ""}
  ${aiProfile?.formats?.length ? `<p>Ulubione formy rolek: ${esc(aiProfile.formats.join(", "))}.</p>` : ""}
  <h3>Tematy</h3>
  <table class="topics">${interests.topics
    .slice(0, 12)
    .map(
      (t) =>
        `<tr><td>${esc(t.label)}</td><td class="w">${bar(t.share, maxShare)}</td><td class="r">${Math.round(t.share * 100)}%</td><td class="r muted">${t.reels} rolek${t.lift >= 1.5 && analyzed.length >= 3 ? ` · <b class="lift">${t.lift.toFixed(1)}×</b>` : ""}</td></tr>`
    )
    .join("")}</table>
  <p class="muted small">„2.1×” = temat pojawia się u tej osoby ponad 2 razy częściej niż średnio we wszystkich przeanalizowanych rolkach.</p>
  ${interests.tags.length ? `<h3>Najczęstsze tagi</h3>${chips(interests.tags.map((t) => ({ label: t.tag, n: t.n })))}` : ""}
  <div class="cols">
    ${interests.brands.length ? `<div><h3>Marki i logo</h3>${ent(interests.brands)}</div>` : ""}
    ${interests.places.length ? `<div><h3>Miejsca w rolkach</h3>${ent(interests.places)}</div>` : ""}
  </div>
</section>`)
  }

  // Grupy podobnych rolek.
  if (groups?.groups.length) {
    sections.push(`
<section>
  <h2>Grupy podobnych rolek</h2>
  <p class="muted">${groups.groups.length} ${plural(groups.groups.length, "grupa", "grupy", "grup")} z ${groups.total} rolek · ${groups.method === "embeddings" ? `po znaczeniu (${esc(groups.model)})` : "po słowach i tagach"}.</p>
  <ol class="groups">${groups.groups
    .map(
      (g) => `<li><b>${esc(g.label)}</b> <span class="muted">— ${g.size} rolek${g.topics.length ? ` · ${esc(g.topics.map((t) => t.label).join(", "))}` : ""}</span>
      <ul>${g.reels
        .map((k) => ai.analyses[k])
        .filter(Boolean)
        .map((a) => `<li>@${esc(a.owner || "?")}: ${esc(a.summary || a.caption.slice(0, 140) || "(bez opisu)")}${safeUrl(a.link) ? ` <a href="${esc(a.link)}">rolka</a>` : ""}</li>`)
        .join("")}</ul></li>`
    )
    .join("")}</ol>
</section>`)
  }

  // Autorzy i godziny.
  sections.push(`
<section class="cols">
  <div>
    <h2>Czyje rolki najczęściej</h2>
    <table class="topics">${p.authors
      .slice(0, 12)
      .map((a) => `<tr><td>@${esc(a.owner || "?")}</td><td class="w">${bar(a.n, maxAuthor)}</td><td class="r">${a.n}</td></tr>`)
      .join("")}</table>
  </div>
  <div>
    <h2>Kiedy (dzień × godzina)</h2>
    ${heat.html}
  </div>
</section>`)

  // Komentarze.
  if (comments.length) {
    sections.push(`
<section>
  <h2>Komentarze (${comments.length})</h2>
  <table class="list">
    <tr><th>Kiedy</th><th>Pod rolką</th><th>Treść</th></tr>
    ${comments
      .map(
        ({ c, r }) =>
          `<tr><td class="nowrap">${c.at ? "" : "ok. "}${esc(dt(c.at ?? c.firstSeenAt))}${c.approx && c.at ? " <span class='muted'>(przybl.)</span>" : ""}</td><td>@${esc(r.owner || "?")}${safeUrl(r.link) ? ` <a href="${esc(r.link)}">↗</a>` : ""}</td><td>„${esc(c.text)}”</td></tr>`
      )
      .join("")}
  </table>
</section>`)
  }

  // Pełna historia.
  sections.push(`
<section>
  <h2>Pełna historia (${rows.length})</h2>
  <table class="list history">
    <tr><th>Kiedy</th><th></th><th>Co</th><th>Rolka</th></tr>
    ${rows
      .map((r) => {
        const a = ai.analyses[r.reelKey]
        const img = safeImg(thumbs[r.reelKey] ?? "")
        return `<tr>
          <td class="nowrap">${esc(dt(r.time))}</td>
          <td class="thumb">${img ? `<img src="${img}" alt="">` : ""}</td>
          <td class="nowrap">${esc(actionsOf(r).join(", "))}</td>
          <td><b>@${esc(r.owner || "?")}</b>${safeUrl(r.link) ? ` <a href="${esc(r.link)}">${esc(r.link.replace(/^https?:\/\/(www\.)?/, ""))}</a>` : ""}
            ${r.caption ? `<div class="muted">${esc(r.caption.slice(0, 220))}</div>` : ""}
            ${r.comments.map((c) => `<div>💬 „${esc(c.text)}”</div>`).join("")}
            ${reelLine(a, labelOf)}
          </td></tr>`
      })
      .join("")}
  </table>
</section>`)

  sections.push(`
<section class="method">
  <h2>Źródła i ograniczenia</h2>
  <ul>
    <li>Aktywność pochodzi z karty Rolki → Znajomi w aplikacji Instagram (emulator Androida): to <b>próbka</b> tego, co Instagram pokazał kontu badawczemu, nie pełna historia.</li>
    <li>Czas polubienia to moment zauważenia na ekranie; czasy komentarzy oznaczone „ok.” są przybliżone („2 godz.” na ekranie).</li>
    <li>Analiza AI opisuje <b>treść rolek</b> (tematy, marki, miejsca), nie cechy osoby. Program nie wnioskuje o poglądach, zdrowiu, orientacji, życiu prywatnym ani pochodzeniu.</li>
    <li>Wynik modelu językowego może zawierać błędy — przy ważnych ustaleniach sprawdź rolkę pod linkiem.</li>
  </ul>
</section>`)

  return `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Raport ${esc(name)} — OSINT-IG</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1c1917; margin: 0 auto; max-width: 980px; padding: 28px; background: #fff; }
  header { border-bottom: 3px solid #1c1917; padding-bottom: 12px; margin-bottom: 8px; }
  header h1 { font: 700 30px/1.1 Georgia, "Times New Roman", serif; margin: 0; }
  header .sub { color: #57534e; margin-top: 4px; }
  header .meta { display: flex; justify-content: space-between; gap: 12px; font-size: 11px; color: #78716c; margin-top: 10px; text-transform: uppercase; letter-spacing: .08em; }
  h2 { font: 700 15px/1.2 Georgia, serif; margin: 0 0 8px; padding-top: 4px; border-top: 1px solid #d6d3d1; padding-top: 10px; }
  h3 { font-size: 12px; margin: 12px 0 6px; text-transform: uppercase; letter-spacing: .06em; color: #57534e; }
  section { margin: 18px 0; break-inside: auto; }
  .note { border: 1px solid #d6d3d1; background: #fafaf9; padding: 10px 12px; white-space: pre-wrap; }
  .stats { display: flex; gap: 10px; flex-wrap: wrap; margin: 6px 0 10px; }
  .stats div { border: 1px solid #d6d3d1; padding: 8px 14px; min-width: 96px; }
  .stats b { display: block; font: 700 22px Georgia, serif; }
  .stats span { font-size: 11px; color: #78716c; text-transform: uppercase; letter-spacing: .06em; }
  .muted { color: #78716c; }
  .small { font-size: 11px; }
  blockquote { margin: 8px 0; padding: 6px 12px; border-left: 3px solid #c2410c; font-size: 14px; }
  .interests { margin: 6px 0; padding-left: 18px; }
  table { border-collapse: collapse; }
  .topics td { padding: 2px 8px 2px 0; vertical-align: middle; }
  .topics .w { width: 260px; }
  .r { text-align: right; white-space: nowrap; }
  .bar { display: block; height: 8px; background: #f1efec; }
  .bar span { display: block; height: 100%; background: #c2410c; }
  .lift { color: #15803d; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { border: 1px solid #d6d3d1; padding: 1px 7px; font-size: 12px; }
  .chip i { font-style: normal; color: #78716c; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
  .heat { border-spacing: 2px; border-collapse: separate; font-size: 9px; color: #78716c; }
  .heat td { width: 13px; height: 13px; }
  .heat th { font-weight: 400; padding-right: 3px; }
  .groups > li { margin-bottom: 6px; }
  .groups ul { margin: 2px 0; padding-left: 16px; color: #44403c; }
  .list { width: 100%; }
  .list th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: #78716c; border-bottom: 1px solid #1c1917; padding: 4px 6px; }
  .list td { border-bottom: 1px solid #e7e5e4; padding: 5px 6px; vertical-align: top; }
  .list tr { break-inside: avoid; }
  .nowrap { white-space: nowrap; }
  .thumb img { width: 34px; height: 60px; object-fit: cover; border: 1px solid #d6d3d1; }
  .ai { margin-top: 3px; padding-left: 6px; border-left: 2px solid #fdba74; }
  a { color: #9a3412; word-break: break-all; }
  .method { font-size: 12px; color: #44403c; }
  footer { margin-top: 24px; font-size: 10px; color: #a8a29e; text-align: center; }
  @media print { body { padding: 0; max-width: none; } a { color: inherit; } .cols { grid-template-columns: 1fr 1fr; } }
</style>
</head>
<body>
<header>
  <h1>${esc(name)}</h1>
  <div class="sub">${esc(fullName || "—")}${p.names.filter((n) => n !== p.username).length ? ` · na ekranie IG: ${esc(p.names.filter((n) => n !== p.username).join(", "))}` : ""}${p.username ? ` · <a href="https://www.instagram.com/${esc(encodeURIComponent(p.username))}/">instagram.com/${esc(p.username)}</a>` : ""}</div>
  <div class="meta"><span>Raport OSINT-IG · Baza znajomych</span><span>wygenerowano ${esc(dt(now.toISOString()))}</span></div>
</header>
${note?.trim() ? `<section><h2>Notatka</h2><div class="note">${esc(note.trim())}</div></section>` : ""}
${sections.join("\n")}
<footer>OSINT-IG · raport wygenerowany lokalnie · ${esc(now.toISOString())}</footer>
</body>
</html>`
}

/** Nazwa pliku raportu. */
export const reportFileName = (p: PersonSummary, d = new Date()) =>
  `raport-${(p.username || p.names[0] || "osoba").replace(/[^\p{L}\p{N}._-]+/gu, "_")}-${d.toISOString().slice(0, 10)}.html`
