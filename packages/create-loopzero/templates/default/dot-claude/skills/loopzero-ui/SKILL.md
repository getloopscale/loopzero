---
name: loopzero-ui
description: '@getloopscale/loopzero-ui AI-native component library — AI-agent surfaces (ChatThread, ChatMessage, ChatComposer, ToolCallCard, AgentStream), theming, providers; generic primitives (CodeBlock, Sidebar, Button) come from @getloopscale/ui'
user-invocable: false
paths:
  - 'src/app/**'
  - '**/*Chat*'
  - '**/*chat*'
  - '**/*Sidebar*'
  - '**/*sidebar*'
  - '**/*theme*'
  - '**/*Theme*'
---

# @getloopscale/loopzero-ui — AI-native Component Library (AI-agent surfaces)

`@getloopscale/loopzero-ui` is an optional peer dependency. If installed, it provides ready-made AI components for chat + coding-agent surfaces (chat thread, agent events, tool calls, diff viewer, build logs), plus theming. **Never build custom equivalents** of components it provides. Generic primitives (Button, Input, Card, CodeBlock, PageShell, Sidebar, Avatar, Alert, etc.) live in `@getloopscale/ui`, which `@getloopscale/loopzero-ui` depends on — import those from `@getloopscale/ui`.

## Read the catalogue before writing markup

`@getloopscale/loopzero-ui` ships **`llms.txt`** — a file written for an agent to read, at
`node_modules/@getloopscale/loopzero-ui/llms.txt`. It lists every component with its purpose and, in a
**"Which package has what"** table, routes each need to the right package. Read it before building a
sidebar, a table, a select, a badge or an empty state by hand.

That is not a style preference. A real app built on this scaffold hand-wrote ~600 lines of markup —
navigation, queue rows, filters, status badges, empty states, a composer — and **every one of them
already existed** in the two packages the scaffold had installed (getloopscale/loopzero#471). The
components were there; nothing pointed at them.

`@getloopscale/ui` has no `llms.txt`; its surface is in its own README and its type definitions.

## Package Identity

`@getloopscale/loopzero-ui` provides the AI-agent-surface components. (The version this project uses is in
`package.json`; a number written here goes stale the first time anyone upgrades, and this one
said `1.0.0` while npm served `1.5.1`.) Its generic foundation was split into `@getloopscale/ui` in the 2026-07-03 AI-exclusive pivot; `@getloopscale/loopzero-ui` depends on `@getloopscale/ui`, so installing `@getloopscale/loopzero-ui` pulls the foundation transitively.

```bash
# Install from npm (preferred)
npm install @getloopscale/loopzero-ui

# Or from local tarball (when using source repo)
cd ../loopzero-ui && npm pack    # produces loopzero-ui-X.Y.Z.tgz
cd ../my-app && npm install ../loopzero-ui/loopzero-ui-X.Y.Z.tgz
```

**WARNING: NEVER use `npm link ../loopzero-ui` or `file:../loopzero-ui`.** The symlink exposes the sibling's nested `node_modules/react` (typically a different version), causing dual-React: "React Element from an older version" errors, broken hooks (`useState` null), and silent render failures. `resolve.dedupe` in Vite does NOT fix this — the pnpm structure physically has two React copies. Use tarball (`npm pack` → `npm install .tgz`) instead.

## Provider Setup (required before using any component)

```typescript
// app/layout.tsx
import '@getloopscale/loopzero-ui/styles.css'
import { LoopZeroUIProvider, ThemeProvider } from '@getloopscale/loopzero-ui'

export default function Layout({ children }) {
  return (
    <LoopZeroUIProvider>
      <ThemeProvider>
        {children}
      </ThemeProvider>
    </LoopZeroUIProvider>
  )
}
```

## Chat Components

### Full Chat Page (typical assembly)

```typescript
// AI-agent-surface components live in @getloopscale/loopzero-ui
import {
  ChatThread,
  ChatMessage,
  ChatMessageContent,
  ChatComposer,
} from '@getloopscale/loopzero-ui'
// Generic layout primitives moved to @getloopscale/ui (2026-07-03 pivot)
import { PageShell, Sidebar, SessionListItem } from '@getloopscale/ui'
import { useAgent } from 'loopzero/client'

function ChatPage() {
  const { messages, status, send } = useAgent('/api/agents/assistant')

  return (
    <PageShell sidebar={
      <Sidebar>
        {sessions.map(s => (
          <SessionListItem key={s.id} title={s.title} onClick={() => select(s)} />
        ))}
      </Sidebar>
    }>
      <ChatThread>
        {messages.map(message => (
          <ChatMessage key={message.id} role={message.role}>
            {message.parts.map((part, i) =>
              part.type === 'text'
                ? <ChatMessageContent key={i} markdown={part.text} />
                : null
            )}
          </ChatMessage>
        ))}
      </ChatThread>

      <ChatComposer
        disabled={status === 'streaming'}
        onSubmit={text => send({ message: text })}
      />
    </PageShell>
  )
}
```

### AI-agent-surface components (from `@getloopscale/loopzero-ui`)

| Component            | Purpose                        | Key Props                                        |
| -------------------- | ------------------------------ | ------------------------------------------------ |
| `ChatThread`         | Scrollable message container   | `children` (ChatMessage elements)                |
| `ChatMessage`        | Single message bubble          | `role: 'user' \| 'assistant'`, `children`        |
| `ChatMessageContent` | Markdown + code rendering      | `markdown: string` (handles streaming partial)   |
| `ChatComposer`       | Message input + submit         | `onSubmit: (text) => void`, `disabled?: boolean` |
| `ToolCallCard`       | Display agent tool invocations | —                                                |
| `AgentStream`        | Lower-level stream renderer    | —                                                |

### Generic primitives (from `@getloopscale/ui`)

Moved out of `@getloopscale/loopzero-ui` in the 2026-07-03 AI-exclusive pivot. Import these from `@getloopscale/ui`.

| Component                     | Purpose                      | Key Props                                                     |
| ----------------------------- | ---------------------------- | ------------------------------------------------------------- |
| `CodeBlock`                   | Syntax-highlighted code      | `code: string`, `language?: string` (uses shiki, lazy-loaded) |
| `PageShell`                   | App layout with sidebar slot | `sidebar?: ReactNode`, `children`                             |
| `Sidebar`                     | Collapsible side panel       | `children`                                                    |
| `Button`, `Input`, `Textarea` | Form primitives (themed)     | —                                                             |
| `Avatar`                      | User/agent avatar            | —                                                             |
| `Alert`                       | Status messages              | —                                                             |

## Peer Dependencies (install only what you use)

**Chat/markdown path** (most apps need these):

```bash
npm install mdast-util-from-markdown mdast-util-to-hast mdast-util-gfm \
  hast-util-to-jsx-runtime hast-util-sanitize hast-util-from-html \
  micromark-extension-gfm unist-util-visit unist-util-visit-parents shiki
```

**DO NOT install** unless you use the specific components:

- `mermaid` — only for diagram rendering components
- `katex` — only for math/LaTeX rendering
- `roughjs` / `perfect-freehand` — only for whiteboard/drawing components

## Theming

```typescript
import { defineTheme, ThemeProvider } from '@getloopscale/loopzero-ui'

// Built-in themes
import { dracula, oneDark, githubDark, anthropicStyle } from '@getloopscale/loopzero-ui'

// Custom theme
const myTheme = defineTheme({
  name: 'my-theme',
  colors: { primary: '#3b82f6', background: '#0a0a0a' },
})

<ThemeProvider theme={myTheme}>
  {children}
</ThemeProvider>
```

## Anti-patterns

- NEVER build a custom chat message component — use `ChatMessage` + `ChatMessageContent`
- NEVER build a custom markdown renderer — `ChatMessageContent` handles it (including streaming partial fences)
- NEVER build a custom code highlighter — `CodeBlock` (from `@getloopscale/ui`) uses shiki (lazy-loaded)
- Import AI-agent-surface components (ChatThread, ChatMessage, ToolCallCard, etc.) from `@getloopscale/loopzero-ui`; import generic primitives (Button, Input, CodeBlock, PageShell, Sidebar, Avatar, Alert) from `@getloopscale/ui` — both are live packages since the 2026-07-03 pivot (`@getloopscale/loopzero-ui` depends on `@getloopscale/ui`)
- NEVER use `npm link` or `file:../loopzero-ui` to install — causes dual-React (use tarball or npm registry)
- NEVER install ALL peer deps — only install the peers for components you actually use
- NEVER use components without wrapping in `LoopZeroUIProvider` + `ThemeProvider` first
