"use strict";

/* ----------------------------------------------------------------------------
 * Moduł „Polubienia rolek”: kto ze znajomych polubił jaką rolkę.
 *
 *  • parseReelRef     — link do rolki / posta albo sam shortcode → { code, id },
 *  • fetchReelLikers  — dane rolki + lista kont, które ją polubiły (z sesją IG),
 *  • fetchUserReels   — ostatnie rolki wskazanego profilu (z sesją IG).
 *
 * Instagram pokazuje polubienia rolek każdemu zalogowanemu (o ile autor nie
 * ukrył licznika), a w danych rolki podaje też `top_likers` / facepile, czyli
 * obserwowane przez Ciebie konta, które ją polubiły („Lubi to: X i inni”).
 * Wyświetleń konkretnych osób IG nie udostępnia nikomu — moduł ich nie zbiera.
 *
 * Wymaga sesji (cookie) — tak jak listy obserwujących; podlega tym samym
 * limitom i cooldownowi per konto co reszta zapytań (igGet).
 * -------------------------------------------------------------------------- */

const { ApiError } = require("./errors");
const { igGet, fetchProfileUser } = require("./instagram");

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const USERNAME = /^[A-Za-z0-9._]{1,30}$/;

/** Shortcode → ID mediów (base64 IG na BigInt). Dłuższe kody prywatnych postów mają doklejony sufiks. */
function shortcodeToId(code) {
  let id = 0n;
  for (const ch of code.slice(0, 11)) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new ApiError("BAD_REQUEST", { stage: "validate", message: `Niepoprawny znak „${ch}” w kodzie rolki.` });
    id = id * 64n + BigInt(v);
  }
  return id.toString();
}

/** Akceptuje: https://www.instagram.com/reel/CODE/, /reels/CODE, /p/CODE, /tv/CODE, sam CODE albo ID liczbowe. */
function parseReelRef(raw) {
  const v = String(raw || "").trim();
  if (!v) throw new ApiError("BAD_REQUEST", { stage: "validate", message: "Brak linku do rolki (parametr reel)." });
  // ID mediów (np. „3412…_123” z API) sprawdzamy przed shortcode — oba zawierają cyfry i „_”.
  if (/^\d{5,30}(_\d+)?$/.test(v)) return { code: null, id: v.split("_")[0] };
  const m = v.match(/instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,60})/i);
  const code = m ? m[1] : /^[A-Za-z0-9_-]{5,60}$/.test(v) ? v : null;
  if (code) return { code, id: shortcodeToId(code) };
  throw new ApiError("BAD_REQUEST", {
    stage: "validate",
    message: `„${v.slice(0, 60)}” nie wygląda na link do rolki Instagram.`,
    hint: "Wklej link w postaci https://www.instagram.com/reel/KOD/ (z aplikacji: Udostępnij → Kopiuj link).",
  });
}

const reelUrl = (code) => `https://www.instagram.com/reel/${code}/`;

function bestThumb(item) {
  const c = item?.image_versions2?.candidates;
  if (Array.isArray(c) && c.length) {
    // Najmniejsza miniatura ≥ 300 px — wystarczy do listy, a mniej waży.
    const ok = c.filter((x) => x && x.url && (x.width || 0) >= 300).sort((a, b) => a.width - b.width);
    return (ok[0] || c[0]).url || "";
  }
  return item?.carousel_media?.[0] ? bestThumb(item.carousel_media[0]) : "";
}

function cleanUser(u) {
  if (!u || !USERNAME.test(u.username || "")) return null;
  return {
    username: u.username.toLowerCase(),
    id: String(u.pk || u.pk_id || u.id || ""),
    fullName: String(u.full_name || "").slice(0, 120),
    avatar: u.profile_pic_url || "",
    private: !!u.is_private,
    verified: !!u.is_verified,
  };
}

/** Normalizuje obiekt mediów IG (v1 API) do opisu rolki. */
function normalizeReel(item) {
  const code = item.code || "";
  const top = new Set();
  for (const n of Array.isArray(item.top_likers) ? item.top_likers : []) {
    if (typeof n === "string" && USERNAME.test(n)) top.add(n.toLowerCase());
  }
  for (const u of Array.isArray(item.facepile_top_likers) ? item.facepile_top_likers : []) {
    const c = cleanUser(u);
    if (c) top.add(c.username);
  }
  const caption = item.caption && typeof item.caption.text === "string" ? item.caption.text : "";
  return {
    code,
    id: String(item.pk || String(item.id || "").split("_")[0] || ""),
    url: code ? reelUrl(code) : "",
    owner: item.user?.username ? String(item.user.username).toLowerCase() : "",
    ownerAvatar: item.user?.profile_pic_url || "",
    caption: caption.slice(0, 400),
    isReel: item.product_type === "clips" || item.media_type === 2,
    likeCount: typeof item.like_count === "number" ? item.like_count : null,
    commentCount: typeof item.comment_count === "number" ? item.comment_count : null,
    playCount: [item.play_count, item.ig_play_count, item.view_count].find((x) => typeof x === "number") ?? null,
    takenAt: item.taken_at ? new Date(item.taken_at * 1000).toISOString() : null,
    thumb: bestThumb(item),
    likesHidden: !!item.like_and_view_counts_disabled,
    topLikers: [...top],
  };
}

/**
 * Dane rolki + lista polubień. IG zwraca jednorazowo do ~1000 ostatnich
 * polubień (bez paginacji w API web); przy większych rolkach lista jest
 * niepełna — zaznaczamy to w `truncated`.
 */
async function fetchReelLikers(trace, ref, session, limit = 1000) {
  const { id, code } = ref;
  const referer = code ? reelUrl(code) : "https://www.instagram.com/";
  const notFound = { message: "Instagram nie zna takiej rolki.",
    hint: "Rolka mogła zostać usunięta albo jest na prywatnym koncie, którego Twoje konto nie obserwuje. Sprawdź link." };
  const { json: info, upstream } = await igGet(trace, {
    stage: "fetch", label: `GET media info ${code || id}`, url: `https://www.instagram.com/api/v1/media/${id}/info/`,
    referer, session, notFound,
  });
  const item = Array.isArray(info?.items) ? info.items[0] : null;
  if (!item) throw new ApiError("IG_NOT_FOUND", { stage: "fetch", upstream, message: "Instagram nie zwrócił danych rolki.",
    hint: "Rolka mogła zostać usunięta albo jest na prywatnym koncie, którego Twoje konto nie obserwuje." });
  const reel = normalizeReel(item);
  if (!reel.code && code) { reel.code = code; reel.url = reelUrl(code); }

  const { json } = await igGet(trace, {
    stage: "list", label: `GET likers ${reel.code || id}`, url: `https://www.instagram.com/api/v1/media/${id}/likers/`,
    referer, session, notFound,
  });
  if (!json || !Array.isArray(json.users)) {
    throw new ApiError("IG_BAD_RESPONSE", { stage: "list", message: "Instagram nie zwrócił listy polubień rolki." });
  }
  const seen = new Set();
  const likers = [];
  for (const u of json.users) {
    const c = cleanUser(u);
    if (!c || seen.has(c.username)) continue;
    seen.add(c.username);
    likers.push(c);
    if (likers.length >= limit) break;
  }
  const total = typeof json.user_count === "number" ? json.user_count : reel.likeCount;
  const truncated = total != null ? total > likers.length : false;
  trace.log("info", `@${reel.owner || "?"} · ${reel.code}: ${likers.length} polubień pobranych` +
    (total != null ? ` z ${total}` : "") + (reel.topLikers.length ? ` · IG wskazał ${reel.topLikers.length} obserwowanych` : ""));
  return { ok: true, reel, likers, likerCount: total ?? likers.length, truncated };
}

/** Ostatnie rolki profilu: najpierw dedykowany feed rolek, w razie odmowy — zwykły feed filtrowany po wideo. */
async function fetchUserReels(trace, username, session, limit = 12) {
  const user = await fetchProfileUser(trace, username, session);
  const userId = String(user.id || user.pk || "");
  if (!userId) throw new ApiError("IG_BAD_RESPONSE", { stage: "fetch", message: "Nie udało się ustalić ID konta." });
  if (user.is_private && !user.followed_by_viewer) {
    trace.log("warn", `@${username} jest prywatne — rolki widoczne tylko, jeśli konto sesji je obserwuje.`);
  }
  const cap = Math.min(Math.max(1, limit || 12), 60);
  const referer = `https://www.instagram.com/${encodeURIComponent(username)}/reels/`;
  const out = [];
  try {
    let maxId = "";
    for (let page = 1; out.length < cap && page <= 6; page++) {
      if (trace.cancelled) break;
      const body = new URLSearchParams({ target_user_id: userId, page_size: String(Math.min(12, cap)), include_feed_video: "true" });
      if (maxId) body.set("max_id", maxId);
      const { json } = await igGet(trace, {
        stage: "list", label: `POST clips/user @${username} · strona ${page}`, url: "https://www.instagram.com/api/v1/clips/user/",
        method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://www.instagram.com" },
        referer, session,
      });
      const items = Array.isArray(json?.items) ? json.items.map((x) => x && x.media).filter(Boolean) : [];
      for (const it of items) out.push(normalizeReel(it));
      const next = json?.paging_info?.more_available ? json.paging_info.max_id : null;
      if (!items.length || !next || next === maxId) break;
      maxId = String(next);
    }
  } catch (e) {
    if (["IG_RATE_LIMITED", "IG_CHECKPOINT", "IG_SESSION_INVALID"].includes(e.code)) throw e;
    trace.log("warn", `Feed rolek odrzucony (${e.code || e.message}) — próbuję zwykłego feedu profilu.`);
    const { json } = await igGet(trace, {
      stage: "list", label: `GET feed @${username}`, url: `https://www.instagram.com/api/v1/feed/user/${userId}/?count=${Math.min(33, cap * 2)}`,
      referer, session,
    });
    for (const it of Array.isArray(json?.items) ? json.items : []) {
      const r = normalizeReel(it);
      if (r.isReel) out.push(r);
    }
  }
  const unique = [...new Map(out.filter((r) => r.code).map((r) => [r.code, r])).values()].slice(0, cap);
  trace.emit({ type: "progress", stage: "list", current: unique.length, total: cap, label: `${unique.length} rolek` });
  return { ok: true, username: String(user.username || username).toLowerCase(), userId, reels: unique };
}

/**
 * Komentarze rolki (najnowsze strony) z dokładnym czasem: [{ username, text, at, likes, replies }].
 * `maxPages` ogranicza liczbę zapytań (ok. 15–20 komentarzy na stronę).
 */
async function fetchReelComments(trace, ref, session, maxPages = 5) {
  const { id, code } = ref;
  const referer = code ? reelUrl(code) : "https://www.instagram.com/";
  const out = [];
  let cursor = "";
  for (let page = 1; page <= Math.min(Math.max(1, maxPages), 20); page++) {
    if (trace.cancelled) break;
    const url = `https://www.instagram.com/api/v1/media/${id}/comments/?can_support_threading=true&permalink_enabled=false` +
      (cursor ? `&min_id=${encodeURIComponent(cursor)}` : "");
    const { json } = await igGet(trace, { stage: "list", label: `GET komentarze ${code || id} · strona ${page}`, url, referer, session });
    if (!json || !Array.isArray(json.comments)) {
      throw new ApiError("IG_BAD_RESPONSE", { stage: "list", message: "Instagram nie zwrócił komentarzy rolki." });
    }
    for (const c of json.comments) {
      const u = c && c.user && String(c.user.username || "").toLowerCase();
      if (!u || !USERNAME.test(u) || typeof c.text !== "string") continue;
      out.push({ username: u, text: c.text.slice(0, 1000), at: c.created_at ? new Date(c.created_at * 1000).toISOString() : null,
        likes: c.comment_like_count ?? null, replies: c.child_comment_count ?? null });
    }
    const next = json.next_min_id || json.next_max_id || "";
    if (!next || next === cursor || !json.comments.length) break;
    cursor = typeof next === "string" ? next : JSON.stringify(next);
    await new Promise((r) => setTimeout(r, 700 + Math.random() * 1600));
  }
  trace.log("info", `${code || id}: pobrano ${out.length} komentarzy.`);
  return out;
}

module.exports = { parseReelRef, shortcodeToId, normalizeReel, fetchReelLikers, fetchUserReels, fetchReelComments };
