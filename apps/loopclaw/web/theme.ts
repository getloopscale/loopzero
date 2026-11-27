import { useCallback, useEffect, useState } from 'react'

/**
 * The page's light or dark mode. It follows the system until the owner picks one; the pick is a
 * convenience kept in `localStorage`, and the page works the same where storage is refused.
 */
export type Mode = 'dark' | 'light'

const KEY = 'loopclaw.webchat.theme'

function stored(): Mode | undefined {
  try {
    const value = localStorage.getItem(KEY)
    return value === 'dark' || value === 'light' ? value : undefined
  } catch {
    // Storage refused: the page follows the system.
    return undefined
  }
}

function system(): Mode {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches
    ? 'light'
    : 'dark'
}

/** The kit's dark palette is the class `dark` on the root element. */
function apply(mode: Mode): void {
  document.documentElement.classList.toggle('dark', mode === 'dark')
}

/** Set the mode before the first paint, so the page never flashes the other one. */
export function startTheme(): void {
  apply(stored() ?? system())
}

/** The mode in use and the switch to the other one. */
export function useTheme(): readonly [Mode, () => void] {
  const [mode, setMode] = useState<Mode>(() => stored() ?? system())
  useEffect(() => apply(mode), [mode])
  const toggle = useCallback(() => {
    setMode((current) => {
      const next = current === 'dark' ? 'light' : 'dark'
      try {
        localStorage.setItem(KEY, next)
      } catch {
        // Storage refused: the choice lasts until the page closes.
      }
      return next
    })
  }, [])
  return [mode, toggle]
}
