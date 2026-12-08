/* Magazyn danych backendu (api/db.js): SQLite albo pliki JSON, kopie zapasowe, eksport. */

import { apiBase } from "./runtime"

export interface DbInfo {
  mode: "sqlite" | "json"
  reason: string
  file: string
  dataDir: string
  size: number
  sqliteVersion: string
  collections: { name: string; label: string; rows: number }[]
  backups: { name: string; size: number; at: string }[]
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${await apiBase()}${path}`)
  const j = await res.json().catch(() => null)
  if (!res.ok || !j?.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`)
  return j as T
}

export const fetchDbInfo = () => get<DbInfo & { ok: true }>("/api/db/info")
export const backupDb = () => get<{ backup: { name: string; size: number }; info: DbInfo }>("/api/db/backup")

/** Pobiera plik z backendu i zapisuje go w przeglądarce (działa też w aplikacji desktopowej). */
async function saveFrom(path: string, name: string) {
  const res = await fetch(`${await apiBase()}${path}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const blob = await res.blob()
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export const exportDb = () => saveFrom("/api/db/export", `osint-ig-dane-${new Date().toISOString().slice(0, 10)}.json`)
export const downloadBackup = (name: string) => saveFrom(`/api/db/backup/file?name=${encodeURIComponent(name)}`, name)

export const fmtBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} kB` : `${(n / 1024 ** 2).toFixed(1)} MB`
