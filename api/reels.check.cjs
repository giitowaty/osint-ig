const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseReelRef, shortcodeToId, fetchReelLikers, fetchUserReels } = require("./reels");
const { resetCooldown } = require("./instagram");
const { Trace } = require("./trace");

const session = { cookie: "sessionid=synthetic", csrf: "synthetic", userId: "9", names: ["sessionid"] };
const json = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

test("reel links, shortcodes and numeric IDs are parsed; junk is rejected", () => {
  // Znana para shortcode ↔ id: "B" = 1, "BA" = 64.
  assert.equal(shortcodeToId("B"), "1");
  assert.equal(shortcodeToId("BA"), "64");
  const a = parseReelRef("https://www.instagram.com/reel/C9xYz_AbCdE/?igsh=abc");
  assert.equal(a.code, "C9xYz_AbCdE");
  assert.match(a.id, /^\d+$/);
  assert.equal(parseReelRef("instagram.com/someone/reel/C9xYz_AbCdE").code, "C9xYz_AbCdE");
  assert.equal(parseReelRef("https://instagram.com/p/C9xYz_AbCdE/").id, a.id);
  assert.deepEqual(parseReelRef("3412345678901234567_123"), { code: null, id: "3412345678901234567" });
  assert.throws(() => parseReelRef(""), (e) => e.code === "BAD_REQUEST");
  assert.throws(() => parseReelRef("https://example.com/x y"), (e) => e.code === "BAD_REQUEST");
});

test("likers: reel info + likers are normalized, top_likers kept, counts reported", async () => {
  const original = global.fetch;
  try {
    global.fetch = async (url, options) => {
      assert.equal(options.headers.Cookie, session.cookie);
      if (url.includes("/info/")) {
        return json({ items: [{ pk: "77", code: "C9xYz_AbCdE", product_type: "clips", media_type: 2, like_count: 3, play_count: 900,
          taken_at: 1700000000, user: { username: "Owner" }, caption: { text: "hej" }, top_likers: ["Friend_A", "bad name!"],
          facepile_top_likers: [{ pk: 5, username: "friend_b" }], image_versions2: { candidates: [{ url: "https://x.cdninstagram.com/a.jpg", width: 640 }] } }] });
      }
      assert.match(url, /\/media\/\d+\/likers\//);
      return json({ users: [{ pk: 1, username: "Friend_A", full_name: "A" }, { pk: 1, username: "friend_a" }, { pk: 2, username: "stranger" }, null], user_count: 3 });
    };
    const r = await fetchReelLikers(new Trace("t"), parseReelRef("C9xYz_AbCdE"), session);
    assert.equal(r.reel.owner, "owner");
    assert.equal(r.reel.url, "https://www.instagram.com/reel/C9xYz_AbCdE/");
    assert.equal(r.reel.playCount, 900);
    assert.deepEqual(r.reel.topLikers, ["friend_a", "friend_b"]);
    assert.deepEqual(r.likers.map((x) => x.username), ["friend_a", "stranger"]);
    assert.equal(r.likerCount, 3);
    assert.equal(r.truncated, true);
  } finally { global.fetch = original; resetCooldown(); }
});

test("likers: a deleted reel (HTTP 404) is reported as a missing reel, not a missing account", async () => {
  const original = global.fetch;
  resetCooldown();
  try {
    global.fetch = async () => new Response(JSON.stringify({ message: "Media not found or unavailable", status: "fail" }),
      { status: 404, headers: { "content-type": "application/json" } });
    await assert.rejects(fetchReelLikers(new Trace("t"), parseReelRef("C9xYz_AbCdE"), session), (e) => {
      assert.equal(e.code, "IG_NOT_FOUND");
      assert.match(e.message, /rolki/);
      assert.match(e.hint, /usunięta/);
      return true;
    });
  } finally { global.fetch = original; }
});

test("user reels: clips feed is paged and deduplicated; falls back to the plain feed when refused", async () => {
  const original = global.fetch;
  try {
    let clipsCalls = 0;
    global.fetch = async (url, options) => {
      if (url.includes("web_profile_info")) return json({ data: { user: { id: "123", username: "target" } } });
      if (url.includes("/clips/user/")) {
        clipsCalls++;
        assert.equal(options.method, "POST");
        assert.equal(options.body.get("target_user_id"), "123");
        if (clipsCalls === 1) return json({ items: [{ media: { code: "AAAAAA", pk: "1" } }, { media: { code: "BBBBBB", pk: "2" } }], paging_info: { more_available: true, max_id: "m1" } });
        assert.equal(options.body.get("max_id"), "m1");
        return json({ items: [{ media: { code: "BBBBBB", pk: "2" } }, { media: { code: "CCCCCC", pk: "3" } }], paging_info: { more_available: false } });
      }
      throw new Error("unexpected " + url);
    };
    const r = await fetchUserReels(new Trace("t"), "target", session, 10);
    assert.deepEqual(r.reels.map((x) => x.code), ["AAAAAA", "BBBBBB", "CCCCCC"]);

    global.fetch = async (url) => {
      if (url.includes("web_profile_info")) return json({ data: { user: { id: "123", username: "target" } } });
      if (url.includes("/clips/user/")) return new Response("", { status: 403 });
      assert.match(url, /feed\/user\/123\//);
      return json({ items: [{ code: "VIDEO1", pk: "1", media_type: 2 }, { code: "PHOTO1", pk: "2", media_type: 1 }] });
    };
    const fb = await fetchUserReels(new Trace("t"), "target", session, 10);
    assert.deepEqual(fb.reels.map((x) => x.code), ["VIDEO1"]);
  } finally { global.fetch = original; resetCooldown(); }
});

test("reel comments: pages via min_id, exact timestamps", async () => {
  const { fetchReelComments } = require("./reels");
  const original = global.fetch;
  try {
    let calls = 0;
    global.fetch = async (url) => {
      calls++;
      assert.match(url, /\/media\/\d+\/comments\//);
      if (calls === 1) return json({ comments: [{ user: { username: "Ola_N" }, text: "Super", created_at: 1764877560, comment_like_count: 2 }], next_min_id: "c2" });
      assert.match(url, /min_id=c2/);
      return json({ comments: [{ user: { username: "tom.x" }, text: "haha", created_at: 1764877000 }, { user: {}, text: "x" }] });
    };
    const r = await fetchReelComments(new Trace("t"), parseReelRef("C9xYz_AbCdE"), session, 5);
    assert.deepEqual(r.map((c) => [c.username, c.text, c.at]), [
      ["ola_n", "Super", new Date(1764877560 * 1000).toISOString()],
      ["tom.x", "haha", new Date(1764877000 * 1000).toISOString()],
    ]);
  } finally { global.fetch = original; resetCooldown(); }
});
