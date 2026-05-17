import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectLoopZeroUI,
  resolveLoopZeroUIConfig,
  type LoopZeroUIConfig,
  type SubpathResolver,
} from '../../packages/loopzero/src/vite-plugin/loopzeroui-detect.js'

/**
 * T2.1 — detectLoopZeroUI
 *
 * The resolver is injected (DIP) so tests can deterministically simulate
 * "present" / "absent" / "corrupted" without fighting Node's parent-dir
 * walk-up (which would always find @getloopscale/ui in the monorepo's
 * node_modules/.pnpm/ during test runs).
 *
 * Detect also requires `@getloopscale/ui` to be DECLARED in the user's
 * package.json — this protects against false positives in pnpm monorepos
 * where the package may be present at the workspace root but a fixture
 * deeper in the tree didn't ask for it.
 */

function presentResolver(paths: string[]): SubpathResolver {
  return (specifier) => paths.includes(specifier)
}

const absentResolver: SubpathResolver = () => false

function makeProject(declared: boolean): string {
  const root = mkdtempSync(join(tmpdir(), 'loopzero-detect-'))
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify(
      declared
        ? { name: 'test', dependencies: { '@getloopscale/ui': '^0.1.0' } }
        : { name: 'test' },
    ),
  )
  return root
}

describe('detectLoopZeroUI (T2.1)', () => {
  it('returns enabled true when declared in package.json + styles.css resolves', () => {
    const root = makeProject(true)
    try {
      const result = detectLoopZeroUI(
        root,
        undefined,
        presentResolver(['@getloopscale/ui/styles.css']),
      )
      expect(result.enabled).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns enabled true when only fonts.css resolves (fallback probe)', () => {
    const root = makeProject(true)
    try {
      const result = detectLoopZeroUI(
        root,
        undefined,
        presentResolver(['@getloopscale/ui/fonts.css']),
      )
      expect(result.enabled).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns enabled false when not declared in package.json', () => {
    const root = makeProject(false)
    try {
      // resolver would return true (e.g., monorepo workspace has the dep)
      // but the conservative gate must still say "no"
      const result = detectLoopZeroUI(
        root,
        undefined,
        presentResolver(['@getloopscale/ui/styles.css']),
      )
      expect(result.enabled).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns enabled false when declared but no probe resolves (broken install)', () => {
    const root = makeProject(true)
    try {
      const result = detectLoopZeroUI(root, undefined, absentResolver)
      expect(result.enabled).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('force-disabled when config.ui === false even with LoopZeroUI installed', () => {
    const root = makeProject(true)
    try {
      const result = detectLoopZeroUI(
        root,
        false,
        presentResolver(['@getloopscale/ui/styles.css']),
      )
      expect(result.enabled).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns enabled false when projectRoot has no package.json', () => {
    const root = mkdtempSync(join(tmpdir(), 'loopzero-no-pkg-'))
    try {
      const result = detectLoopZeroUI(
        root,
        undefined,
        presentResolver(['@getloopscale/ui/styles.css']),
      )
      expect(result.enabled).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns enabled false when package.json is malformed', () => {
    const root = mkdtempSync(join(tmpdir(), 'loopzero-bad-pkg-'))
    writeFileSync(join(root, 'package.json'), '{ this is not valid json')
    try {
      const result = detectLoopZeroUI(
        root,
        undefined,
        presentResolver(['@getloopscale/ui/styles.css']),
      )
      expect(result.enabled).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('detects when declared in devDependencies', () => {
    const root = mkdtempSync(join(tmpdir(), 'loopzero-dev-'))
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'test',
        devDependencies: { '@getloopscale/ui': '^0.1.0' },
      }),
    )
    try {
      const result = detectLoopZeroUI(
        root,
        undefined,
        presentResolver(['@getloopscale/ui/styles.css']),
      )
      expect(result.enabled).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('preserves config defaults regardless of enabled state', () => {
    const root = makeProject(false)
    try {
      const result = detectLoopZeroUI(root, undefined, absentResolver)
      expect(result.config.theme).toBe('violet-forge')
      expect(result.config.fonts).toBe('bundled')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('respects custom config when ui object passed', () => {
    const root = makeProject(true)
    try {
      const result = detectLoopZeroUI(
        root,
        { theme: 'noir', fonts: 'cdn' },
        presentResolver(['@getloopscale/ui/styles.css']),
      )
      expect(result.enabled).toBe(true)
      expect(result.config.theme).toBe('noir')
      expect(result.config.fonts).toBe('cdn')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('resolveLoopZeroUIConfig (theme + fonts defaults)', () => {
  it('default theme is violet-forge', () => {
    const cfg: LoopZeroUIConfig = resolveLoopZeroUIConfig(undefined)
    expect(cfg.theme).toBe('violet-forge')
    expect(cfg.fonts).toBe('bundled')
  })

  it('respects custom theme', () => {
    const cfg = resolveLoopZeroUIConfig({ theme: 'noir' })
    expect(cfg.theme).toBe('noir')
  })

  it('respects custom fonts', () => {
    const cfg = resolveLoopZeroUIConfig({ fonts: 'cdn' })
    expect(cfg.fonts).toBe('cdn')
  })
})
