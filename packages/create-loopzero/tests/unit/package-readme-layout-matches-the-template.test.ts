/**
 * The layout the package README shows is the one the scaffold writes.
 *
 * getloopscale/loopzero#66: the npm page showed `agents/chat.ts`, `app/` and `server/routes/` at the
 * project root, while the scaffold writes them under `src/`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TEMPLATE = join(PACKAGE, 'templates', 'default')

/** The paths of the README's `my-app/` tree, rebuilt from its indentation. */
function treePaths(readme: string): string[] {
  const block = /```\nmy-app\/\n([\s\S]*?)```/.exec(readme)?.[1] ?? ''
  const stack: string[] = []
  const paths: string[] = []
  for (const line of block.split('\n')) {
    const branch = Math.max(line.indexOf('├── '), line.indexOf('└── '))
    if (branch === -1 || branch % 4 !== 0) continue
    const name = line.slice(branch + 4).split(' ')[0] ?? ''
    stack.length = branch / 4
    stack.push(name.replace(/\/$/, ''))
    paths.push(stack.join('/'))
  }
  return paths
}

describe('the package README layout', () => {
  it('names only paths the default template has, and says npm run dev', () => {
    const readme = readFileSync(join(PACKAGE, 'README.md'), 'utf8')
    const paths = treePaths(readme)

    expect(paths.length).toBeGreaterThan(5)
    expect(paths.filter((path) => !existsSync(join(TEMPLATE, path)))).toEqual([])
    expect(readme).toContain('npm run dev')
  })
})
