import { useI18n } from 'loopzero-ui'
import { type ReactNode, useEffect } from 'react'

import type { OperatorCredential, OperatorResult } from './operator-rpc.js'
import { Quiet } from './surface.js'

/** What every operator page shares: its props, the loading and failure states, and the formats. */

/** How often a page that shows live state reads it again while it is open. */
export const LIVE_MS = 5_000
export const LOGS_MS = 2_000

export interface PageProps {
  readonly token: OperatorCredential
  /** The token was refused: forget it and ask again. */
  readonly onRefused: () => void
}

/** The page's answer when a read failed: a refused token asks again, a route that is off says how to turn it on. */
export function Failure({ result, onRefused, offKey = 'operator.off' }: { readonly result: OperatorResult<unknown> & { ok: false }; readonly onRefused: () => void; readonly offKey?: string }) {
  const { t } = useI18n()
  useEffect(() => {
    if (result.kind === 'unauthorized') onRefused()
  }, [result, onRefused])
  return (
    <p className="claw-op-alert" role="alert">
      {result.kind === 'off' ? t(offKey) : result.message}
    </p>
  )
}

/** Render `result` with `children` once it is a success; loading and failures look the same on every page. */
export function Loaded<T>({
  result,
  onRefused,
  offKey,
  children,
}: {
  readonly result: OperatorResult<T> | undefined
  readonly onRefused: () => void
  readonly offKey?: string
  readonly children: (payload: T) => ReactNode
}) {
  const { t } = useI18n()
  if (result === undefined) return <Quiet>{t('operator.loading')}</Quiet>
  if (!result.ok) return <Failure result={result} onRefused={onRefused} {...(offKey === undefined ? {} : { offKey })} />
  return <>{children(result.payload)}</>
}

/** A short line under a page's blocks: what the last action answered. */
export function Notice({ text }: { readonly text: string | undefined }) {
  return text === undefined ? null : (
    <p className="claw-op-notice" role="status">
      {text}
    </p>
  )
}

export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m ${seconds % 60}s`
}

export const when = (epochMs: number): string => new Date(epochMs).toLocaleString()

