import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '../lib/api'

/** How often the screen asks what changed. A routine writes to a conversation on its own. */
const EVERY_MS = 3000

/** Keep `path` on screen: loaded now, again every few seconds and whenever `refresh` is called. */
export function useServer<T>(path: string) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  const newest = useRef(0)

  const refresh = useCallback(async () => {
    const mine = ++newest.current
    try {
      const next = await api<T>(path)
      // An answer that arrives after a newer question would put old data back on screen.
      if (mine !== newest.current) return
      setData(next)
      setError(undefined)
    } catch (cause) {
      if (mine === newest.current) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [path])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, EVERY_MS)
    return () => {
      clearInterval(timer)
      newest.current += 1
    }
  }, [refresh])

  return { data, error, refresh }
}
