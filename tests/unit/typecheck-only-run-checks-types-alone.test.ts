import { describe, expect, it } from 'vitest'
import type { TestProjectInlineConfiguration } from 'vitest/config'

import {
  isShardRun,
  isTypecheckOffRun,
  isTypecheckOnlyRun,
  typecheckOffWhenAsked,
  typecheckOnlyWhenAsked,
} from '../../vitest.config'

// Vitest 4 does not hand `--typecheck.only` down to the projects of a `projects` list, so
// `pnpm test:types` executed the whole suite (CI run 48888892561). The root config applies the flag
// to each project itself; these cases pin how.
describe('a --typecheck.only run', () => {
  const inlineRoot: TestProjectInlineConfiguration = {
    extends: true,
    test: { name: 'root', include: ['tests/**/*.test.ts'] },
  }
  const inlineSerial: TestProjectInlineConfiguration = {
    extends: true,
    test: { name: 'root-serial', typecheck: { enabled: false } },
  }

  it('is recognised from the command line, in both spellings', () => {
    expect(isTypecheckOnlyRun(['node', 'vitest', '--typecheck.only', '--run'])).toBe(true)
    expect(isTypecheckOnlyRun(['node', 'vitest', '--typecheck.only=true'])).toBe(true)
    expect(isTypecheckOnlyRun(['node', 'vitest', 'run'])).toBe(false)
  })

  it('leaves the projects untouched on any other run', () => {
    const projects = [inlineRoot, inlineSerial, './packages/agents/vitest.config.ts']
    expect(typecheckOnlyWhenAsked(false, projects)).toBe(projects)
  })

  it('extends each project file with typecheck.only, keeping its directory as the root', () => {
    expect(typecheckOnlyWhenAsked(true, ['./packages/agents/vitest.config.ts'])).toEqual([
      {
        extends: './packages/agents/vitest.config.ts',
        root: './packages/agents',
        test: { name: 'agents', typecheck: { enabled: true, only: true } },
      },
    ])
  })

  it('turns typecheck.only on for an inline project and drops one whose typechecker is off', () => {
    expect(typecheckOnlyWhenAsked(true, [inlineRoot, inlineSerial])).toEqual([
      { ...inlineRoot, test: { ...inlineRoot.test, typecheck: { enabled: true, only: true } } },
    ])
  })
})

// A shard covers a slice of the files, so the coverage floor applies only to a run that is not one:
// CI applies it to the shards' merged blob reports.
describe('a --shard run', () => {
  it('is recognised in both spellings, and a merge of the shards is not one', () => {
    expect(isShardRun(['node', 'vitest', 'run', '--shard=3/10'])).toBe(true)
    expect(isShardRun(['node', 'vitest', 'run', '--shard', '3/10'])).toBe(true)
    expect(isShardRun(['node', 'vitest', 'run', '--merge-reports=.vitest-reports'])).toBe(false)
  })
})

// The unit shards turn the typechecker off, which vitest 4 does not hand down to the projects either.
describe('a --typecheck.enabled=false run', () => {
  const inlineRoot: TestProjectInlineConfiguration = {
    extends: true,
    test: { name: 'root', typecheck: { include: ['tests/**/*.test-d.ts'] } },
  }

  it('is recognised from the command line', () => {
    expect(isTypecheckOffRun(['node', 'vitest', 'run', '--typecheck.enabled=false'])).toBe(true)
    expect(isTypecheckOffRun(['node', 'vitest', 'run'])).toBe(false)
  })

  it('leaves the projects untouched on any other run', () => {
    const projects = [inlineRoot, './packages/agents/vitest.config.ts']
    expect(typecheckOffWhenAsked(false, projects)).toBe(projects)
  })

  it('turns the typechecker off in every project, keeping each file project its own name', () => {
    expect(typecheckOffWhenAsked(true, [inlineRoot, './packages/agents/vitest.config.ts'])).toEqual(
      [
        {
          extends: true,
          test: {
            name: 'root',
            typecheck: { include: ['tests/**/*.test-d.ts'], enabled: false },
          },
        },
        {
          extends: './packages/agents/vitest.config.ts',
          root: './packages/agents',
          test: { typecheck: { enabled: false } },
        },
      ],
    )
  })
})
