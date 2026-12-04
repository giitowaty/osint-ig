import { describe, expect, it } from "vitest"

import { byFriend, exportCsv, friendHits, parseUserList, type ReelRecord } from "./reels"
import type { Reel } from "./types"

const reel = (code: string, owner: string, topLikers: string[] = []): Reel => ({
  code, id: code, url: `https://www.instagram.com/reel/${code}/`, owner, caption: "", isReel: true,
  likeCount: 10, commentCount: 0, playCount: 100, takenAt: "2026-11-01T10:00:00.000Z", thumb: "", likesHidden: false, topLikers,
})
const rec = (code: string, owner: string, likers: string[], top: string[] = []): ReelRecord => ({
  reel: reel(code, owner, top), likers, likerCount: likers.length, truncated: false, source: "link", checkedAt: 0,
})

describe("polubienia rolek", () => {
  it("parsuje listę kont z różnych formatów", () => {
    expect(parseUserList("@Ala, https://instagram.com/ola_k/  zly nick!\nala")).toEqual(["ala", "ola_k", "zly"])
  })

  it("łączy dopasowania z listy polubień i wskazania IG", () => {
    const r = rec("A1", "autor", ["ala", "obcy", "ola"], ["ola", "ewa"])
    expect(friendHits(r, new Set(["ala", "ola"]))).toEqual([
      { username: "ala", via: ["lista"] },
      { username: "ewa", via: ["ig"] },
      { username: "ola", via: ["lista", "ig"] },
    ])
    // Bez listy znajomych zostają tylko osoby wskazane przez IG.
    expect(friendHits(r, new Set()).map((h) => h.username)).toEqual(["ewa", "ola"])
  })

  it("grupuje wg znajomego z linkami i eksportuje CSV", () => {
    const s = {
      records: { A1: rec("A1", "x", ["ala", "ola"]), B2: rec("B2", "y", ["ala"]) },
      order: ["A1", "B2"],
      friends: { users: ["ala", "ola"], source: "test", updatedAt: 0 },
    }
    const rows = byFriend(s)
    expect(rows.map((r) => [r.username, r.reels.map((x) => x.url)])).toEqual([
      ["ala", ["https://www.instagram.com/reel/A1/", "https://www.instagram.com/reel/B2/"]],
      ["ola", ["https://www.instagram.com/reel/A1/"]],
    ])
    const csv = exportCsv(s).split("\r\n")
    expect(csv).toHaveLength(4)
    expect(csv[1]).toContain("ala,https://www.instagram.com/reel/A1/,x,lista")
  })
})
