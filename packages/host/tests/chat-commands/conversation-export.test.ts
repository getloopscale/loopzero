import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SessionMessage } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  type ConversationContext,
  ConversationExportError,
  conversationHtml,
  exportConversationHtml,
} from '../../src/chat-commands/index.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspaceDir(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'host-conversation-export-')))
  roots.push(root)
  return root
}

const EXPORTED_AT = new Date('2026-12-01T22:15:30.123Z')

const HISTORY: SessionMessage[] = [
  { role: 'user', text: 'Is 3 < 4 & "true"?' },
  { role: 'assistant', text: 'Yes.' },
]

const CONTEXT: ConversationContext = {
  systemPrompt: 'You are <LoopClaw>, a helpful assistant.',
  tools: [
    {
      name: 'web_search',
      description: 'Search the web for a query.',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
    },
    { name: 'shell' },
  ],
  unlistedToolSources: ['mcp'],
}

describe('conversationHtml', () => {
  it('writes one card per message with its speaker, the text escaped', () => {
    const html = conversationHtml(HISTORY, { title: 'Chat', exportedAt: EXPORTED_AT })

    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<title>Chat</title>')
    expect(html).toContain('Is 3 &lt; 4 &amp; &quot;true&quot;?')
    expect(html).not.toContain('Is 3 < 4')
    expect(html).toMatch(
      /class="message user"[\s\S]*You[\s\S]*class="message assistant"[\s\S]*Assistant/,
    )
    expect(html).toContain('2026-12-01T22:15:30.123Z')
    expect(html).toContain('2 messages')
  })

  it('shows a tool call with its input and the result it got', () => {
    const messages: SessionMessage[] = [
      {
        role: 'assistant',
        text: '[tool call] web_search',
        parts: [
          { type: 'tool_use', id: 't1', name: 'web_search', input: { query: 'tides <today>' } },
        ],
      },
      {
        role: 'user',
        text: '[tool result] high tide 06:10',
        parts: [
          { type: 'tool_result', toolUseId: 't1', content: 'high tide 06:10', isError: false },
        ],
      },
    ]

    const html = conversationHtml(messages, { title: 'Chat', exportedAt: EXPORTED_AT })

    expect(html).toContain('Tool call: web_search')
    expect(html).toContain('&quot;query&quot;: &quot;tides &lt;today&gt;&quot;')
    expect(html).toContain('Tool result')
    expect(html).toContain('high tide 06:10')
  })

  it('runs every shown text through redact before it is written', () => {
    const html = conversationHtml([{ role: 'user', text: 'my key is sk-123' }], {
      title: 'Chat',
      exportedAt: EXPORTED_AT,
      redact: (text) => text.replaceAll('sk-123', '[redacted]'),
    })

    expect(html).toContain('my key is [redacted]')
    expect(html).not.toContain('sk-123')
  })

  it('carries no script, so the file shows the same wherever it is opened', () => {
    const html = conversationHtml([{ role: 'user', text: '<script>alert(1)</script>' }], {
      title: 'Chat',
      exportedAt: EXPORTED_AT,
    })

    expect(html).not.toMatch(/<script/i)
  })

  it('shows the system prompt and every tool the session offered, with its description and parameters', () => {
    const html = conversationHtml(HISTORY, {
      title: 'Chat',
      exportedAt: EXPORTED_AT,
      context: CONTEXT,
    })

    expect(html).toMatch(/System prompt[\s\S]*You are &lt;LoopClaw&gt;, a helpful assistant\./)
    expect(html).toContain('Tools (2)')
    expect(html).toContain('web_search')
    expect(html).toContain('Search the web for a query.')
    expect(html).toContain('&quot;query&quot;')
    expect(html).toContain('shell')
    expect(html).toContain('Also offered, not listed here: mcp')
  })

  it('masks a secret held by the system prompt, a tool description or a tool result', () => {
    const secret = 'sk-live-0123456789'
    const html = conversationHtml(
      [
        {
          role: 'user',
          text: '[tool result]',
          parts: [{ type: 'tool_result', toolUseId: 't1', content: `token=${secret}` }],
        },
      ],
      {
        title: 'Chat',
        exportedAt: EXPORTED_AT,
        context: {
          systemPrompt: `Use the key ${secret} for the API.`,
          tools: [
            { name: 'api', description: `Calls with ${secret}`, parameters: { default: secret } },
          ],
        },
        redact: (text) => text.replaceAll(secret, '[redacted]'),
      },
    )

    expect(html).not.toContain(secret)
    expect(html).toContain('Use the key [redacted] for the API.')
  })

  it('says the system prompt and the tools are not known when no context is given', () => {
    const html = conversationHtml(HISTORY, { title: 'Chat', exportedAt: EXPORTED_AT })

    expect(html).toContain('System prompt and tools: not known for this session.')
  })
})

describe('exportConversationHtml', () => {
  it('writes a new file in the workspace, named for the time, and says where', async () => {
    const workspace = workspaceDir()

    const exported = await exportConversationHtml({
      workspace,
      messages: HISTORY,
      title: 'Chat',
      filePrefix: 'loopclaw-conversation',
      exportedAt: EXPORTED_AT,
    })

    expect(exported.relativePath).toBe('loopclaw-conversation-2026-12-01T22-15-30.html')
    expect(exported.file).toBe(join(workspace, exported.relativePath))
    expect(exported.messages).toBe(2)
    expect(readFileSync(exported.file, 'utf8')).toContain('Is 3 &lt; 4')
    expect(statSync(exported.file).mode & 0o777).toBe(0o600)
  })

  it('says how long the exported system prompt is and how many tools it lists', async () => {
    const exported = await exportConversationHtml({
      workspace: workspaceDir(),
      messages: HISTORY,
      title: 'Chat',
      exportedAt: EXPORTED_AT,
      context: CONTEXT,
    })

    expect(exported.context).toEqual({ systemPromptChars: 40, tools: 2 })
  })

  it('never overwrites an earlier export of the same second', async () => {
    const workspace = workspaceDir()
    const options = { workspace, messages: HISTORY, title: 'Chat', exportedAt: EXPORTED_AT }

    const first = await exportConversationHtml(options)
    const second = await exportConversationHtml(options)

    expect(first.relativePath).toBe('conversation-2026-12-01T22-15-30.html')
    expect(second.relativePath).toBe('conversation-2026-12-01T22-15-30-2.html')
    expect(readFileSync(first.file, 'utf8')).toContain('Is 3')
  })

  it('writes to the path it is given inside the workspace, making its folders, and replaces a file there', async () => {
    const workspace = workspaceDir()
    mkdirSync(join(workspace, 'exports'))
    writeFileSync(join(workspace, 'exports', 'today.html'), 'old')

    const replaced = await exportConversationHtml({
      workspace,
      messages: HISTORY,
      title: 'Chat',
      exportedAt: EXPORTED_AT,
      path: 'exports/today.html',
    })
    const nested = await exportConversationHtml({
      workspace,
      messages: HISTORY,
      title: 'Chat',
      exportedAt: EXPORTED_AT,
      path: join(workspace, 'a', 'b', 'chat.html'),
    })

    expect(replaced.relativePath).toBe(join('exports', 'today.html'))
    expect(readFileSync(replaced.file, 'utf8')).toContain('Is 3 &lt; 4')
    expect(nested.relativePath).toBe(join('a', 'b', 'chat.html'))
  })

  it('refuses a path outside the workspace and writes nothing', async () => {
    const workspace = workspaceDir()

    await expect(
      exportConversationHtml({
        workspace,
        messages: HISTORY,
        title: 'Chat',
        path: '../escape.html',
      }),
    ).rejects.toMatchObject({ code: 'outside_workspace' })
  })

  it('refuses a path that leaves the workspace through a symbolic link', async () => {
    const workspace = workspaceDir()
    const elsewhere = workspaceDir()
    symlinkSync(elsewhere, join(workspace, 'linked'))
    symlinkSync(join(elsewhere, 'target.html'), join(workspace, 'link.html'))

    const throughFolder = exportConversationHtml({
      workspace,
      messages: HISTORY,
      title: 'Chat',
      path: 'linked/chat.html',
    })
    const throughFile = exportConversationHtml({
      workspace,
      messages: HISTORY,
      title: 'Chat',
      path: 'link.html',
    })

    await expect(throughFolder).rejects.toMatchObject({ code: 'outside_workspace' })
    await expect(throughFile).rejects.toMatchObject({ code: 'not_a_file' })
  })

  it('refuses a path into a protected folder or one that is not an .html file', async () => {
    const workspace = workspaceDir()
    mkdirSync(join(workspace, '.loopclaw'))
    const write = (path: string): Promise<unknown> =>
      exportConversationHtml({
        workspace,
        messages: HISTORY,
        title: 'Chat',
        path,
        protectedDirs: ['.loopclaw'],
      })

    await expect(write('.loopclaw/sessions.html')).rejects.toMatchObject({ code: 'protected_path' })
    await expect(write('notes.txt')).rejects.toMatchObject({ code: 'not_html' })
  })

  it('refuses a path whose folder is a file', async () => {
    const workspace = workspaceDir()
    writeFileSync(join(workspace, 'notes'), 'x')

    await expect(
      exportConversationHtml({
        workspace,
        messages: HISTORY,
        title: 'Chat',
        path: 'notes/chat.html',
      }),
    ).rejects.toMatchObject({ code: 'not_a_file' })
  })

  it('throws its own error type for each refusal', async () => {
    const workspace = workspaceDir()

    let thrown: unknown
    try {
      await exportConversationHtml({
        workspace,
        messages: HISTORY,
        title: 'Chat',
        path: '/etc/x.html',
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(ConversationExportError)
    expect((thrown as ConversationExportError).code).toBe('outside_workspace')
    expect((thrown as Error).message).toContain('/etc/x.html')
  })
})
