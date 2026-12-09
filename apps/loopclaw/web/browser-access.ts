import { useEffect, useState } from 'react'

/**
 * The browser-access routes as the page reaches them; `src/webchat/browser-access.ts` mounts them
 * under the same `/webchat` prefix through the framework's `createBrowserAccess`.
 */
export const ACCESS_SESSION = '/webchat/access/session'
export const ACCESS_PAIR = '/webchat/access/pair'
export const ACCESS_CLAIM = '/webchat/access/pair/claim'
export const ACCESS_LINK = '/webchat/access/link'

const SIGN_IN_FRAGMENT = /(?:^#|&)signin=([A-Za-z0-9_-]{1,128})/

/**
 * The ticket of a `loopclaw open` link (`/webchat#signin=<ticket>`, getloopscale/loopzero#60), taken
 * out of the address bar at once so it stays in neither the visible URL nor a bookmark. A fragment
 * never reaches the server's logs; the ticket works once and the page spends it right away.
 */
export function takeSignInTicket(): string | undefined {
  const ticket = SIGN_IN_FRAGMENT.exec(location.hash)?.[1]
  if (ticket !== undefined) history.replaceState(history.state, '', `${location.pathname}${location.search}`)
  return ticket
}

/** Spend a sign-in ticket: `true` once the server set this browser's session cookie. */
export async function redeemSignInTicket(ticket: string): Promise<boolean> {
  const response = await fetch(ACCESS_LINK, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ticket }),
  })
  return response.ok
}

/** How often a waiting browser asks whether its code was approved. */
const CLAIM_INTERVAL_MS = 2_000

/** Whether this browser already holds a session cookie (paired, or opened as a Telegram Mini App). */
export async function holdsSession(): Promise<boolean> {
  const response = await fetch(ACCESS_SESSION)
  return response.ok
}

/** What the pairing panel shows: nothing (pairing is off), a code waiting, or why there is none. */
export type PairingState =
  | { readonly kind: 'off' }
  | { readonly kind: 'waiting'; readonly code: string }
  | { readonly kind: 'failed'; readonly reason: 'expired' | 'refused' | 'unreachable'; readonly message?: string }

/**
 * Pairing by code (OC-129): ask the server for a code, show it, and ask every two seconds whether an
 * owner approved it; `onPaired` runs once the server set this browser's session cookie. The code
 * is never stored. `attempt` restarts it with a new code.
 */
export function usePairing(onPaired: () => void, attempt: number): PairingState {
  const [state, setState] = useState<PairingState>({ kind: 'off' })
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setInterval> | undefined
    const stop = (): void => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    }
    const claim = async (): Promise<void> => {
      const response = await fetch(ACCESS_CLAIM, { method: 'POST' })
      if (!live || response.status === 202) return
      stop()
      if (response.status === 200) onPaired()
      else setState({ kind: 'failed', reason: 'expired' })
    }
    const start = async (): Promise<void> => {
      const response = await fetch(ACCESS_PAIR, { method: 'POST' })
      if (!live || response.status === 404) return
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: unknown }
        setState({ kind: 'failed', reason: 'refused', ...(typeof body.message === 'string' ? { message: body.message } : {}) })
        return
      }
      const { code } = (await response.json()) as { code: string }
      setState({ kind: 'waiting', code })
      timer = setInterval(() => {
        claim().catch(() => undefined)
      }, CLAIM_INTERVAL_MS)
    }
    start().catch(() => {
      if (live) setState({ kind: 'failed', reason: 'unreachable' })
    })
    return () => {
      live = false
      stop()
    }
  }, [onPaired, attempt])
  return state
}

/** Drop this browser's pending request, so its code can no longer be approved (the token was typed instead). */
export function cancelPairing(): void {
  fetch(ACCESS_PAIR, { method: 'DELETE' }).catch(() => undefined)
}
