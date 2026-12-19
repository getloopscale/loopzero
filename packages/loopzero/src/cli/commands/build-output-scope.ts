import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Give a build output under `node_modules/` an ES module scope of its own.
 *
 * Node stops looking for the nearest `package.json` at a `node_modules` segment, so the files in
 * `node_modules/.loopzero/` do not inherit the project's `"type": "module"`. The generated entries
 * are ES modules (top-level `await`, `import`), and without this file Node and tsx load them as
 * CommonJS. A `distDir` outside `node_modules/` stays in the project's own scope and gets nothing.
 */
export function writeBuildOutputPackageScope(distDir: string): void {
  if (!distDir.split(/[\\/]/).includes('node_modules')) return
  mkdirSync(distDir, { recursive: true })
  writeFileSync(
    resolve(distDir, 'package.json'),
    `${JSON.stringify({ private: true, type: 'module' }, null, 2)}\n`,
  )
}
