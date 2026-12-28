/* Logowanie na Instagrama w osobnym oknie przeglądarki: przycisk i okienko z postępem. */

import * as React from "react"
import { LogInIcon, RotateCwIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { loginWithWindow } from "@/lib/actions"
import { cancelJob, navigate, setState, useStore } from "@/lib/store"

/** Czy na ten błąd pomaga zalogowanie. Limit i ściana logowania: tylko gdy nie ma jeszcze żadnej sesji. */
export const loginHelps = (code: string | undefined, anySession: boolean) =>
  ["SESSION_MISSING", "IG_SESSION_INVALID", "IG_CHECKPOINT"].includes(code ?? "") ||
  (!anySession && ["IG_LOGIN_REQUIRED", "IG_RATE_LIMITED"].includes(code ?? ""))

export function LoginButton({
  onDone,
  children = "Zaloguj się",
  ...props
}: Omit<React.ComponentProps<typeof Button>, "onClick"> & { onDone?: () => void }) {
  return (
    <Button {...props} onClick={() => void loginWithWindow(onDone)}>
      <LogInIcon data-icon="inline-start" />
      {children}
    </Button>
  )
}

/** Montowane raz w App. Trwającego logowania nie zamyka przypadkowe kliknięcie obok, tylko „Przerwij”. */
export function LoginDialog() {
  const login = useStore((s) => s.login)
  const jobId = login && "jobId" in login ? login.jobId : undefined
  const step = useStore((s) => s.jobs.find((j) => j.id === jobId)?.steps.at(-1)?.label)
  if (!login) return null
  const close = () => setState({ login: undefined })

  if ("error" in login)
    return (
      <Dialog open onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Logowanie nie wyszło</DialogTitle>
            <DialogDescription>
              <span className="block font-medium text-foreground">{login.error.message}</span>
              {login.error.hint}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                close()
                navigate("session")
              }}
            >
              Inne sposoby
            </Button>
            <Button onClick={login.retry}>
              <RotateCwIcon data-icon="inline-start" />
              Spróbuj ponownie
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

  return (
    <Dialog open>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Logowanie na Instagrama</DialogTitle>
          <DialogDescription>
            Zaloguj się w oknie Instagrama, które się otwiera. Potem samo się zamknie. Nie widzisz go? Poszukaj na pasku zadań.
          </DialogDescription>
        </DialogHeader>
        <p className="flex items-center gap-2 border bg-muted/30 p-3 font-medium" role="status">
          <Spinner className="size-4 shrink-0" />
          {step ?? "Otwieram okno logowania"}
        </p>
        <ul className="flex list-disc flex-col gap-1 pl-4 text-muted-foreground">
          <li>Użyj konta pomocniczego, nie głównego.</li>
          <li>Hasło wpisujesz na stronie Instagrama. Program go nie widzi.</li>
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={() => jobId && cancelJob(jobId)}>
            Przerwij
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
