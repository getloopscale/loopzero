import { FileNotFoundError, FilesystemBackend } from 'loopzero-sdk/filesystem'
import type { FileStat } from 'loopzero-sdk/filesystem'
import { describe, expect, it } from 'vitest'

import { assistantAgentTools, assistantWorkerTools } from '../../src/presets-entry.js'

/** A filesystem held in memory, standing in for a remote one: nothing here touches the local root. */
class MemoryFilesystem extends FilesystemBackend {
  readonly files = new Map<string, string>()
  constructor() {
    super({ basePath: '/remote/work' })
  }
  readFile(path: string): Promise<string> {
    const content = this.files.get(path)
    return content === undefined
      ? Promise.reject(new FileNotFoundError(path))
      : Promise.resolve(content)
  }
  writeFile(path: string, content: string): Promise<FileStat> {
    this.files.set(path, content)
    return this.stat(path)
  }
  stat(path: string): Promise<FileStat> {
    if (path === '.' || path === '')
      return Promise.resolve({ size: 0, mtimeMs: 1, isFile: false, isDirectory: true })
    const content = this.files.get(path)
    if (content === undefined) return Promise.reject(new FileNotFoundError(path))
    return Promise.resolve({
      size: Buffer.byteLength(content),
      mtimeMs: 1,
      isFile: true,
      isDirectory: false,
    })
  }
  list(): Promise<string[]> {
    return Promise.resolve([...this.files.keys()])
  }
}

// A local root that does not exist: any tool that reached it would fail.
const base = {
  toolRoot: '/nonexistent/local-root',
  webSearch: undefined,
  sandboxMode: 'workspace-write' as const,
  hostTools: true,
}
const names = (tools: readonly { name: string }[]) => tools.map((t) => t.name)

function toolNamed(
  tools: readonly { name: string; handler: (args: never, ctx?: never) => unknown }[],
  name: string,
) {
  const tool = tools.find((t) => t.name === name)
  if (tool === undefined) throw new Error(`no ${name} tool`)
  return (args: Record<string, unknown>) =>
    Promise.resolve(tool.handler(args as never)) as Promise<string>
}

describe('assistantAgentTools with a filesystem', () => {
  it('routes read_file, write_file, edit_file and list_dir through the filesystem', async () => {
    const fs = new MemoryFilesystem()
    fs.files.set('notes.txt', 'remote content')
    const { tools } = assistantAgentTools({ ...base, filesystem: fs })

    expect(JSON.parse(await toolNamed(tools, 'read_file')({ path: 'notes.txt' }))).toMatchObject({
      ok: true,
      content: 'remote content',
    })
    await toolNamed(tools, 'write_file')({ path: 'new.txt', content: 'written remotely' })
    expect(fs.files.get('new.txt')).toBe('written remotely')
    await toolNamed(
      tools,
      'edit_file',
    )({ path: 'new.txt', old_string: 'remotely', new_string: 'over there' })
    expect(fs.files.get('new.txt')).toBe('written over there')
    expect(await toolNamed(tools, 'list_dir')({ path: '.' })).toContain('notes.txt')
  })

  it('leaves off the tools that can only act on the local root, each with its reason', () => {
    const { tools, off } = assistantAgentTools({ ...base, filesystem: new MemoryFilesystem() })
    for (const name of ['apply_patch', 'view_image', 'read_pdf', 'extract_document']) {
      expect(names(tools)).not.toContain(name)
      expect(off.find((o) => o.name === name)?.reason).toMatch(/local tool root/)
    }
    expect(names(tools)).toEqual(
      expect.arrayContaining(['read_file', 'list_dir', 'write_file', 'edit_file', 'shell_exec']),
    )
  })

  it('keeps every local tool when no filesystem is given', () => {
    const { tools } = assistantAgentTools(base)
    expect(names(tools)).toEqual(
      expect.arrayContaining(['apply_patch', 'view_image', 'read_pdf', 'extract_document']),
    )
  })

  it('routes a worker read_file through the filesystem too', async () => {
    const fs = new MemoryFilesystem()
    fs.files.set('a.txt', 'from the worker')
    const tools = assistantWorkerTools({ ...base, filesystem: fs })
    expect(JSON.parse(await toolNamed(tools, 'read_file')({ path: 'a.txt' }))).toMatchObject({
      content: 'from the worker',
    })
  })
})
