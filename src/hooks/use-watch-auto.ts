import * as React from "react"

import { AUTO_KEY, autoTick, releaseAutoLease, reloadAutoFromStorage } from "@/lib/watch-auto"

/**
 * Harmonogram automatycznego sprawdzania obserwujących: co minutę patrzy, czy któreś konto
 * czeka na sprawdzenie. Działa, gdy program jest otwarty; pierwszy krok chwilę po starcie,
 * żeby nie dokładać zapytań do ładowania aplikacji.
 */
export function useWatchAuto() {
  React.useEffect(() => {
    const tick = () => void autoTick().catch(() => {})
    const first = window.setTimeout(tick, 15_000)
    const every = window.setInterval(tick, 60_000)
    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTO_KEY) reloadAutoFromStorage()
    }
    window.addEventListener("storage", onStorage)
    window.addEventListener("pagehide", releaseAutoLease)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(every)
      window.removeEventListener("storage", onStorage)
      window.removeEventListener("pagehide", releaseAutoLease)
      releaseAutoLease()
    }
  }, [])
}
