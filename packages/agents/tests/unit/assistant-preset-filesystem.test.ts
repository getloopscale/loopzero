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

/** The same, with the optional operations the binary tools and `apply_patch` need, as `SshFilesystem` has. */
class FullMemoryFilesystem extends MemoryFilesystem {
  readonly bytes = new Map<string, Uint8Array>()
  readFileBytes(path: string): Promise<Uint8Array> {
    const raw = this.bytes.get(path)
    if (raw !== undefined) return Promise.resolve(new Uint8Array(raw))
    const text = this.files.get(path)
    return text === undefined
      ? Promise.reject(new FileNotFoundError(path))
      : Promise.resolve(new Uint8Array(Buffer.from(text, 'utf8')))
  }
  override stat(path: string): Promise<FileStat> {
    const raw = this.bytes.get(path)
    return raw === undefined
      ? super.stat(path)
      : Promise.resolve({ size: raw.byteLength, mtimeMs: 1, isFile: true, isDirectory: false })
  }
  deleteFile(path: string): Promise<void> {
    if (!this.files.delete(path)) return Promise.reject(new FileNotFoundError(path))
    return Promise.resolve()
  }
  rename(fromPath: string, toPath: string): Promise<void> {
    const content = this.files.get(fromPath)
    if (content === undefined) return Promise.reject(new FileNotFoundError(fromPath))
    this.files.delete(fromPath)
    this.files.set(toPath, content)
    return Promise.resolve()
  }
}

/** The smallest valid PNG: one transparent pixel. */
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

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

  it('routes apply_patch, view_image, read_pdf and extract_document through a filesystem that has their operations', async () => {
    const fs = new FullMemoryFilesystem()
    fs.files.set('a.txt', 'one\n')
    fs.bytes.set('pixel.png', PIXEL_PNG)
    const { tools, off } = assistantAgentTools({ ...base, filesystem: fs })
    for (const name of ['apply_patch', 'view_image', 'read_pdf', 'extract_document']) {
      expect(names(tools)).toContain(name)
      expect(off.map((o) => o.name)).not.toContain(name)
    }

    const patched = await toolNamed(
      tools,
      'apply_patch',
    )({
      patch:
        '*** Begin Patch\n*** Update File: a.txt\n-one\n+two\n*** Add File: b.txt\n+new\n*** End Patch',
    })
    expect(JSON.parse(patched as string)).toMatchObject({ ok: true })
    expect(fs.files.get('a.txt')).toBe('two\n')
    expect(fs.files.get('b.txt')).toBe('new\n')

    const seen = await toolNamed(tools, 'view_image')({ path: 'pixel.png' })
    expect(JSON.stringify(seen)).toContain('image/png')
  })

  it('leaves off a tool whose filesystem operation the backend lacks, naming the operation', () => {
    const { tools, off } = assistantAgentTools({ ...base, filesystem: new MemoryFilesystem() })
    for (const name of ['view_image', 'read_pdf', 'extract_document']) {
      expect(names(tools)).not.toContain(name)
      expect(off.find((o) => o.name === name)?.reason).toMatch(/readFileBytes/)
    }
    expect(names(tools)).not.toContain('apply_patch')
    expect(off.find((o) => o.name === 'apply_patch')?.reason).toMatch(
      /deleteFile.*rename|rename.*deleteFile/,
    )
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
