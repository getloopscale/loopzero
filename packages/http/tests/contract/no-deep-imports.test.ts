import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC_DIR = join(import.meta.dirname, '../../src')

const FORBIDDEN_PATTERNS = [
  /from\s+['"]loopzero\/server\/define\/[^'"]+['"]/,
  /from\s+['"]loopzero\/server\/http\/[^'"]+['"]/,
  /from\s+['"]loopzero\/server\/scan\/[^'"]+['"]/,
  /from\s+['"]loopzero\/core\/[^'"]+['"]/,
  /from\s+['"]loopzero\/vite-plugin\/[^'"]+['"]/,
  /from\s+['"]loopzero\/router\/[^'"]+['"]/,
  /from\s+['"]loopzero\/config\/[^'"]+['"]/,
]

function walk(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(full))
    else if (entry.name.endsWith('.ts')) files.push(full)
  }
  return files
}

describe('T1.3 — Pattern D6: barrel imports only', () => {
  it('should not deep-import from loopzero/server/* or loopzero/core/*', () => {
    const files = walk(SRC_DIR)
    const violations: { file: string; line: number; match: string }[] = []
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        for (const pat of FORBIDDEN_PATTERNS) {
          if (pat.test(line)) {
            violations.push({ file, line: i + 1, match: line.trim() })
          }
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('should allow barrel import from loopzero/server (positive control)', () => {
    // This pattern MUST NOT trigger a violation
    const allowed = `import { defineRoute } from 'loopzero/server'`
    const matches = FORBIDDEN_PATTERNS.some((p) => p.test(allowed))
    expect(matches).toBe(false)
  })
})
