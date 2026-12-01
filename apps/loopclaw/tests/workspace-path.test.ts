import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { UsageError } from '../src/cli-args.js'
import { pathCommand } from '../src/ops/workspace-path.js'

function workspace(): { dir: string; ws: string; run: (...args: string[]) => Promise<string> } {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-path-'))
  const ws = join(dir, 'ws')
  mkdirSync(join(ws, 'notes'), { recursive: true })
  mkdirSync(join(dir, 'outside'))
  writeFileSync(join(ws, 'AGENTS.md'), '# Top\n\n## Rules\nBe kind.\n\n### Style\nShort.\n\n## Other\nx\n')
  writeFileSync(join(ws, 'c.json'), '{"a":{"b":[1,20000]}}')
  writeFileSync(join(dir, 'outside', 'secret.txt'), 'not yours')
  symlinkSync(join(dir, 'outside', 'secret.txt'), join(ws, 'leak.txt'))
  const run = async (...args: string[]): Promise<string> => {
    const stdout = new PassThrough()
    let out = ''
    stdout.on('data', (chunk) => (out += String(chunk)))
    const env = { LOOPCLAW_WORKSPACE: ws }
    expect(await pathCommand(args, { env, homeDir: dir, cwd: dir, stdout, stderr: new PassThrough() })).toBe(0)
    return out
  }
  return { dir, ws, run }
}

describe('loopclaw path', () => {
  it('resolves, finds, sets and validates sections and leaves at lzero:// addresses', async () => {
    const { ws, run } = workspace()
    expect(await run('resolve', 'lzero://main/AGENTS.md#Rules')).toBe('## Rules\nBe kind.\n\n### Style\nShort.\n')
    expect(await run('resolve', 'lzero://main/AGENTS.md#rules/style')).toBe('### Style\nShort.\n')
    expect(await run('resolve', 'lzero://main/c.json#a.b.1')).toBe('20000\n')
    expect(await run('find', 'lzero://main/AGENTS.md#sty')).toBe('lzero://main/AGENTS.md#Top/Rules/Style\n')
    expect(await run('set', 'lzero://main/AGENTS.md#Other', 'y', '--dry-run')).toContain('## Other\n\ny\n')
    expect(readFileSync(join(ws, 'AGENTS.md'), 'utf8')).toContain('x\n')
    await run('set', 'lzero://main/c.json#a.b.0', '7')
    expect(JSON.parse(readFileSync(join(ws, 'c.json'), 'utf8')).a.b[0]).toBe(7)
    expect(await run('validate', 'lzero://main/AGENTS.md#Rules')).toContain('ok')
    await expect(run('resolve', 'lzero://main/AGENTS.md#Nope')).rejects.toThrow(/no section/)
  })

  it('reads a whole file and lists a directory, with a JSON form carrying the real path', async () => {
    const { run } = workspace()
    expect(await run('read', 'lzero://main/c.json')).toBe('{"a":{"b":[1,20000]}}')
    expect(await run('list', 'lzero://main')).toBe(
      'lzero://main/AGENTS.md\nlzero://main/c.json\nlzero://main/leak.txt\nlzero://main/notes/\n',
    )
    const listed = JSON.parse(await run('list', 'lzero://main/', '--json')) as { entries: { name: string; kind: string }[] }
    expect(listed.entries.find((entry) => entry.name === 'leak.txt')?.kind).toBe('symlink')
    const resolved = JSON.parse(await run('resolve', 'lzero://main/AGENTS.md#Other', '--json')) as Record<string, string>
    expect(resolved).toMatchObject({ root: 'main', relativePath: 'AGENTS.md', value: '## Other\nx\n' })
    expect(resolved.path!.endsWith(join('ws', 'AGENTS.md'))).toBe(true)
  })

  it('refuses traversal, a symbolic link out of the workspace and the old oc:// scheme as usage errors', async () => {
    const { run } = workspace()
    await expect(run('resolve', 'lzero://main/../x#a')).rejects.toThrow(/leaves its root: "\.\." segments are refused/)
    await expect(run('read', 'lzero://main/notes/%2E%2E/%2E%2E/outside/secret.txt')).rejects.toBeInstanceOf(UsageError)
    await expect(run('read', 'lzero://main/leak.txt')).rejects.toThrow(/symbolic link leads outside/)
    await expect(run('read', 'oc://main/AGENTS.md')).rejects.toThrow(/lzero:\/\//)
    await expect(run('read', 'lzero://ghost/AGENTS.md')).rejects.toThrow(/no workspace root is named "ghost"/)
    await expect(run('list', 'lzero://main/AGENTS.md')).rejects.toThrow(/not a directory/)
    await expect(run('read', 'lzero://main/AGENTS.md#Rules')).rejects.toThrow(/drop the #fragment/)
    await expect(run('read', 'lzero://main/c.json', '--json')).rejects.toThrow(/expected resolve/)
  })
})
