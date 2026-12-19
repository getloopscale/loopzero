import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { migrateLayoutCommand } from '../../packages/loopzero/src/cli/commands/migrate/layout.js'
import { stateRoot, userRoot } from '../../packages/loopzero/src/config/state-root.js'

/**
 * `loopzero migrate layout` moves what an earlier version wrote into the project to where this
 * version keeps it: runtime state to the state root, the framework's session transcripts with it,
 * the stale build out of `.loopzero/`, and the `.gitignore` lines that hid the old mix. A dry run by
 * default; `--apply` does it. It never overwrites, never touches a file a person wrote, and a second
 * run has nothing to do.
 */
const OLD_TEMPLATE_GITIGNORE = `node_modules/

# loopzero
# \`.loopzero/\` holds the agent context you write AND what \`loopzero build\` generates. The context
# (LOOPZERO.md, rules, personalities, skills, agents, commands, hooks.json) is versioned; build
# output, agent memory, local overrides and MCP tokens stay out (#1075).
.loopzero/*
!.loopzero/LOOPZERO.md
!.loopzero/rules/
!.loopzero/personalities/
!.loopzero/skills/
!.loopzero/agents/
!.loopzero/commands/
!.loopzero/hooks.json
# The SDK's runtime agent registry lives beside the agent definitions; it is state, not source (#141).
.loopzero/agents/registry.json
dist/
.data/
`

let sandbox: string
let project: string
let lines: string[]
const print = (line: string): void => {
  lines.push(line)
}

function write(relative: string, content = 'x'): void {
  const full = join(project, relative)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

function run(apply: boolean): 0 | 1 {
  return migrateLayoutCommand({ projectRoot: project, apply, print })
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'lz-migrate-layout-'))
  project = join(sandbox, 'app')
  mkdirSync(project)
  // The SDK resolves both roots from the process environment.
  vi.stubEnv('HOME', join(sandbox, 'home'))
  vi.stubEnv('LOOPZERO_HOME', undefined)
  vi.stubEnv('LOOPZERO_STATE_DIR', undefined)
  lines = []
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(sandbox, { recursive: true, force: true })
})

/** A project an earlier version ran: state and build in `.loopzero/`, transcripts in `.data/`. */
function seedEarlierLayout(): string {
  write('.loopzero/LOOPZERO.md', '# context')
  write('.loopzero/rules/style.md', 'rule')
  write('.loopzero/agents/helper.md', 'agent')
  write('.loopzero/agents/registry.json', '{"agents":[]}')
  write('.loopzero/memory/MEMORY.md', 'fact')
  write('.loopzero/memory/users/alice/MEMORY.md', 'alice fact')
  write('.loopzero/credential-pool.json', '{}')
  write('.loopzero/personality.json', '{}')
  write('.loopzero/mcp-tokens.json', '{}')
  write('.loopzero/manifest.json', '{}')
  write('.loopzero/client.d.ts', 'declare module "@loopzero/client" {}')
  write('.loopzero/client/index.html', '<html></html>')
  const encoded = project.replace(/[^a-zA-Z0-9]/g, '-')
  write(`.data/agent-sessions/projects/${encoded}/s1.jsonl`, '{}\n')
  write('.data/app.db', 'db')
  write('.gitignore', OLD_TEMPLATE_GITIGNORE)
  return encoded
}

describe('loopzero migrate layout (dry run)', () => {
  it('prints every move old -> new and changes nothing', () => {
    seedEarlierLayout()
    const state = stateRoot(project)

    expect(run(false)).toBe(0)

    const output = lines.join('\n')
    expect(output).toContain(
      `${join(project, '.loopzero/agents/registry.json')} -> ${join(state, 'agents/registry.json')}`,
    )
    expect(output).toContain(
      `${join(project, '.loopzero/memory/MEMORY.md')} -> ${join(state, 'memory/MEMORY.md')}`,
    )
    expect(output).toContain(
      `${join(project, '.loopzero/mcp-tokens.json')} -> ${join(userRoot(), 'mcp-tokens.json')}`,
    )
    expect(output).toContain(join(project, '.loopzero/client'))
    expect(output).toContain('--apply')
    expect(existsSync(join(project, '.loopzero/agents/registry.json'))).toBe(true)
    expect(existsSync(join(state, 'agents/registry.json'))).toBe(false)
    expect(readFileSync(join(project, '.gitignore'), 'utf-8')).toBe(OLD_TEMPLATE_GITIGNORE)
  })
})

describe('loopzero migrate layout --apply', () => {
  it('moves the runtime state and transcripts, deletes the generated build, keeps what a person wrote', () => {
    seedEarlierLayout()
    const state = stateRoot(project)

    expect(run(true)).toBe(0)

    for (const moved of [
      'agents/registry.json',
      'memory/MEMORY.md',
      'memory/users/alice/MEMORY.md',
      'credential-pool.json',
      'personality.json',
      's1.jsonl',
    ]) {
      expect(existsSync(join(state, moved)), moved).toBe(true)
    }
    expect(existsSync(join(userRoot(), 'mcp-tokens.json'))).toBe(true)
    for (const gone of [
      '.loopzero/agents/registry.json',
      '.loopzero/memory',
      '.loopzero/manifest.json',
      '.loopzero/client.d.ts',
      '.loopzero/client',
      '.data/agent-sessions',
    ]) {
      expect(existsSync(join(project, gone)), gone).toBe(false)
    }
    for (const kept of [
      '.loopzero/LOOPZERO.md',
      '.loopzero/rules/style.md',
      '.loopzero/agents/helper.md',
      '.data/app.db',
    ]) {
      expect(existsSync(join(project, kept)), kept).toBe(true)
    }
  })

  it('replaces the old template lines in .gitignore and keeps the rest', () => {
    seedEarlierLayout()

    run(true)

    const gitignore = readFileSync(join(project, '.gitignore'), 'utf-8').split('\n')
    expect(gitignore).not.toContain('.loopzero/*')
    expect(gitignore).not.toContain('!.loopzero/rules/')
    expect(gitignore).not.toContain('.loopzero/agents/registry.json')
    expect(gitignore).toContain('.loopzero/*.local.*')
    expect(gitignore).toContain('node_modules/')
    expect(gitignore).toContain('dist/')
    expect(gitignore).toContain('.data/')
  })

  it('keeps local state it does not move out of git', () => {
    seedEarlierLayout()
    write('.loopzero/auth.json', '{}')

    run(true)

    const gitignore = readFileSync(join(project, '.gitignore'), 'utf-8').split('\n')
    expect(gitignore).toContain('.loopzero/auth.json')
  })

  it('refuses to overwrite a destination, moves the others and exits non-zero', () => {
    seedEarlierLayout()
    const state = stateRoot(project)
    mkdirSync(join(state, 'agents'), { recursive: true })
    writeFileSync(join(state, 'agents/registry.json'), '{"newer":true}')

    expect(run(true)).toBe(1)

    expect(readFileSync(join(state, 'agents/registry.json'), 'utf-8')).toBe('{"newer":true}')
    expect(existsSync(join(project, '.loopzero/agents/registry.json'))).toBe(true)
    expect(existsSync(join(state, 'credential-pool.json'))).toBe(true)
    expect(lines.join('\n')).toContain(join(state, 'agents/registry.json'))
    // The old ignore lines stay while state is left in the project, so it cannot reach git.
    expect(readFileSync(join(project, '.gitignore'), 'utf-8')).toContain(
      '.loopzero/agents/registry.json',
    )
  })

  it('does nothing on a second run, and says so', () => {
    seedEarlierLayout()
    expect(run(true)).toBe(0)
    const gitignore = readFileSync(join(project, '.gitignore'), 'utf-8')
    lines = []

    expect(run(true)).toBe(0)

    expect(lines.join('\n')).toMatch(/[Nn]othing to migrate/)
    expect(readFileSync(join(project, '.gitignore'), 'utf-8')).toBe(gitignore)
  })

  it('honours LOOPZERO_STATE_DIR as the destination', () => {
    seedEarlierLayout()
    vi.stubEnv('LOOPZERO_STATE_DIR', join(sandbox, 'state'))

    expect(run(true)).toBe(0)

    expect(existsSync(join(sandbox, 'state', 'agents/registry.json'))).toBe(true)
    expect(existsSync(join(sandbox, 'state', 's1.jsonl'))).toBe(true)
  })

  it('leaves the build alone when the project still builds into .loopzero/', () => {
    seedEarlierLayout()

    migrateLayoutCommand({ projectRoot: project, apply: true, print, distDir: '.loopzero' })

    expect(existsSync(join(project, '.loopzero/client/index.html'))).toBe(true)
    expect(lines.join('\n')).toContain('distDir')
  })
})

describe('loopzero migrate layout with an SDK that still reads its state from .loopzero/', () => {
  // `loopzero-sdk` before 0.15.0 reads its registry, memory, credential pool, personality and MCP
  // tokens from the project's `.loopzero/`. Moving them would hide them from the SDK that runs.
  it('leaves the SDK state where that SDK reads it, keeps it ignored, and moves the rest', () => {
    seedEarlierLayout()
    const state = stateRoot(project)

    expect(
      migrateLayoutCommand({ projectRoot: project, apply: true, print, sdkVersion: '0.8.0' }),
    ).toBe(0)

    expect(existsSync(join(project, '.loopzero/agents/registry.json'))).toBe(true)
    expect(existsSync(join(project, '.loopzero/memory/MEMORY.md'))).toBe(true)
    expect(existsSync(join(project, '.loopzero/mcp-tokens.json'))).toBe(true)
    expect(existsSync(join(state, 'agents/registry.json'))).toBe(false)
    expect(existsSync(join(state, 's1.jsonl'))).toBe(true)
    expect(existsSync(join(project, '.loopzero/manifest.json'))).toBe(false)
    const gitignore = readFileSync(join(project, '.gitignore'), 'utf-8')
    expect(gitignore).toContain('.loopzero/agents/registry.json')
    expect(gitignore).toContain('.loopzero/memory')
    expect(gitignore).toContain('.loopzero/mcp-tokens.json')
    expect(lines.join('\n')).toContain('0.15.0')
  })

  it('moves the SDK state once the installed SDK reads it from the state root', () => {
    seedEarlierLayout()

    expect(
      migrateLayoutCommand({ projectRoot: project, apply: true, print, sdkVersion: '0.15.0' }),
    ).toBe(0)

    expect(existsSync(join(stateRoot(project), 'agents/registry.json'))).toBe(true)
    expect(existsSync(join(userRoot(), 'mcp-tokens.json'))).toBe(true)
  })
})
