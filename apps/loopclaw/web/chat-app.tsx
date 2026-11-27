import { useAgent, type UseAgentReturn } from 'loopzero-agents/client/react'
import { ChatComposer } from 'loopzero-ui/chat-composer'
import { ChatThread } from 'loopzero-ui/chat-thread'
import { Markdown } from 'loopzero-ui/markdown'
import { I18nProvider, useI18n } from 'loopzero-ui'
import { useEffect, useRef, useState } from 'react'

import { parseWidget } from '../src/canvas/widget-schema.js'
import { WEBCHAT_API, webchatAgentOptions } from './agent-options.js'
import { type Overview, useOverview } from './overview.js'
import { Dot, Quiet, Row, Rows, Surface } from './surface.js'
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

/** The names of the tools a message called, widgets aside: those are drawn, not listed. */
function toolsOf(message: ThreadMessage): { name: string; failed: boolean }[] {
  return message.parts.flatMap((part) => {
    if (!part.type.startsWith('tool')) return []
    const { output, toolName, state } = part as {
      output?: unknown
      toolName?: unknown
      state?: unknown
    }
    if (parseWidget(output) !== undefined) return []
    const name = typeof toolName === 'string' ? toolName : part.type.replace(/^tool-/, '')
    return [{ name, failed: state === 'output-error' }]
  })
}

/** The model's own name, without the provider path in front of it. */
function modelName(model: string): string {
  return model.slice(model.lastIndexOf('/') + 1)
}

/** A platform id as a name: `google-chat` reads `Google Chat`. */
function platformName(id: string): string {
  return id
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** What the owner can ask first, shown while the conversation is empty. */
const FIRST_REQUESTS = [
  'Plan my week from what I tell you next',
  'Draft a reply I can paste into a chat',
  'Summarize a long text I paste here',
]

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
    <main className="claw-gate">
      <form className="claw-gate-sheet" onSubmit={submit}>
        <header className="claw-brand">
          <span aria-hidden className="claw-mark" />
          <h1>LoopClaw</h1>
        </header>
        <p className="claw-gate-lede">
          Your assistant, on your server. Paste the WebChat token to open it.
        </p>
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
        <p className="claw-gate-note">
          The token is the value of <code>LOOPCLAW_WEBCHAT_TOKEN</code>. It stays in this tab.
        </p>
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

/** What the rail shows about the instance: the model, where the agent answers, and what it runs by itself. */
function Rail({
  overview,
  onNew,
}: {
  readonly overview: Overview | undefined
  readonly onNew: () => void
}) {
  return (
    <aside className="claw-rail">
      <header className="claw-brand">
        <span aria-hidden className="claw-mark" />
        <h1>LoopClaw</h1>
      </header>
      <button type="button" className="claw-new" onClick={onNew}>
        New conversation
      </button>
      {overview === undefined ? null : (
        <>
          <Surface title="Agent">
            <Rows>
              <Row
                lead={<Dot tone="success" live />}
                title="Online"
                meta={modelName(overview.model)}
              />
            </Rows>
          </Surface>
          <Surface title="Channels" count={overview.platforms.length + 1}>
            <Rows>
              <Row lead={<Dot tone="primary" />} title="WebChat" meta="this page" />
              {overview.platforms.map((platform) => (
                <Row
                  key={platform}
                  lead={<Dot tone="success" />}
                  title={platformName(platform)}
                  meta={platform}
                />
              ))}
            </Rows>
          </Surface>
          <Surface title="Schedules" count={overview.schedules.length}>
            {overview.schedules.length === 0 ? (
              <Quiet>Nothing scheduled. Ask the agent to do something every morning.</Quiet>
            ) : (
              <Rows>
                {overview.schedules.map((job) => (
                  <Row
                    key={job.id}
                    lead={<Dot />}
                    title={job.name ?? job.id}
                    meta={job.timezone === undefined ? job.cron : `${job.cron} ${job.timezone}`}
                  />
                ))}
              </Rows>
            )}
          </Surface>
        </>
      )}
      <Settings />
    </aside>
  )
}

/** The tools a message called, folded into one line; a failed call shows without opening it. */
function Activity({ tools }: { readonly tools: { name: string; failed: boolean }[] }) {
  if (tools.length === 0) return null
  const failed = tools.some((tool) => tool.failed)
  return (
    <details className="claw-activity">
      <summary>
        {failed ? <Dot tone="destructive" /> : null}
        Used {tools.length} {tools.length === 1 ? 'tool' : 'tools'}
      </summary>
      <ol>
        {tools.map((tool, index) => (
          <li key={index}>
            <Dot tone={tool.failed ? 'destructive' : 'neutral'} />
            {tool.name}
          </li>
        ))}
      </ol>
    </details>
  )
}

/** The chat itself: the thread of messages and the composer, over `useAgent`. */
function Chat({ token, model }: { readonly token: string; readonly model: string | undefined }) {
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
  const streaming = status === 'streaming'
  const last = thread.at(-1)
  const waiting = streaming && (last?.role !== 'assistant' || textOf(last) === '')
  return (
    <main className="webchat">
      <ChatThread className="webchat-thread">
        {thread.length === 0 ? (
          <div className="claw-empty">
            <h2>What can I do for you?</h2>
            <p>Ask in your own words. The conversation stays on your server.</p>
            <ul>
              {FIRST_REQUESTS.map((request) => (
                <li key={request}>
                  <button type="button" onClick={() => setDraft(request)}>
                    {request}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {thread.map((message: ThreadMessage) => (
          <div key={message.id} className="claw-turn" data-from={message.role}>
            {message.role === 'assistant' ? (
              <p className="claw-turn-head">
                <span aria-hidden className="claw-mark" />
                <span className="claw-turn-name">LoopClaw</span>
                {model === undefined ? null : (
                  <span className="claw-turn-model">{modelName(model)}</span>
                )}
              </p>
            ) : null}
            <Activity tools={toolsOf(message)} />
            <div className="webchat-message" data-role={message.role}>
              {message.role === 'assistant' ? (
                <Markdown source={textOf(message)} isStreaming={streaming} />
              ) : (
                textOf(message)
              )}
              {widgetsOf(message).map((widget, index) => (
                <WidgetView key={index} widget={widget} />
              ))}
            </div>
          </div>
        ))}
        {waiting ? (
          <p className="claw-live" role="status">
            <Dot tone="success" live />
            Working on it
          </p>
        ) : null}
        <div ref={end} />
      </ChatThread>
      <footer className="webchat-composer">
        <ChatComposer
          value={draft}
          onValueChange={setDraft}
          onSubmit={submit}
          running={streaming}
          onStop={abort}
        />
      </footer>
    </main>
  )
}

/** The page behind the token: the rail and one conversation. A new conversation is a new chat, with a new id. */
function Shell({ token }: { readonly token: string }) {
  const overview = useOverview(token)
  const [conversation, setConversation] = useState(0)
  return (
    <div className="claw">
      <Rail overview={overview} onNew={() => setConversation((n) => n + 1)} />
      <Chat key={conversation} token={token} model={overview?.model} />
    </div>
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
      {token === undefined ? <TokenForm onToken={keep} /> : <Shell token={token} />}
    </I18nProvider>
  )
}
