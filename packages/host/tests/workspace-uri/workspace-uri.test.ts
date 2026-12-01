import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import {
  formatWorkspaceUri,
  listWorkspaceDirectory,
  parseWorkspaceUri,
  readWorkspaceFile,
  resolveWorkspaceUri,
  WorkspaceUriError,
} from '../../src/workspace-uri/index.js'

const base = mkdtempSync(join(tmpdir(), 'workspace-uri-'))
const workspace = join(base, 'workspace')
const outside = join(base, 'outside')
mkdirSync(join(workspace, 'notes', 'deep dir'), { recursive: true })
mkdirSync(outside)
writeFileSync(join(workspace, 'AGENTS.md'), '# Agents\n')
writeFileSync(join(workspace, 'notes', 'deep dir', 'a b.txt'), 'spaced')
writeFileSync(join(outside, 'secret.txt'), 'not yours')
symlinkSync(join(outside, 'secret.txt'), join(workspace, 'leak.txt'))
symlinkSync(outside, join(workspace, 'escape'))
symlinkSync(join(workspace, 'AGENTS.md'), join(workspace, 'alias.md'))
const roots = { main: workspace }

afterAll(() => rmSync(base, { recursive: true, force: true }))

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  expect(error).toBeInstanceOf(WorkspaceUriError)
  return (error as WorkspaceUriError).code
}

describe('parseWorkspaceUri', () => {
  it('parses the root, the decoded path and the fragment, and formats them back', () => {
    const uri = parseWorkspaceUri('lzero://main/notes/deep%20dir/a%20b.txt#Rules/Style')
    expect(uri).toEqual({
      root: 'main',
      segments: ['notes', 'deep dir', 'a b.txt'],
      fragment: 'Rules/Style',
    })
    expect(parseWorkspaceUri(formatWorkspaceUri(uri))).toEqual(uri)
    expect(parseWorkspaceUri('lzero://main')).toEqual({
      root: 'main',
      segments: [],
      fragment: undefined,
    })
    expect(parseWorkspaceUri('lzero://main/')).toEqual({
      root: 'main',
      segments: [],
      fragment: undefined,
    })
  })

  it('refuses traversal and every form that could smuggle a path, before touching a file', () => {
    const code = (text: string): string => {
      try {
        parseWorkspaceUri(text)
      } catch (error) {
        return (error as WorkspaceUriError).code
      }
      return 'accepted'
    }
    expect(code('lzero://main/../etc/passwd')).toBe('traversal')
    expect(code('lzero://main/notes/%2E%2E/%2E%2E/x')).toBe('traversal')
    expect(code('lzero://main/./AGENTS.md')).toBe('traversal')
    expect(code('lzero://main/a%2F..%2Fb')).toBe('malformed')
    expect(code('lzero://main/a\\b')).toBe('malformed')
    expect(code('lzero://main//etc')).toBe('malformed')
    expect(code('lzero://main/a%00b')).toBe('malformed')
    expect(code('lzero://main/a?b=1')).toBe('malformed')
    expect(code('oc://main/AGENTS.md')).toBe('malformed')
    expect(code('lzero:///AGENTS.md')).toBe('malformed')
    expect(code('lzero://main/%E0%A4%A')).toBe('malformed')
    expect(code(`lzero://main/${'a'.repeat(5000)}`)).toBe('malformed')
  })
})

describe('resolveWorkspaceUri', () => {
  it('resolves a file and a directory to real paths inside the root, following links that stay inside', async () => {
    const file = await resolveWorkspaceUri('lzero://main/notes/deep%20dir/a%20b.txt', roots)
    expect(file).toMatchObject({ kind: 'file', relativePath: 'notes/deep dir/a b.txt' })
    const alias = await resolveWorkspaceUri('lzero://main/alias.md', roots)
    expect(alias.relativePath).toBe('AGENTS.md')
    expect((await resolveWorkspaceUri('lzero://main/', roots)).kind).toBe('directory')
  })

  it('refuses a symbolic link that leads outside the root, for a file and for a directory', async () => {
    expect(await refusal(resolveWorkspaceUri('lzero://main/leak.txt', roots))).toBe(
      'symlink_escape',
    )
    expect(await refusal(resolveWorkspaceUri('lzero://main/escape/secret.txt', roots))).toBe(
      'symlink_escape',
    )
    expect(await refusal(readWorkspaceFile('lzero://main/leak.txt', roots))).toBe('symlink_escape')
  })

  it('names an unknown root and a missing file', async () => {
    expect(await refusal(resolveWorkspaceUri('lzero://other/AGENTS.md', roots))).toBe(
      'unknown_root',
    )
    expect(await refusal(resolveWorkspaceUri('lzero://toString/x', roots))).toBe('unknown_root')
    expect(await refusal(resolveWorkspaceUri('lzero://main/missing.md', roots))).toBe('not_found')
    expect(await refusal(resolveWorkspaceUri('lzero://main/AGENTS.md/x', roots))).toBe('not_found')
  })
})

describe('readWorkspaceFile and listWorkspaceDirectory', () => {
  it('reads a file and refuses a directory or a file over the limit', async () => {
    const { bytes } = await readWorkspaceFile('lzero://main/AGENTS.md', (name) =>
      name === 'main' ? workspace : undefined,
    )
    expect(bytes.toString('utf8')).toBe('# Agents\n')
    expect(await refusal(readWorkspaceFile('lzero://main/notes', roots))).toBe('not_a_file')
    expect(await refusal(readWorkspaceFile('lzero://main/AGENTS.md', roots, { maxBytes: 3 }))).toBe(
      'too_large',
    )
  })

  it('lists a directory, sorted, each entry with its own address and symlinks marked', async () => {
    const { entries } = await listWorkspaceDirectory('lzero://main', roots)
    expect(entries).toEqual([
      { name: 'AGENTS.md', kind: 'file', uri: 'lzero://main/AGENTS.md' },
      { name: 'alias.md', kind: 'symlink', uri: 'lzero://main/alias.md' },
      { name: 'escape', kind: 'symlink', uri: 'lzero://main/escape' },
      { name: 'leak.txt', kind: 'symlink', uri: 'lzero://main/leak.txt' },
      { name: 'notes', kind: 'directory', uri: 'lzero://main/notes' },
    ])
    const nested = await listWorkspaceDirectory('lzero://main/notes/deep%20dir/', roots)
    expect(nested.entries.map((entry) => entry.uri)).toEqual([
      'lzero://main/notes/deep%20dir/a%20b.txt',
    ])
    expect(await refusal(listWorkspaceDirectory('lzero://main/AGENTS.md', roots))).toBe(
      'not_a_directory',
    )
    expect(await refusal(listWorkspaceDirectory('lzero://main/escape', roots))).toBe(
      'symlink_escape',
    )
  })
})
