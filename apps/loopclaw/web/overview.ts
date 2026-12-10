import { useEffect, useState } from 'react'

import type { ComposerOffer } from './composer-controls.js'

/** Where the page reads what it shows beside the chat; `src/webchat/paths.ts` spells it for the server, tied by a test. */
export const WEBCHAT_OVERVIEW = '/webchat/overview'

export interface Overview {
  readonly model: string
  readonly platforms: readonly string[]
  readonly schedules: readonly {
    readonly id: string
    readonly name?: string
    readonly cron: string
    readonly timezone?: string
  }[]
  /** What the composer offers (#56); absent on a server that offers nothing. */
  readonly composer?: ComposerOffer
}

function isOverview(value: unknown): value is Overview {
  if (typeof value !== 'object' || value === null) return false
  const { model, platforms, schedules } = value as Record<string, unknown>
  return typeof model === 'string' && Array.isArray(platforms) && Array.isArray(schedules)
}

/**
 * The overview of the instance, or `undefined` while it loads and when the server has none to give.
 * The chat works without it, so a failed read leaves the rail without its blocks and says nothing.
 * A new `version` reads it again, keeping the last one shown meanwhile: a reply may have scheduled a
 * job, which the menu and the schedules page then count.
 */
export function useOverview(token: string | undefined, version = 0): Overview | undefined {
  const [overview, setOverview] = useState<Overview>()
  useEffect(() => {
    let current = true
    const read = async (): Promise<void> => {
      const response = await fetch(WEBCHAT_OVERVIEW, {
        headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) return
      const body: unknown = await response.json()
      if (current && isOverview(body)) setOverview(body)
    }
    read().catch(() => undefined)
    return () => {
      current = false
    }
  }, [token, version])
  return overview
}
