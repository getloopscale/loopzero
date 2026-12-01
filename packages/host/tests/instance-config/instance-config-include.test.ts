import { chmodSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  defineInstanceConfig,
  InstanceConfigIncludeError,
  MAX_INCLUDE_DEPTH,
  type ReloadEvent,
} from '../../src/instance-config/index.js'

const SECRET = 'distinctive-include-value-5e1a'
const cfg = defineInstanceConfig({
  app: 'demo',
  undeclared: 'keep',
  keys: { DEMO_HOT: { hot: true }, DEMO_COLD: {} },
})
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'ici-'))
}

function write(path: string, text: string): string {
  writeFileSync(path, text, { mode: 0o600 })
  chmodSync(path, 0o600)
  return path
}

function load(main: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { DEMO_CONFIG: main }
  cfg.load(env, '/nonexistent-home')
  return env
}

function includeError(run: () => unknown): InstanceConfigIncludeError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(InstanceConfigIncludeError)
    return error as InstanceConfigIncludeError
  }
  throw new Error('expected an InstanceConfigIncludeError')
}

describe('include lines', () => {
  it('reads a relative include against the directory of the including file, nested includes too', () => {
    const dir = workspace()
    mkdirSync(join(dir, 'parts', 'deeper'), { recursive: true })
    const main = write(join(dir, 'main.env'), 'include "parts/model.env"\nDEMO_COLD="main"\n')
    write(join(dir, 'parts', 'model.env'), 'DEMO_HOT="from-part"\ninclude "deeper/extra.env"\n')
    write(join(dir, 'parts', 'deeper', 'extra.env'), 'DEMO_EXTRA="nested"\n')
    const env = load(main)
    expect(env.DEMO_HOT).toBe('from-part')
    expect(env.DEMO_COLD).toBe('main')
    expect(env.DEMO_EXTRA).toBe('nested')
    expect(cfg.files(main)).toEqual([
      main,
      join(dir, 'parts', 'model.env'),
      join(dir, 'parts', 'deeper', 'extra.env'),
    ])
  })

  it('reads an absolute include path as given', () => {
    const dir = workspace()
    const other = workspace()
    const shared = write(join(other, 'shared.env'), 'DEMO_HOT="absolute"\n')
    const main = write(join(dir, 'main.env'), `include "${shared}"\n`)
    expect(load(main).DEMO_HOT).toBe('absolute')
  })

  it('lets a later line win over an earlier one, whichever file each comes from', () => {
    const dir = workspace()
    write(join(dir, 'part.env'), 'DEMO_HOT="part"\nDEMO_COLD="part"\n')
    const main = write(
      join(dir, 'main.env'),
      'DEMO_HOT="main-before"\ninclude "part.env"\nDEMO_COLD="main-after"\n',
    )
    const env = load(main)
    expect(env.DEMO_HOT).toBe('part')
    expect(env.DEMO_COLD).toBe('main-after')
  })

  it('leaves a variable set by the caller alone, as for the main file', () => {
    const dir = workspace()
    write(join(dir, 'part.env'), 'DEMO_HOT="part"\n')
    const main = write(join(dir, 'main.env'), 'include "part.env"\n')
    const env: NodeJS.ProcessEnv = { DEMO_CONFIG: main, DEMO_HOT: 'caller' }
    cfg.load(env, '/nonexistent-home')
    expect(env.DEMO_HOT).toBe('caller')
  })

  it('reads an include line inside a multi-line quoted value as part of the value', () => {
    const dir = workspace()
    const main = write(join(dir, 'main.env'), 'DEMO_NOTE="first\ninclude nothing.env\nlast"\n')
    expect(load(main).DEMO_NOTE).toBe('first\ninclude nothing.env\nlast')
  })

  it('accepts the same file included twice from sibling lines, which is not a cycle', () => {
    const dir = workspace()
    write(join(dir, 'part.env'), 'DEMO_HOT="part"\n')
    const main = write(join(dir, 'main.env'), 'include "part.env"\ninclude "part.env"\n')
    expect(load(main).DEMO_HOT).toBe('part')
    expect(cfg.files(main)).toEqual([main, join(dir, 'part.env')])
  })

  it('refuses a missing included file, naming the including file and line', () => {
    const dir = workspace()
    const main = write(join(dir, 'main.env'), 'DEMO_HOT="x"\ninclude "absent.env"\n')
    const error = includeError(() => load(main))
    expect(error.code).toBe('instance_config_include_missing')
    expect(error.file).toBe(main)
    expect(error.line).toBe(2)
    expect(error.message).toContain(`${main}:2`)
    expect(error.message).toContain(join(dir, 'absent.env'))
  })

  it('refuses a cycle and lists the files that form it', () => {
    const dir = workspace()
    const main = write(join(dir, 'main.env'), 'include "a.env"\n')
    const a = write(join(dir, 'a.env'), '\ninclude "b.env"\n')
    const b = write(join(dir, 'b.env'), 'include "a.env"\n')
    const error = includeError(() => load(main))
    expect(error.code).toBe('instance_config_include_cycle')
    expect(error.file).toBe(b)
    expect(error.line).toBe(1)
    expect(error.chain).toEqual([a, b, a])
    expect(error.message).toContain(`${a} -> ${b} -> ${a}`)
  })

  it('refuses a file that includes itself', () => {
    const dir = workspace()
    const main = write(join(dir, 'main.env'), 'include "main.env"\n')
    expect(includeError(() => load(main)).code).toBe('instance_config_include_cycle')
  })

  it(`reads ${MAX_INCLUDE_DEPTH} nested levels and refuses one more`, () => {
    const chainOf = (levels: number): string => {
      const dir = workspace()
      for (let level = 1; level <= levels; level += 1) {
        const next = level < levels ? `include "level-${level + 1}.env"\n` : ''
        write(join(dir, `level-${level}.env`), `DEMO_LEVEL="${level}"\n${next}`)
      }
      return write(join(dir, 'main.env'), 'include "level-1.env"\n')
    }
    expect(load(chainOf(MAX_INCLUDE_DEPTH)).DEMO_LEVEL).toBe(String(MAX_INCLUDE_DEPTH))
    const error = includeError(() => load(chainOf(MAX_INCLUDE_DEPTH + 1)))
    expect(error.code).toBe('instance_config_include_too_deep')
    expect(error.line).toBe(2)
    expect(error.file).toMatch(/level-10\.env$/)
  })

  it('refuses a malformed include line without echoing it', () => {
    const dir = workspace()
    const bare = write(join(dir, 'bare.env'), `DEMO_HOT="x"\n\ninclude ${SECRET}.env\n`)
    const error = includeError(() => load(bare))
    expect(error.code).toBe('instance_config_include_bad_directive')
    expect(error.file).toBe(bare)
    expect(error.line).toBe(3)
    expect(error.message).not.toContain(SECRET)
    const empty = write(join(dir, 'empty.env'), 'include ""\n')
    expect(includeError(() => load(empty)).code).toBe('instance_config_include_bad_directive')
    const alone = write(join(dir, 'alone.env'), 'include\n')
    expect(includeError(() => load(alone)).code).toBe('instance_config_include_bad_directive')
  })

  it('reads a key named include as a key, and a trailing comment after an include line', () => {
    const dir = workspace()
    write(join(dir, 'part.env'), 'DEMO_HOT="part"\n')
    const main = write(join(dir, 'main.env'), 'include="value"\ninclude "part.env" # the model\n')
    const env = load(main)
    expect(env.include).toBe('value')
    expect(env.DEMO_HOT).toBe('part')
  })

  it('lists no files for a main file that does not exist', () => {
    expect(cfg.files(join(workspace(), 'absent.env'))).toEqual([])
  })
})

describe('include lines in the audit', () => {
  it('reports an included file readable beyond its owner, and fixes it', () => {
    if (process.platform === 'win32') return
    const dir = workspace()
    const part = write(join(dir, 'part.env'), 'DEMO_HOT="x"\n')
    chmodSync(part, 0o644)
    const main = write(join(dir, 'main.env'), 'include "part.env"\n')
    const findings = cfg.audit(main)
    expect(findings).toEqual([{ id: 'file-mode', path: part, mode: 0o644, fixable: true }])
    expect(cfg.fix(findings)).toHaveLength(1)
    expect(cfg.audit(main)).toEqual([])
  })

  it('throws the include error for an include it cannot follow', () => {
    const dir = workspace()
    const main = write(join(dir, 'main.env'), 'include "absent.env"\n')
    expect(includeError(() => cfg.audit(main)).code).toBe('instance_config_include_missing')
  })
})

describe('include lines in reload and watch', () => {
  it('reload refuses a missing include by file and line, and keeps the running values', () => {
    const dir = workspace()
    const main = write(join(dir, 'main.env'), 'DEMO_HOT="old"\n')
    const env: NodeJS.ProcessEnv = { DEMO_HOT: 'old' }
    write(main, 'DEMO_HOT="new"\ninclude "absent.env"\n')
    const { result, accepted } = cfg.reload(main, env, { DEMO_HOT: 'old' })
    expect(result).toEqual({
      kind: 'refused',
      reason: expect.stringContaining(`${main}:2`) as string,
    })
    expect(accepted).toEqual({ DEMO_HOT: 'old' })
    expect(env.DEMO_HOT).toBe('old')
  })

  it('applies a change to an included file in another directory, and follows a new include', async () => {
    const dir = workspace()
    mkdirSync(join(dir, 'parts'))
    mkdirSync(join(dir, 'more'))
    const part = write(join(dir, 'parts', 'model.env'), 'DEMO_HOT="old"\n')
    const main = write(join(dir, 'main.env'), 'include "parts/model.env"\n')
    const env: NodeJS.ProcessEnv = { DEMO_HOT: 'old' }
    const events: ReloadEvent[] = []
    const watcher = cfg.watch(main, env, { debounceMs: 30, onEvent: (event) => events.push(event) })
    try {
      // a rename-over, as an editor saves
      write(join(dir, 'parts', 'tmp.env'), `DEMO_HOT="${SECRET}"\n`)
      renameSync(join(dir, 'parts', 'tmp.env'), part)
      await waitFor(() => events.length === 1)
      expect(events).toEqual([{ kind: 'applied', applied: ['DEMO_HOT'], restartRequired: [] }])
      expect(env.DEMO_HOT).toBe(SECRET)
      expect(JSON.stringify(events)).not.toContain(SECRET)

      // the main file gains an include in a third directory, which is then watched as well
      const extra = write(join(dir, 'more', 'extra.env'), 'DEMO_HOT="extra-1"\n')
      write(main, 'include "parts/model.env"\ninclude "more/extra.env"\n')
      await waitFor(() => env.DEMO_HOT === 'extra-1')
      write(extra, 'DEMO_HOT="extra-2"\n')
      await waitFor(() => env.DEMO_HOT === 'extra-2')
    } finally {
      watcher.close()
    }
  })

  it('stops watching an included file once the main file no longer includes it', async () => {
    const dir = workspace()
    mkdirSync(join(dir, 'parts'))
    const part = write(join(dir, 'parts', 'model.env'), 'DEMO_HOT="old"\n')
    const main = write(join(dir, 'main.env'), 'include "parts/model.env"\n')
    const env: NodeJS.ProcessEnv = { DEMO_HOT: 'old' }
    const events: ReloadEvent[] = []
    const watcher = cfg.watch(main, env, { debounceMs: 30, onEvent: (event) => events.push(event) })
    try {
      write(main, 'DEMO_HOT="main"\n')
      await waitFor(() => env.DEMO_HOT === 'main')
      const seen = events.length
      write(part, 'DEMO_HOT="ignored"\n')
      await sleep(300)
      expect(events).toHaveLength(seen)
      expect(env.DEMO_HOT).toBe('main')
    } finally {
      watcher.close()
    }
  })
})

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the watcher')
    // The poll interval of a condition wait with a deadline.
    await sleep(20)
  }
}
