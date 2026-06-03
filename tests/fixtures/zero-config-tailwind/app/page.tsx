import type { ReactElement } from 'react'

/**
 * zero-config-tailwind fixture page. Imports a LoopZeroUI component WITHOUT any
 * consumer-side tailwind.config or postcss.config — the framework's
 * integrateUseLoopZeroUI() must auto-wire @tailwindcss/vite + @getloopscale/loopzero-ui/vite-plugin.
 *
 * The fixture is the proof of T3.4.
 */
export default function Page(): ReactElement {
  return (
    <div className="bg-primary p-4">
      zero-config tailwind fixture — if styled, framework auto-wired the plugins.
    </div>
  )
}
