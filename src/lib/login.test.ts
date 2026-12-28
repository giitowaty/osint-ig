/*
 * Logowanie w osobnym oknie: gdzie w puli ląduje konto, co dzieje się po udanym,
 * niepełnym, nieudanym i przerwanym logowaniu. Mockujemy tylko klienta API.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { dayKey } from "./pace"
import type { ApiErrorBody, LoginResult } from "./types"

const stream = vi.fn()
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn() } }))
vi.mock("./persist", () => ({ flushSaved: vi.fn(async () => true) }))
vi.mock("./api", async (importOriginal) => ({ ...(await importOriginal<typeof import("./api")>()), streamJob: stream }))

let actions: typeof import("./actions")
let store: typeof import("./store")
let AppError: typeof import("./api").AppError

beforeEach(async () => {
  vi.resetModules()
  stream.mockReset()
  store = await import("./store")
  actions = await import("./actions")
  AppError = (await import("./api")).AppError
})

const result = (userId: string, over: Partial<LoginResult> = {}): LoginResult => ({
  ok: true, cookie: `sessionid=${userId}%3Aabc; ds_user_id=${userId}`, names: ["sessionid", "ds_user_id"], userId, expires: 1,
  who: { ok: true, username: `konto${userId}`, userId }, error: null, ...over,
})
const error = (code: string): ApiErrorBody => ({ code, message: code, origin: "server" })
const accounts = () => store.getState().sessions.map((e) => [e.id, e.account])
const add = (id: string, patch: Partial<import("./store").SessionEntry> = {}) =>
  store.patchSessionEntry(store.addSessionSlot(), { cookie: `sessionid=${id}%3Ax`, account: `konto${id}`, meta: { names: [], userId: id }, ...patch })

describe("logowanie w oknie", () => {
  it("podłącza sprawdzone konto i ponawia to, co bez sesji się nie udało", async () => {
    stream.mockResolvedValue(result("1"))
    const retry = vi.fn()
    await actions.loginWithWindow(retry)
    expect(stream.mock.calls[0][0]).toBe("/api/login")
    expect(stream.mock.calls[0][1].headers).toEqual({ "x-osint-bridge": "1" })
    expect(store.getState().session).toMatchObject({ cookie: "sessionid=1%3Aabc; ds_user_id=1", account: "konto1", meta: { format: "login", userId: "1" } })
    expect(store.getState().session.verifiedAt).toBeGreaterThan(0)
    expect(store.getState().login).toBeUndefined()
    expect(retry).toHaveBeenCalledOnce()
  })

  it("odświeża to samo konto, także niesprawdzone, zamiast dodawać drugi wiersz", async () => {
    add("1")
    store.patchSessionEntry(store.addSessionSlot(), { cookie: "mid=x; sessionid=2%3Ay" }) // wklejone, bez ID w meta
    stream.mockResolvedValueOnce(result("2")).mockResolvedValueOnce(result("1"))
    await actions.loginWithWindow()
    await actions.loginWithWindow()
    expect(accounts()).toEqual([["1", "konto1"], ["2", "konto2"]])
    expect(store.getState().sessions[0].cookie).toContain("%3Aabc")
  })

  it("zajmuje pusty wiersz albo konto z martwą sesją, ale bez jego licznika; działających nie rusza", async () => {
    add("1", { error: error("IG_SESSION_INVALID") })
    add("2")
    store.setState({ usage: { "1": { day: dayKey(new Date()), count: 7 } } })
    stream.mockResolvedValueOnce(result("3")).mockResolvedValueOnce(result("4"))
    await actions.loginWithWindow()
    expect(accounts()).toEqual([["3", "konto3"], ["2", "konto2"]])
    expect(store.usageToday("3")).toBe(0)
    await actions.loginWithWindow()
    expect(accounts()).toEqual([["3", "konto3"], ["2", "konto2"], ["4", "konto4"]])
  })

  it("zapisuje konto, którego nie udało się sprawdzić, i pokazuje powód", async () => {
    stream.mockResolvedValue(result("1", { who: null, error: error("IG_RATE_LIMITED") }))
    const retry = vi.fn()
    await actions.loginWithWindow(retry)
    expect(store.getState().session).toMatchObject({ account: "", error: { code: "IG_RATE_LIMITED" } })
    expect(store.getState().session.verifiedAt).toBeUndefined()
    expect(store.getState().view).toBe("session")
    expect(retry).not.toHaveBeenCalled()
  })

  it("po błędzie pozwala spróbować ponownie z tym samym dalszym ciągiem", async () => {
    stream.mockRejectedValueOnce(new AppError(error("LOGIN_CLOSED"))).mockResolvedValueOnce(result("1"))
    const retry = vi.fn()
    await actions.loginWithWindow(retry)
    const login = store.getState().login
    if (!login || !("error" in login)) throw new Error("brak błędu logowania")
    expect(login.error.code).toBe("LOGIN_CLOSED")
    expect(store.getState().sessions).toEqual([])
    login.retry()
    await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce())
  })

  it("przerwanie zamyka okienko bez błędu, a drugie kliknięcie nie otwiera drugiego okna", async () => {
    stream.mockImplementation((_path, { signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new AppError(error("CANCELLED"))))))
    const first = actions.loginWithWindow()
    await actions.loginWithWindow()
    expect(stream).toHaveBeenCalledOnce()
    const login = store.getState().login
    if (!login || !("jobId" in login)) throw new Error("logowanie nie trwa")
    store.cancelJob(login.jobId)
    await first
    expect(store.getState().login).toBeUndefined()
    expect(store.getState().jobs[0].status).toBe("cancelled")
  })
})
