import { describe, expect, it } from 'vitest'

import { generateDockerfile } from '../src/cli/commands/docker.js'

describe('generateDockerfile', () => {
  it('drops root in the runner stage before CMD', () => {
    const out = generateDockerfile({
      pkgManager: 'npm',
      sourceRoots: ['src'],
      distDir: '.loopzero',
      hasConfigFile: true,
      hasPnpmWorkspace: false,
    })
    const runner = out.slice(out.indexOf('AS runner'))
    expect(runner).toMatch(/^USER node$/m)
    expect(runner.indexOf('USER node')).toBeLessThan(runner.indexOf('CMD'))
    for (const line of runner.split('\n').filter((l) => l.startsWith('COPY'))) {
      expect(line).toContain('--chown=node:node')
    }
  })

  it.each(['npm', 'pnpm', 'yarn'] as const)(
    'runs the installed CLI by path, not npx (%s)',
    (pkgManager) => {
      const out = generateDockerfile({
        pkgManager,
        sourceRoots: ['src'],
        distDir: '.loopzero',
        hasConfigFile: false,
        hasPnpmWorkspace: false,
      })
      expect(out).not.toMatch(/npx/)
      expect(out).toContain('RUN ./node_modules/.bin/loopzero build')
      expect(out).toContain('CMD ["./node_modules/.bin/loopzero", "start"]')
    },
  )

  // The build output moved to `node_modules/.loopzero`, which the runner already receives with
  // `node_modules`. The agent context a person writes in `.loopzero/` no longer travels with the
  // build output, so the runner copies it on its own, and the builder makes sure it exists so the
  // COPY cannot fail on a project that has none.
  it('copies the authored .loopzero/ on its own and the build output once, with node_modules', () => {
    const out = generateDockerfile({
      pkgManager: 'pnpm',
      sourceRoots: ['src'],
      distDir: 'node_modules/.loopzero',
      hasConfigFile: true,
      hasPnpmWorkspace: false,
    })
    const runner = out.slice(out.indexOf('AS runner'))
    expect(out.slice(0, out.indexOf('AS runner'))).toContain('RUN mkdir -p .loopzero')
    expect(runner).toContain('COPY --from=builder --chown=node:node /app/.loopzero ./.loopzero')
    expect(runner).not.toContain('/app/node_modules/.loopzero')
    expect(runner).toContain(
      'COPY --from=builder --chown=node:node /app/node_modules ./node_modules',
    )
  })

  it('still copies a distDir the project placed outside node_modules', () => {
    const out = generateDockerfile({
      pkgManager: 'npm',
      sourceRoots: ['src'],
      distDir: 'build-out',
      hasConfigFile: false,
      hasPnpmWorkspace: false,
    })
    expect(out).toContain('COPY --from=builder --chown=node:node /app/build-out ./build-out')
  })
})
