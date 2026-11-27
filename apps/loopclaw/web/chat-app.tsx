import { useAgent, type UseAgentReturn } from 'loopzero-agents/client/react'
import { ChatComposer } from 'loopzero-ui/chat-composer'
import { ChatThread } from 'loopzero-ui/chat-thread'
import { Markdown } from 'loopzero-ui/markdown'
import { I18nProvider, useI18n } from 'loopzero-ui'
import { useCallback, useEffect, useRef, useState } from 'react'

import { parseWidget } from '../src/canvas/widget-schema.js'
import { WEBCHAT_API, webchatAgentOptions } from './agent-options.js'
import { WEBCHAT_MESSAGES } from './messages.js'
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

/** The keys of what the owner can ask first, shown while the conversation is empty. */
const FIRST_REQUESTS = ['empty.request1', 'empty.request2', 'empty.request3']

/** The first thing the owner said in a thread: what the rail calls the conversation. */
function titleOf(thread: readonly ThreadMessage[]): string | undefined {
  const first = thread.find((message) => message.role === 'user')
  const text = first === undefined ? '' : textOf(first).trim()
  return text === '' ? undefined : text
}

/** The token form: shown until the owner gives the WebChat token. */
function TokenForm({ onToken }: { readonly onToken: (token: string) => void }) {
  const { t } = useI18n()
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
        <p className="claw-gate-lede">{t('gate.lede')}</p>
        <label>
          {t('gate.token')}
          <input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <button type="submit">{t('gate.open')}</button>
        <p className="claw-gate-note">{t('gate.note')}</p>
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
  conversations,
  active,
  onOpen,
  onNew,
}: {
  readonly overview: Overview | undefined
  readonly conversations: readonly Conversation[]
  readonly active: string
  readonly onOpen: (id: string) => void
  readonly onNew: () => void
}) {
  const { t } = useI18n()
  // Newest first, and only the ones the owner has said something in.
  const listed = conversations.filter((conversation) => conversation.title !== undefined).reverse()
  return (
    <aside className="claw-rail">
      <header className="claw-brand">
        <span aria-hidden className="claw-mark" />
        <h1>LoopClaw</h1>
      </header>
      <button type="button" className="claw-new" onClick={onNew}>
        {t('conversation.new')}
      </button>
      {listed.length === 0 ? null : (
        <Surface title={t('conversations.title')} count={listed.length}>
          <ul className="claw-rows">
            {listed.map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  className="claw-row claw-row-button"
                  aria-current={conversation.id === active ? 'true' : undefined}
                  onClick={() => onOpen(conversation.id)}
                >
                  {conversation.title}
                </button>
              </li>
            ))}
          </ul>
        </Surface>
      )}
      {overview === undefined ? null : (
        <>
          <Surface title={t('agent.title')}>
            <Rows>
              <Row
                lead={<Dot tone="success" live />}
                title={t('agent.online')}
                meta={modelName(overview.model)}
              />
            </Rows>
          </Surface>
          <Surface title={t('channels.title')} count={overview.platforms.length + 1}>
            <Rows>
              <Row lead={<Dot tone="primary" />} title="WebChat" meta={t('channels.thisPage')} />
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
          <Surface title={t('schedules.title')} count={overview.schedules.length}>
            {overview.schedules.length === 0 ? (
              <Quiet>{t('schedules.none')}</Quiet>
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
  const { t } = useI18n()
  if (tools.length === 0) return null
  const failed = tools.some((tool) => tool.failed)
  return (
    <details className="claw-activity">
      <summary>
        {failed ? <Dot tone="destructive" /> : null}
        {tools.length === 1 ? t('activity.one') : t('activity.many', { count: tools.length })}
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
function Chat({
  token,
  model,
  chatId,
  initialThread,
  onThread,
}: {
  readonly token: string
  readonly model: string | undefined
  /** The id every post of this conversation carries, so its turns share one session agent. */
  readonly chatId: string
  /** The messages of a conversation the owner comes back to. */
  readonly initialThread: readonly ThreadMessage[] | undefined
  readonly onThread: (thread: ThreadMessage[]) => void
}) {
  const { t } = useI18n()
  const { thread, send, status, abort } = useAgent(WEBCHAT_API, {
    ...webchatAgentOptions(token),
    ...(initialThread === undefined ? {} : { initialThread }),
  })
  const [draft, setDraft] = useState('')
  useEffect(() => onThread(thread), [thread, onThread])
  // Keep the newest text in view while it streams; a reader who scrolled up is moved back down.
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' })
  }, [thread])
  const submit = (message: string): void => {
    if (message.trim() === '') return
    setDraft('')
    void send({ message, sessionId: chatId })
  }
  const streaming = status === 'streaming'
  const last = thread.at(-1)
  const waiting = streaming && (last?.role !== 'assistant' || textOf(last) === '')
  return (
    <main className="webchat">
      <ChatThread className="webchat-thread">
        {thread.length === 0 ? (
          <div className="claw-empty">
            <h2>{t('empty.title')}</h2>
            <p>{t('empty.lede')}</p>
            <ul>
              {FIRST_REQUESTS.map((request) => (
                <li key={request}>
                  <button type="button" onClick={() => setDraft(t(request))}>
                    {t(request)}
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
            {t('live.working')}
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

/** A conversation of this tab. It has no title until the owner says something in it. */
interface Conversation {
  readonly id: string
  readonly title: string | undefined
}

const newConversation = (): Conversation => ({ id: crypto.randomUUID(), title: undefined })

/**
 * The page behind the token: the rail and the conversation that is open. The conversations live in
 * the tab's memory and end with it, as the token does: with transcripts off the server keeps no
 * message in a file, and the page keeps none in the browser's storage either.
 */
function Shell({ token }: { readonly token: string }) {
  const overview = useOverview(token)
  const [conversations, setConversations] = useState<Conversation[]>(() => [newConversation()])
  const [active, setActive] = useState(() => conversations[0]!.id)
  const threads = useRef(new Map<string, ThreadMessage[]>())
  const startNew = (): void => {
    const fresh = newConversation()
    // A conversation nobody said anything in leaves no trace.
    setConversations((held) => [...held.filter((c) => c.title !== undefined), fresh])
    setActive(fresh.id)
  }
  const keep = useCallback(
    (thread: ThreadMessage[]): void => {
      threads.current.set(active, thread)
      const title = titleOf(thread)
      if (title === undefined) return
      setConversations((held) =>
        held.some((c) => c.id === active && c.title === undefined)
          ? held.map((c) => (c.id === active ? { ...c, title } : c))
          : held,
      )
    },
    [active],
  )
  return (
    <div className="claw">
      <Rail
        overview={overview}
        conversations={conversations}
        active={active}
        onOpen={setActive}
        onNew={startNew}
      />
      <Chat
        key={active}
        token={token}
        model={overview?.model}
        chatId={active}
        initialThread={threads.current.get(active)}
        onThread={keep}
      />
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
    <I18nProvider locale={readLocale()} catalogues={WEBCHAT_MESSAGES}>
      {token === undefined ? <TokenForm onToken={keep} /> : <Shell token={token} />}
    </I18nProvider>
  )
}
