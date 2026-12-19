import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { linkToolchain } from '../helpers/link-toolchain'

/** `loopzero build` scans `server/daemons/` and writes `node_modules/.loopzero/daemons.json` for `loopzero start`. */
const REPO = resolve(__dirname, '../..')
const CLI = resolve(REPO, 'packages/loopzero/src/cli/index.ts')
const TSX = resolve(REPO, 'node_modules/.bin/tsx')

let projectDir: string

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'loopzero-cli-daemon-'))
  mkdirSync(join(projectDir, 'app'), { recursive: true })
  mkdirSync(join(projectDir, 'server'), { recursive: true })
  writeFileSync(
    join(projectDir, 'app/page.tsx'),
    'export default function Page() { return null }\n',
  )
  writeFileSync(
    join(projectDir, 'package.json'),
    JSON.stringify({ name: 'daemon-test-fixture', private: true, type: 'module' }),
  )
  writeFileSync(
    join(projectDir, 'index.html'),
    '<!doctype html><html><body><div id="root"></div></body></html>\n',
  )
  writeFileSync(
    join(projectDir, 'loopzero.config.ts'),
    "export default { appDir: 'app', serverDir: 'server', port: 3000 }",
  )
  linkToolchain(projectDir)
})

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true })
})

/**
 * The manifests are written before Vite bundles the client, and this fixture has no `react` for Vite
 * to resolve, so the bundle step fails after the part under test. The output is read either way,
 * as `cli-build-emits-job-manifest.test.ts` does.
 */
const runBuild = (): string => {
  try {
    return execFileSync(TSX, [CLI, 'build'], {
      cwd: projectDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, LOOPZERO_SKIP_NATIVE_PREFLIGHT: '1' },
    })
  } catch (err: unknown) {
    if (typeof err !== 'object' || err === null) throw err
    const stdout = 'stdout' in err && typeof err.stdout === 'string' ? err.stdout : ''
    const stderr = 'stderr' in err && typeof err.stderr === 'string' ? err.stderr : ''
    return `${stdout}\n${stderr}`
  }
}

describe('CLI build emits the daemon manifest', { timeout: 60_000 }, () => {
  it('lists each daemon and says how many were declared', () => {
    mkdirSync(join(projectDir, 'server/daemons'), { recursive: true })
    writeFileSync(
      join(projectDir, 'server/daemons/bot.ts'),
      `import { defineDaemon } from '${resolve(REPO, 'packages/loopzero/src/server/daemon/define-daemon.ts')}'
export default defineDaemon('discord-bot', { start: () => {} })
`,
    )

    const stdout = runBuild()

    expect(stdout).toContain('✓ Daemons: 1 declared')
    const manifest: unknown = JSON.parse(
      readFileSync(join(projectDir, 'node_modules/.loopzero/daemons.json'), 'utf8'),
    )
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      daemons: [{ name: 'discord-bot', filePath: 'server/daemons/bot.ts' }],
    })
  })

  it('writes an empty manifest when the app has no daemons', () => {
    const stdout = runBuild()

    expect(stdout).toContain('✓ Daemons: 0 declared')
    const manifest: unknown = JSON.parse(
      readFileSync(join(projectDir, 'node_modules/.loopzero/daemons.json'), 'utf8'),
    )
    expect(manifest).toMatchObject({ daemons: [] })
  })
})
