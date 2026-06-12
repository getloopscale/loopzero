---
name: loopzero-ui
description: "@getloopscale/loopzero-ui component library — chat UI (ChatThread, ChatMessage, ChatComposer, CodeBlock), theming, providers, sidebar"
user-invocable: false
paths:
  - "app/**"
  - "**/*Chat*"
  - "**/*chat*"
  - "**/*Sidebar*"
  - "**/*sidebar*"
  - "**/*theme*"
  - "**/*Theme*"
---

# @getloopscale/loopzero-ui — AI Chat Component Library

`@getloopscale/loopzero-ui` is an optional peer dependency. If installed, it provides ready-made components for chat UIs, theming, and layout. **Never build custom equivalents** of components `@getloopscale/loopzero-ui` provides.

## Package Identity

The published package is `@getloopscale/loopzero-ui` (NOT `@getloopscale/ui` — that was the old name).

```bash
# Install from npm
npm install @getloopscale/loopzero-ui

# Or link from source (development)
npm link ../loopzero-ui    # if you have the source repo
```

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
import {
  PageShell,
  Sidebar,
  SessionListItem,
  ChatThread,
  ChatMessage,
  ChatMessageContent,
  ChatComposer,
} from '@getloopscale/loopzero-ui'
import { useAgentStream } from 'loopzero/client'

function ChatPage() {
  const { status, events, send } = useAgentStream('/api/agents/assistant')

  return (
    <PageShell sidebar={
      <Sidebar>
        {sessions.map(s => (
          <SessionListItem key={s.id} title={s.title} onClick={() => select(s)} />
        ))}
      </Sidebar>
    }>
      <ChatThread>
        {messages.map(m => (
          <ChatMessage key={m.id} role={m.role}>
            <ChatMessageContent markdown={m.content} />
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

### Individual Components

| Component | Purpose | Key Props |
|-----------|---------|-----------|
| `ChatThread` | Scrollable message container | `children` (ChatMessage elements) |
| `ChatMessage` | Single message bubble | `role: 'user' \| 'assistant'`, `children` |
| `ChatMessageContent` | Markdown + code rendering | `markdown: string` (handles streaming partial) |
| `CodeBlock` | Syntax-highlighted code | `code: string`, `language?: string` (uses shiki, lazy-loaded) |
| `ChatComposer` | Message input + submit | `onSubmit: (text) => void`, `disabled?: boolean` |
| `PageShell` | App layout with sidebar slot | `sidebar?: ReactNode`, `children` |
| `Sidebar` | Collapsible side panel | `children` |
| `SessionListItem` | Session entry in sidebar | `title: string`, `onClick`, `active?: boolean` |

### Other Useful Components

| Component | Purpose |
|-----------|---------|
| `Button`, `Input`, `Textarea` | Form primitives (themed) |
| `ToolCallCard` | Display agent tool invocations |
| `AgentStream` | Lower-level stream renderer |
| `ThemeSwitcher` | Light/dark mode toggle |
| `Avatar` | User/agent avatar |
| `Alert` | Status messages |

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
- NEVER build a custom code highlighter — `CodeBlock` uses shiki (lazy-loaded)
- NEVER import from `@getloopscale/ui` — that's the deprecated package name; use `@getloopscale/loopzero-ui`
- NEVER install ALL peer deps — only install the peers for components you actually use
- NEVER use components without wrapping in `LoopZeroUIProvider` + `ThemeProvider` first
