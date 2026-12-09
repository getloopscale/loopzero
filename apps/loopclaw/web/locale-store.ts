/**
 * The WebChat language for the tab's life: `sessionStorage`, falling back to memory where storage is
 * refused. With no choice made in this tab, the browser's languages pick it (getloopscale/loopzero#58),
 * an exact match first, then the first language whose base the page has.
 */
const KEY = 'loopclaw.webchat.locale'
export const SUPPORTED_LOCALES = ['en', 'pt-BR', 'sv'] as const
const SUPPORTED: readonly string[] = SUPPORTED_LOCALES
const FALLBACK = 'en'

let inMemory: string | undefined

/** The supported locale the browser's `languages` ask for, else English. */
export function localeFromBrowser(languages: readonly string[]): string {
  const lower = SUPPORTED.map((locale) => locale.toLowerCase())
  for (const language of languages) {
    const exact = lower.indexOf(language.toLowerCase())
    if (exact !== -1) return SUPPORTED[exact]!
    const base = language.toLowerCase().split('-')[0]
    const byBase = SUPPORTED.find((locale) => locale.toLowerCase().split('-')[0] === base)
    if (byBase !== undefined) return byBase
  }
  return FALLBACK
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return []
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return navigator.languages
  return typeof navigator.language === 'string' ? [navigator.language] : []
}

export function readLocale(): string {
  try {
    const stored = sessionStorage.getItem(KEY)
    if (stored !== null && SUPPORTED.includes(stored)) return stored
  } catch {
    // Storage refused: the in-memory copy is all there is.
  }
  return inMemory ?? localeFromBrowser(browserLanguages())
}

export function writeLocale(locale: string): void {
  if (!SUPPORTED.includes(locale)) return
  inMemory = locale
  try {
    sessionStorage.setItem(KEY, locale)
  } catch {
    // Storage refused: the choice lives in memory until the page closes.
  }
}
