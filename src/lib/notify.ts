/*
 * Powiadomienia systemowe (Notification API). W przeglądarce działają na localhost po zgodzie
 * użytkownika. Gdzie ich nie ma albo są zablokowane, program pokazuje komunikat i licznik u siebie.
 */

export type NotifyState = "unsupported" | "default" | "granted" | "denied"

export function notifyState(): NotifyState {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported"
  return Notification.permission as NotifyState
}

/** Prosi o zgodę na powiadomienia (tylko po kliknięciu użytkownika, inaczej przeglądarka odmówi). */
export async function askNotify(): Promise<NotifyState> {
  if (notifyState() === "unsupported") return "unsupported"
  try {
    return (await Notification.requestPermission()) as NotifyState
  } catch {
    return notifyState()
  }
}

/** Pokazuje powiadomienie systemowe; false, gdy nie wolno albo się nie da. */
export function systemNotify(title: string, body: string, opts: { tag?: string; onClick?: () => void } = {}): boolean {
  if (notifyState() !== "granted") return false
  try {
    const n = new Notification(title, { body, tag: opts.tag, icon: "/favicon.svg" })
    n.onclick = () => {
      try {
        window.focus()
      } catch {
        /* okno mogło zostać zamknięte */
      }
      opts.onClick?.()
      n.close()
    }
    return true
  } catch {
    // np. Chrome na Androidzie wymaga service workera; zostaje komunikat w programie
    return false
  }
}
