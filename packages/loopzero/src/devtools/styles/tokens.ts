/**
 * Devtools design tokens.
 *
 * The palettes are the LoopScale brand tokens (ink, bone, paper and one lime accent).
 * Colors are exposed as CSS custom properties at the shadow root so
 * theme changes (light/dark/system) are visually instant — no component
 * re-render needed. Each surface references `var(--loopzero-...)`.
 *
 * NEVER use dangerouslySetInnerHTML in any devtools component — see plan EC-20.
 */

interface Palette {
  bgPanel: string
  bgPanelHover: string
  bgChip: string
  bgChipHover: string
  border: string
  borderSubtle: string
  text: string
  textMuted: string
  textDim: string
  accent: string
  accentHover: string
  success: string
  info: string
  warning: string
  error: string
}

const darkPalette: Palette = {
  bgPanel: '#111415',
  bgPanelHover: '#181C1D',
  bgChip: '#111415',
  bgChipHover: '#2A3032',
  border: '#2A3032',
  borderSubtle: '#181C1D',
  text: '#E7E6E0',
  textMuted: '#9BA29F',
  textDim: '#9BA29F',
  accent: '#C4E34F',
  accentHover: '#E7E6E0',
  success: '#5DB98A',
  info: '#7FA8D9',
  warning: '#E6C84F',
  error: '#E8705F',
}

const lightPalette: Palette = {
  bgPanel: '#FBFAF7',
  bgPanelHover: '#F4F3EF',
  bgChip: '#FBFAF7',
  bgChipHover: '#DCDAD3',
  border: '#DCDAD3',
  borderSubtle: '#F4F3EF',
  text: '#16191A',
  textMuted: '#5A615F',
  textDim: '#5A615F',
  accent: '#556B00',
  accentHover: '#16191A',
  success: '#1F7A4F',
  info: '#2C5E99',
  warning: '#7A6200',
  error: '#B3372A',
}

/**
 * Build the CSS custom properties block for a resolved theme.
 * Inject into the shadow root so any `var(--loopzero-...)` reference
 * updates instantly when the host attribute flips.
 */
export function buildThemeCssVars(resolved: 'light' | 'dark'): string {
  const p = resolved === 'light' ? lightPalette : darkPalette
  return `
    --loopzero-bg-panel: ${p.bgPanel};
    --loopzero-bg-panel-hover: ${p.bgPanelHover};
    --loopzero-bg-chip: ${p.bgChip};
    --loopzero-bg-chip-hover: ${p.bgChipHover};
    --loopzero-border: ${p.border};
    --loopzero-border-subtle: ${p.borderSubtle};
    --loopzero-text: ${p.text};
    --loopzero-text-muted: ${p.textMuted};
    --loopzero-text-dim: ${p.textDim};
    --loopzero-accent: ${p.accent};
    --loopzero-accent-hover: ${p.accentHover};
    --loopzero-success: ${p.success};
    --loopzero-info: ${p.info};
    --loopzero-warning: ${p.warning};
    --loopzero-error: ${p.error};
  `
}

export const tokens = {
  // Backward-compat: hardcoded constants now point at CSS vars.
  // Existing styles using `${tokens.colors.bgPanel}` resolve to
  // `var(--loopzero-bg-panel)` at render time.
  colors: {
    bgPanel: 'var(--loopzero-bg-panel)',
    bgPanelHover: 'var(--loopzero-bg-panel-hover)',
    bgChip: 'var(--loopzero-bg-chip)',
    bgChipHover: 'var(--loopzero-bg-chip-hover)',
    border: 'var(--loopzero-border)',
    borderSubtle: 'var(--loopzero-border-subtle)',
    text: 'var(--loopzero-text)',
    textMuted: 'var(--loopzero-text-muted)',
    textDim: 'var(--loopzero-text-dim)',
    accent: 'var(--loopzero-accent)',
    accentHover: 'var(--loopzero-accent-hover)',
    success: 'var(--loopzero-success)',
    info: 'var(--loopzero-info)',
    warning: 'var(--loopzero-warning)',
    danger: 'var(--loopzero-error)',

    method: {
      GET: 'var(--loopzero-success)',
      POST: 'var(--loopzero-info)',
      PUT: 'var(--loopzero-warning)',
      PATCH: 'var(--loopzero-warning)',
      DELETE: 'var(--loopzero-error)',
      HEAD: 'var(--loopzero-text-muted)',
      OPTIONS: 'var(--loopzero-text-muted)',
    },

    status: {
      success: 'var(--loopzero-success)',
      redirect: 'var(--loopzero-info)',
      clientError: 'var(--loopzero-warning)',
      serverError: 'var(--loopzero-error)',
      unknown: 'var(--loopzero-text-muted)',
    },

    error: {
      csrf: 'var(--loopzero-error)',
      unhandled: 'var(--loopzero-error)',
      console: 'var(--loopzero-warning)',
    },
  },
  spacing: {
    xs: '4px',
    sm: '8px',
    md: '12px',
    lg: '16px',
    xl: '24px',
    xxl: '32px',
  },
  radius: {
    sm: '4px',
    md: '7px',
    lg: '10px',
    full: '9999px',
  },
  font: {
    family: 'system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif',
    mono: 'ui-monospace, Menlo, Monaco, Consolas, monospace',
    sizeXs: '11px',
    sizeSm: '12px',
    sizeMd: '14px',
    sizeLg: '16px',
  },
  zIndex: {
    chip: 2147483640,
    panel: 2147483641,
  },
  panel: {
    minWidth: 360,
    minHeight: 280,
    defaultWidth: 480,
    defaultHeight: 360,
    chipPadding: 20,
  },
} as const

export function statusColor(s: number): string {
  if (s >= 200 && s < 300) return tokens.colors.status.success
  if (s >= 300 && s < 400) return tokens.colors.status.redirect
  if (s >= 400 && s < 500) return tokens.colors.status.clientError
  if (s >= 500) return tokens.colors.status.serverError
  return tokens.colors.status.unknown
}

export function methodColor(method: string): string {
  const key = method.toUpperCase()
  const palette = tokens.colors.method as Record<string, string | undefined>
  return palette[key] ?? tokens.colors.status.unknown
}
