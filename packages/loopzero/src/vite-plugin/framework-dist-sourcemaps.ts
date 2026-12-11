import { readFile } from 'node:fs/promises'

import type { Plugin } from 'vite'

/**
 * Whether `path` is a built file of a LoopZero package, wherever the package manager put it:
 * `node_modules/loopzero/dist/` under npm, `node_modules/.pnpm/loopzero-agents@x/node_modules/
 * loopzero-agents/dist/` under pnpm.
 */
function isFrameworkDist(path: string): boolean {
  if (!path.endsWith('.js') && !path.endsWith('.mjs')) return false
  const segments = path.split(/[\\/]/)
  return segments.some(
    (segment, i) =>
      segment === 'node_modules' &&
      (segments[i + 1] === 'loopzero' || (segments[i + 1] ?? '').startsWith('loopzero-')) &&
      segments[i + 2] === 'dist',
  )
}

/** The code without its trailing `//# sourceMappingURL=` comment. */
function withoutSourceMapComment(code: string): string {
  const at = code.lastIndexOf('\n//# sourceMappingURL=')
  return at === -1 ? code : `${code.slice(0, at)}\n`
}

/**
 * Serves the framework's own built files to Vite without their source maps.
 *
 * The published maps keep file and line and leave out the TypeScript (`sourcesContent: false`,
 * loopzero#154), and the `src/` they point to is not in the package. Vite reads every source a map
 * names, finds none, and printed `Sourcemap for ".../loopzero/dist/chunk-*.js" points to missing
 * source files` on the first `npm run dev` of a fresh project (getloopscale/loopzero#67). In dev,
 * a frame in a framework file now points at the built file, which the reader can open.
 */
export function frameworkDistSourcemaps(): Plugin {
  return {
    name: 'loopzero:framework-dist-sourcemaps',
    enforce: 'pre',
    apply: 'serve',
    async load(id) {
      const [path = id] = id.split('?')
      if (!isFrameworkDist(path)) return null
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- only a path isFrameworkDist accepted, the file Vite would read itself
      return { code: withoutSourceMapComment(await readFile(path, 'utf8')), map: null }
    },
  }
}
