import { useAgent, type UseAgentReturn } from 'loopzero-agents/client/react'
import { ChatComposer } from 'loopzero-ui/chat-composer'
import { ChatThread } from 'loopzero-ui/chat-thread'
import { Markdown } from 'loopzero-ui/markdown'
import { I18nProvider, useI18n } from 'loopzero-ui'
import { useEffect, useRef, useState } from 'react'

import { parseWidget } from '../src/canvas/widget-schema.js'
import { WEBCHAT_API, webchatAgentOptions } from './agent-options.js'
import { WidgetView } from './widget-view.js'
import { readLocale, writeLocale } from './locale-store.js'
import { readToken, writeToken } from './token-store.js'

type ThreadMessage = UseAgentReturn['thread'][number]

/** A message's text parts joined. */
function textOf(message: ThreadMessage): string {
  return message.parts
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('')
}

/** The widgets the agent's `show_widget` calls produced in a message: tool parts whose output is a valid widget. */
function widgetsOf(message: ThreadMessage) {
  return message.parts.flatMap((part) => {
    const widget = part.type.startsWith('tool')
      ? parseWidget((part as { output?: unknown }).output)
      : undefined
    return widget === undefined ? [] : [widget]
  })
}

/** The token form: shown until the owner gives the WebChat token. */
function TokenForm({ onToken }: { readonly onToken: (token: string) => void }) {
  const [value, setValue] = useState('')
  const submit = (event: { preventDefault(): void }): void => {
    event.preventDefault()
    // A pasted token often carries a trailing newline; the server compares the exact value.
    const token = value.trim()
    if (token !== '') onToken(token)
  }
  return (
    <main className="webchat webchat-gate">
      <header className="webchat-header">
        <h1>LoopClaw</h1>
      </header>
      <form className="webchat-token" onSubmit={submit}>
        <label>
          WebChat token
          <input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <button type="submit">Open chat</button>
      </form>
    </main>
  )
}

/** The settings: the language switch, English or Svenska, kept for the tab. */
function Settings() {
  const { t, locale, setLocale } = useI18n()
  const choose = (value: string): void => {
    writeLocale(value)
    setLocale(value)
  }
  return (
    <section className="webchat-settings" aria-label={t('settings.label')}>
      <h2>{t('settings.label')}</h2>
      <label>
        {t('language.label')}
        <select value={locale} onChange={(event) => choose(event.target.value)}>
          <option value="en">English</option>
          <option value="sv">Svenska</option>
        </select>
      </label>
    </section>
  )
}

/** The chat itself: the thread of messages and the composer, over `useAgent`. */
function Chat({ token }: { readonly token: string }) {
  const { thread, send, status, abort } = useAgent(WEBCHAT_API, webchatAgentOptions(token))
  const [draft, setDraft] = useState('')
  // Keep the newest text in view while it streams; a reader who scrolled up is moved back down.
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' })
  }, [thread])
  const submit = (message: string): void => {
    if (message.trim() === '') return
    setDraft('')
    void send({ message })
  }
  return (
    <main className="webchat">
      <header className="webchat-header">
        <h1>LoopClaw</h1>
        <Settings />
      </header>
      <ChatThread className="webchat-thread">
        {thread.map((message: ThreadMessage) => (
          <div key={message.id} className="webchat-message" data-role={message.role}>
            {message.role === 'assistant' ? (
              <Markdown source={textOf(message)} isStreaming={status === 'streaming'} />
            ) : (
              textOf(message)
            )}
            {widgetsOf(message).map((widget, index) => (
              <WidgetView key={index} widget={widget} />
            ))}
          </div>
        ))}
        <div ref={end} />
      </ChatThread>
      <footer className="webchat-composer">
        <ChatComposer
          value={draft}
          onValueChange={setDraft}
          onSubmit={submit}
          running={status === 'streaming'}
          onStop={abort}
        />
      </footer>
    </main>
  )
}

/** The WebChat page: the token form first, then the chat, with the token kept for the tab (FR-008, FR-009). */
export function ChatApp() {
  const [token, setToken] = useState(readToken)
  const keep = (value: string): void => {
    writeToken(value)
    setToken(value)
  }
  return (
    <I18nProvider locale={readLocale()}>
      {token === undefined ? <TokenForm onToken={keep} /> : <Chat token={token} />}
    </I18nProvider>
  )
}
