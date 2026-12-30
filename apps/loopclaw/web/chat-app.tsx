import { Button } from 'loopzero-ui/button'
import { Input } from 'loopzero-ui/input'
import { NativeSelect } from 'loopzero-ui/native-select'
import { Table } from 'loopzero-ui/table'
import { Textarea } from 'loopzero-ui/textarea'
import { useAgent, type UseAgentReturn } from 'loopzero-agents/client/react'
import { randomId } from 'loopzero-agents/client'
import { ChatThread } from 'loopzero-ui/chat-thread'
import { Markdown } from 'loopzero-ui/markdown'
import { I18nProvider, useI18n } from 'loopzero-ui'
import { MetaLine } from 'loopzero-ui/meta-line'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import { parseWidget } from '../src/canvas/widget-schema.js'
import { WEBCHAT_API, WEBCHAT_MARK, WEBCHAT_REWIND, webchatAgentOptions } from './agent-options.js'
import {
  ArrowUp,
  Bell,
  Bot,
  BrandMark,
  Check,
  Copy,
  CalendarClock,
  CircleArrowUp,
  Coins,
  Cpu,
  Gauge,
  History,
  Languages,
  Menu,
  MessageSquare,
  Moon,
  PanelLeft,
  Pencil,
  Puzzle,
  Radio,
  Reply,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Square,
  SquarePen,
  Sun,
  ThumbsDown,
  ThumbsUp,
} from './icons.js'
import { readLocale, writeLocale } from './locale-store.js'
import { WEBCHAT_MESSAGES } from './messages.js'
import {
  ComposerControls,
  type ComposerOffer,
  PickedFiles,
  useComposerPicks,
} from './composer-controls.js'
import { useUsd } from './currency.js'
import { DictationButton } from './dictation.js'
import { quoteMarkdown } from './quote.js'
import { type Overview, useOverview } from './overview.js'
import { isOperatorView, OperatorGate, OperatorPage, type OperatorView } from './operator-pages.js'
import { OWNER_SESSION, readOperatorToken, writeOperatorToken } from './operator-rpc.js'
import { Dot, PageHeader, Quiet, Row, Rows, Stats, Surface } from './surface.js'
import { useTheme } from './theme.js'
import { readToken, writeToken } from './token-store.js'
import {
  cancelPairing,
  holdsSession,
  redeemSignInTicket,
  takeSignInTicket,
  usePairing,
} from './browser-access.js'
import { TalkControl } from './talk.js'
import { WidgetView } from './widget-view.js'
import { WaitingCommands } from './waiting-commands.js'
import { ScheduledAnswers } from './scheduled-answers.js'

type ThreadMessage = UseAgentReturn['thread'][number]

/** What the main area shows: the conversation, one page about the instance, or an operator page (OC-153). */
type View = 'chat' | 'channels' | 'schedules' | OperatorView

/** The operator pages in the menu, in OpenClaw's Control UI order: each one's icon and label key. */
const OPERATOR_PLACES: readonly {
  readonly view: OperatorView
  readonly icon: ReactNode
  readonly label: string
}[] = [
  { view: 'overview', icon: <Gauge />, label: 'nav.op.overview' },
  { view: 'live-channels', icon: <Radio />, label: 'nav.op.channels' },
  { view: 'agents', icon: <Bot />, label: 'nav.op.agents' },
  { view: 'automations', icon: <CalendarClock />, label: 'nav.op.automations' },
  { view: 'sessions', icon: <History />, label: 'nav.op.sessions' },
  { view: 'usage', icon: <Coins />, label: 'nav.op.usage' },
  { view: 'approvals', icon: <ShieldCheck />, label: 'nav.op.approvals' },
  { view: 'devices', icon: <Smartphone />, label: 'nav.op.devices' },
  { view: 'notifications', icon: <Bell />, label: 'nav.op.notifications' },
  { view: 'logs', icon: <ScrollText />, label: 'nav.op.logs' },
  { view: 'config', icon: <SlidersHorizontal />, label: 'nav.op.config' },
  { view: 'models', icon: <Cpu />, label: 'nav.op.models' },
  { view: 'extensions', icon: <Puzzle />, label: 'nav.op.extensions' },
  { view: 'system', icon: <CircleArrowUp />, label: 'nav.op.system' },
  { view: 'dreaming', icon: <Moon />, label: 'nav.op.dreaming' },
]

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

/** The first thing the owner said in a thread: what the menu calls the conversation. */
function titleOf(thread: readonly ThreadMessage[]): string | undefined {
  const first = thread.find((message) => message.role === 'user')
  const text = first === undefined ? '' : textOf(first).trim()
  return text === '' ? undefined : text
}

/**
 * The pairing code, while pairing is on (OC-129): an owner approves it with `/pair <code>` in a
 * chat or `loopclaw browsers approve <code>`, and the page opens with a session of its own.
 */
function PairingPanel({ onPaired }: { readonly onPaired: () => void }) {
  const { t } = useI18n()
  const [attempt, setAttempt] = useState(0)
  const state = usePairing(onPaired, attempt)
  if (state.kind === 'off') return null
  return (
    <section className="claw-gate-pair" aria-live="polite">
      <p className="claw-gate-lede">{t('pair.lede')}</p>
      {state.kind === 'waiting' ? (
        <>
          <p className="claw-gate-code">{state.code}</p>
          <p className="claw-gate-note">{t('pair.how', { code: state.code })}</p>
        </>
      ) : (
        <>
          <p className="claw-gate-note">{state.message ?? t(`pair.${state.reason}`)}</p>
          <Button variant="secondary" size="sm" type="button" onClick={() => setAttempt((n) => n + 1)}>
            {t('pair.again')}
          </Button>
        </>
      )}
    </section>
  )
}

/** The token form: shown until the owner gives the WebChat token or the browser is paired. */
function TokenForm({
  onToken,
  onPaired,
  linkSpent,
}: {
  readonly onToken: (token: string) => void
  readonly onPaired: () => void
  /** The page was opened from a sign-in link the server no longer accepts. */
  readonly linkSpent: boolean
}) {
  const { t } = useI18n()
  const [value, setValue] = useState('')
  const submit = (event: { preventDefault(): void }): void => {
    event.preventDefault()
    // A pasted token often carries a trailing newline; the server compares the exact value.
    const token = value.trim()
    if (token === '') return
    cancelPairing()
    onToken(token)
  }
  return (
    <main className="claw-gate">
      <form className="claw-gate-sheet" onSubmit={submit}>
        <header className="claw-brand">
          <BrandMark size={28} />
          <h1>LoopClaw</h1>
        </header>
        {linkSpent ? (
          <p className="claw-turn-error" role="alert">
            {t('gate.linkSpent')}
          </p>
        ) : null}
        <PairingPanel onPaired={onPaired} />
        <p className="claw-gate-lede">{t('gate.lede')}</p>
        <label>
          {t('gate.token')}
          <Input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <Button type="submit">{t('gate.open')}</Button>
        <p className="claw-gate-note">{t('gate.note')}</p>
      </form>
    </main>
  )
}

/** A conversation of this tab. It has no title until the owner says something in it. */
interface Conversation {
  readonly id: string
  readonly title: string | undefined
}

const newConversation = (): Conversation => ({ id: randomId(), title: undefined })

/** One place in the menu: an icon, a name, and a count when there is one. */
function Place({
  icon,
  label,
  count,
  active,
  onClick,
}: {
  readonly icon: ReactNode
  readonly label: string
  readonly count?: number
  readonly active: boolean
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      className="claw-place"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      {icon}
      <span className="claw-place-label">{label}</span>
      {count === undefined ? null : <span className="claw-place-count">{count}</span>}
    </button>
  )
}

/** The menu: the places of the instance, a new chat, the conversations of the tab, and who is here. */
function Sidebar({
  overview,
  view,
  conversations,
  active,
  onView,
  onOpen,
  onNew,
  onHide,
}: {
  readonly overview: Overview | undefined
  readonly view: View
  readonly conversations: readonly Conversation[]
  readonly active: string
  readonly onView: (view: View) => void
  readonly onOpen: (id: string) => void
  readonly onNew: () => void
  readonly onHide: () => void
}) {
  const { t } = useI18n()
  // Newest first, and only the ones the owner has said something in.
  const listed = conversations.filter((conversation) => conversation.title !== undefined).reverse()
  const onFresh = view === 'chat' && conversations.find((c) => c.id === active)?.title === undefined
  return (
    <aside className="claw-side">
      <header className="claw-side-head">
        <span className="claw-brand">
          <BrandMark />
          <h1>LoopClaw</h1>
        </span>
        <Button variant="ghost" size="icon" type="button" aria-label={t('nav.hide')} onClick={onHide}>
          <PanelLeft />
        </Button>
      </header>
      <div className="claw-side-scroll">
        <nav aria-label={t('nav.assistant')}>
          <h2 className="claw-group">{t('nav.assistant')}</h2>
          <Place
            icon={<MessageSquare />}
            label={t('nav.chat')}
            active={view === 'chat' && !onFresh}
            onClick={() => onView('chat')}
          />
          <Place
            icon={<Radio />}
            label={t('nav.channels')}
            count={overview === undefined ? undefined : overview.platforms.length + 1}
            active={view === 'channels'}
            onClick={() => onView('channels')}
          />
          <Place
            icon={<CalendarClock />}
            label={t('nav.schedules')}
            count={overview === undefined ? undefined : overview.schedules.length}
            active={view === 'schedules'}
            onClick={() => onView('schedules')}
          />
        </nav>
        <nav aria-label={t('nav.operator')}>
          <h2 className="claw-group">{t('nav.operator')}</h2>
          {OPERATOR_PLACES.map((place) => (
            <Place
              key={place.view}
              icon={place.icon}
              label={t(place.label)}
              active={view === place.view}
              onClick={() => onView(place.view)}
            />
          ))}
        </nav>
        <nav aria-label={t('conversation.new')}>
          <h2 className="claw-group">{t('nav.conversations')}</h2>
          <Place
            icon={<SquarePen />}
            label={t('conversation.new')}
            active={onFresh}
            onClick={onNew}
          />
        </nav>
        <nav aria-label={t('nav.conversations')}>
          <h2 className="claw-group">{t('nav.recent')}</h2>
          {listed.length === 0 ? (
            <p className="claw-group-empty">{t('nav.none')}</p>
          ) : (
            listed.map((conversation) => (
              <button
                key={conversation.id}
                type="button"
                className="claw-recent"
                aria-current={view === 'chat' && conversation.id === active ? 'true' : undefined}
                onClick={() => onOpen(conversation.id)}
              >
                {conversation.title}
              </button>
            ))
          )}
        </nav>
      </div>
      <footer className="claw-side-foot">
        <span aria-hidden className="claw-avatar">
          {t('owner.name').slice(0, 2).toUpperCase()}
        </span>
        <span className="claw-owner">
          <span className="claw-owner-name">{t('owner.name')}</span>
          <span className="claw-owner-role">{t('owner.role')}</span>
        </span>
      </footer>
    </aside>
  )
}

/** The page's language on `<html lang>`, so screen readers and translation tools read it right (#58). */
function DocumentLanguage() {
  const { locale } = useI18n()
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  return null
}

/** The language switch, each language named in itself, kept for the tab. */
function LanguageSwitch() {
  const { t, locale, setLocale } = useI18n()
  const choose = (value: string): void => {
    writeLocale(value)
    setLocale(value)
  }
  return (
    <section className="claw-language" aria-label={t('settings.label')}>
      <h2 className="claw-hidden">{t('settings.label')}</h2>
      <label>
        <Languages />
        <span className="claw-hidden">{t('language.label')}</span>
        <NativeSelect size="sm" value={locale} onChange={(event) => choose(event.target.value)}>
          <option value="en">English</option>
          <option value="pt-BR">Português (Brasil)</option>
          <option value="sv">Svenska</option>
        </NativeSelect>
      </label>
    </section>
  )
}

/** The bar on top: the two halves of the page, where the owner is, what the agent runs on, and the page's own switches. */
function TopBar({
  overview,
  view,
  menuHidden,
  onView,
  onMenu,
}: {
  readonly overview: Overview | undefined
  readonly view: View
  readonly menuHidden: boolean
  readonly onView: (view: View) => void
  readonly onMenu: () => void
}) {
  const { t } = useI18n()
  const [mode, toggleMode] = useTheme()
  const onChat = view === 'chat'
  return (
    <header className="claw-top">
      {menuHidden ? (
        <Button variant="ghost" size="icon" type="button" aria-label={t('nav.show')} onClick={onMenu}>
          <Menu size={18} />
        </Button>
      ) : null}
      <div className="claw-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={onChat}
          className="claw-tab"
          onClick={() => onView('chat')}
        >
          {t('tab.chat')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!onChat}
          className="claw-tab"
          onClick={() => onView(onChat ? 'channels' : view)}
        >
          {t('tab.instance')}
        </button>
      </div>
      {onChat ? null : (
        <ol className="claw-crumbs">
          <li>{isOperatorView(view) ? t('crumb.operator') : t('crumb.instance')}</li>
          <li aria-current="page">
            {isOperatorView(view)
              ? t(OPERATOR_PLACES.find((place) => place.view === view)?.label ?? 'nav.operator')
              : view === 'channels'
                ? t('channels.title')
                : t('schedules.title')}
          </li>
        </ol>
      )}
      <div className="claw-top-tools">
        {overview === undefined ? null : (
          <span className="claw-now">
            <Dot tone="success" live />
            {t('status.online')}
            <span>{modelName(overview.model)}</span>
          </span>
        )}
        <LanguageSwitch />
        <Button
          variant="ghost"
          size="icon"
          type="button"
          aria-label={mode === 'dark' ? t('theme.toLight') : t('theme.toDark')}
          onClick={toggleMode}
        >
          {mode === 'dark' ? <Sun /> : <Moon />}
        </Button>
      </div>
    </header>
  )
}

/** The line under the page: what the instance is, in the mono face. */
function StatusBar({ overview }: { readonly overview: Overview | undefined }) {
  const { t } = useI18n()
  if (overview === undefined) return null
  const channels = overview.platforms.length + 1
  const jobs = overview.schedules.length
  return (
    <footer className="claw-status">
      <span className="claw-status-cell">
        <Dot tone="success" />
        {t('status.online')}
      </span>
      <span className="claw-status-cell">
        <Dot tone="primary" />
        {channels === 1 ? t('status.channels.one') : t('status.channels.many', { count: channels })}
      </span>
      <span className="claw-status-cell">
        <Dot />
        {jobs === 1 ? t('status.schedules.one') : t('status.schedules.many', { count: jobs })}
      </span>
      <span className="claw-status-cell claw-status-end">{overview.model}</span>
    </footer>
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

/**
 * Esc stops the streaming reply, as the stop button does (getloopscale/loopzero#73). A key a picker,
 * a dialog or an open disclosure already handled, or one pressed inside them, is theirs to close.
 */
function useStopOnEscape(running: boolean, onStop: () => void): void {
  useEffect(() => {
    if (!running) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('select, dialog, [role="dialog"], [role="menu"], details[open]') != null) return
      event.preventDefault()
      onStop()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [running, onStop])
}

/** Where the owner writes: a box that grows with the text, the model it goes to, and the send or stop button. */
function Composer({
  value,
  onValueChange,
  onSubmit,
  running,
  onStop,
  model,
  talk,
  controls,
  files,
  caret,
  dictation,
}: {
  /** The dictation button (#76), for an owner on a server that transcribes: where its text goes is the cursor. */
  readonly dictation?: { readonly token: string | undefined } | undefined
  /** Where to put the cursor, focused, after the page changed the text: a new object each time. */
  readonly caret?: { readonly at: number } | undefined
  /** The composer's pickers (#56), in the bar. */
  readonly controls?: ReactNode
  /** The files of the next message, over the text box. */
  readonly files?: ReactNode
  readonly value: string
  readonly onValueChange: (next: string) => void
  readonly onSubmit: (message: string) => void
  readonly running: boolean
  readonly onStop: () => void
  readonly model: string | undefined
  /** The talk control (OC-100), shown beside the send button when the server has talk mode on. */
  readonly talk?: ReactNode
}) {
  const { t } = useI18n()
  useStopOnEscape(running, onStop)
  const box = useRef<HTMLTextAreaElement>(null)
  const [ownCaret, setOwnCaret] = useState<{ readonly at: number }>()
  useEffect(() => {
    const target = ownCaret ?? caret
    if (target === undefined || box.current === null) return
    box.current.focus()
    box.current.setSelectionRange(target.at, target.at)
  }, [caret, ownCaret])
  // Dictated text goes where the cursor is, with a space before it when it follows a word.
  const insertAtCursor = (text: string): void => {
    const current = box.current?.value ?? value
    const from = box.current?.selectionStart ?? current.length
    const to = box.current?.selectionEnd ?? from
    const before = current.slice(0, from)
    const lead = before === '' || /\s$/.test(before) ? '' : ' '
    onValueChange(`${before}${lead}${text}${current.slice(to)}`)
    setOwnCaret({ at: before.length + lead.length + text.length })
  }
  return (
    <form
      className="claw-composer"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(value)
      }}
    >
      {files}
      <label>
        <span className="claw-hidden">{t('composer.label')}</span>
        <Textarea
          ref={box}
          rows={1}
          value={value}
          placeholder={t('composer.placeholder')}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends; Shift+Enter is a new line, and a composing key (an IME) is left alone.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            onSubmit(value)
          }} />
      </label>
      <div className="claw-composer-bar">
        {controls}
        {model === undefined ? null : (
          <span className="claw-composer-model">{modelName(model)}</span>
        )}
        {dictation === undefined ? null : (
          <DictationButton token={dictation.token} onText={insertAtCursor} />
        )}
        {talk}
        {running ? (
          <Button
            size="icon"
            type="button"
            className="claw-send"
            data-running
            aria-label={t('composer.stop')}
            title={t('composer.stopKey')}
            onClick={onStop}
          >
            <Square size={14} />
          </Button>
        ) : (
          <Button
            size="icon"
            type="submit"
            className="claw-send"
            aria-label={t('composer.send')}
            disabled={value.trim() === ''}
          >
            <ArrowUp />
          </Button>
        )}
      </div>
    </form>
  )
}

/** What the chat does once it reopens after a rewind: send the message again, or hand it back to edit. */
type AfterRewind = { readonly send: string } | { readonly draft: string } | undefined

/** Put `text` on the clipboard; outside a secure context, where the Clipboard API is absent, through a selection. */
async function copyText(text: string): Promise<void> {
  if (navigator.clipboard !== undefined) {
    await navigator.clipboard.writeText(text)
    return
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  try {
    if (!document.execCommand('copy')) throw new Error('the browser refused to copy')
  } finally {
    area.remove()
  }
}

/** The owner's mark on a reply (#75): written to the LoopClaw log, never sent to the model. */
type ReplyMark = 'good' | 'bad'

/** Write the mark on the chat's `reply`-th reply to the LoopClaw log. */
async function sendMark(
  token: string | undefined,
  chatId: string,
  reply: number,
  mark: ReplyMark | 'none',
): Promise<void> {
  const response = await fetch(WEBCHAT_MARK, {
    method: 'POST',
    headers: { ...webchatAgentOptions(token).headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: chatId, reply, mark }),
  })
  if (!response.ok) throw new Error(`the reply mark answered HTTP ${String(response.status)}`)
}

/** Ask the server to move the chat back to just before the owner's `beforeUserTurn`-th message (#61). */
async function rewindChat(
  token: string | undefined,
  chatId: string,
  beforeUserTurn: number,
): Promise<void> {
  const response = await fetch(WEBCHAT_REWIND, {
    method: 'POST',
    headers: { ...webchatAgentOptions(token).headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: chatId, beforeUserTurn }),
  })
  if (!response.ok) throw new Error(`rewind answered HTTP ${String(response.status)}`)
}

/**
 * The chat, reopened on a shorter thread after a retry or an edit (getloopscale/loopzero#61): the
 * server's session goes back first, then the thread here is cut at the same message, so what the
 * page shows and what the model is sent stay the same conversation.
 */
function Chat(props: {
  readonly token: string | undefined
  readonly model: string | undefined
  readonly chatId: string
  readonly initialThread: readonly ThreadMessage[] | undefined
  readonly onThread: (thread: ThreadMessage[]) => void
  readonly onReplyEnd?: () => void
  readonly initialMarks?: ReadonlyMap<string, ReplyMark> | undefined
  readonly onMarks?: (marks: ReadonlyMap<string, ReplyMark>) => void
}) {
  const { t } = useI18n()
  const [opened, setOpened] = useState<{
    readonly generation: number
    readonly thread: readonly ThreadMessage[] | undefined
    readonly after: AfterRewind
  }>({ generation: 0, thread: props.initialThread, after: undefined })
  const [failed, setFailed] = useState(false)
  const rewind = (thread: readonly ThreadMessage[], at: number, mode: 'retry' | 'edit'): void => {
    const owner = thread[at]
    if (owner === undefined || owner.role !== 'user') return
    const beforeUserTurn = thread
      .slice(0, at + 1)
      .filter((message) => message.role === 'user').length
    const text = textOf(owner)
    setFailed(false)
    rewindChat(props.token, props.chatId, beforeUserTurn).then(
      () =>
        setOpened((held) => ({
          generation: held.generation + 1,
          thread: thread.slice(0, at),
          after: mode === 'retry' ? { send: text } : { draft: text },
        })),
      () => setFailed(true),
    )
  }
  return (
    <ChatView
      key={opened.generation}
      {...props}
      initialThread={opened.thread}
      after={opened.after}
      onRewind={rewind}
      notice={
        failed ? (
          <p className="claw-turn-error" role="alert">
            {t('actions.rewindFailed')}
          </p>
        ) : null
      }
    />
  )
}

/** The chat itself: the thread of messages and the composer, over `useAgent`. */
function ChatView({
  token,
  model,
  offer,
  chatId,
  initialThread,
  onThread,
  onReplyEnd,
  after,
  onRewind,
  notice,
  initialMarks,
  onMarks,
}: {
  /** The owner's marks on this chat's replies, by message id (#75), as the tab last held them. */
  readonly initialMarks?: ReadonlyMap<string, ReplyMark> | undefined
  readonly onMarks?: ((marks: ReadonlyMap<string, ReplyMark>) => void) | undefined
  /** What the composer offers: attachments, models, efforts (#56). */
  readonly offer?: ComposerOffer
  /** What to do once open: resend the retried message, or put the edited one back in the composer. */
  readonly after: AfterRewind
  /** Go back before the owner's message at `at` in `thread`, to retry its reply or edit it. */
  readonly onRewind: (thread: readonly ThreadMessage[], at: number, mode: 'retry' | 'edit') => void
  readonly notice: ReactNode
  /** The WebChat token, or `undefined` when the browser holds a session cookie instead. */
  readonly token: string | undefined
  readonly model: string | undefined
  /** The id every post of this conversation carries, so its turns share one session agent. */
  readonly chatId: string
  /** The messages of a conversation the owner comes back to. */
  readonly initialThread: readonly ThreadMessage[] | undefined
  readonly onThread: (thread: ThreadMessage[]) => void
  /** Called once each time a reply stops streaming, however it ended. */
  readonly onReplyEnd?: (() => void) | undefined
}) {
  const { t } = useI18n()
  const { thread, send, status, abort, error } = useAgent(WEBCHAT_API, {
    ...webchatAgentOptions(token),
    ...(initialThread === undefined ? {} : { initialThread }),
  })
  const [draft, setDraft] = useState(after !== undefined && 'draft' in after ? after.draft : '')
  useEffect(() => onThread(thread), [thread, onThread])
  const wasStreaming = useRef(false)
  useEffect(() => {
    if (wasStreaming.current && status !== 'streaming') onReplyEnd?.()
    wasStreaming.current = status === 'streaming'
  }, [status, onReplyEnd])
  // A retried message goes out once, as this chat opens on the thread cut before it.
  const resent = useRef(false)
  useEffect(() => {
    if (resent.current || after === undefined || !('send' in after)) return
    resent.current = true
    void send({ message: after.send, sessionId: chatId })
  }, [after, chatId, send])
  // Keep the newest text in view while it streams; a reader who scrolled up is moved back down.
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' })
  }, [thread])
  const picks = useComposerPicks()
  const [caret, setCaret] = useState<{ readonly at: number }>()
  const [marks, setMarks] = useState<ReadonlyMap<string, ReplyMark>>(
    () => initialMarks ?? new Map(),
  )
  const [markFailed, setMarkFailed] = useState(false)
  const markReply = (message: ThreadMessage, index: number, mark: ReplyMark): void => {
    const next = new Map(marks)
    const cleared = marks.get(message.id) === mark
    if (cleared) next.delete(message.id)
    else next.set(message.id, mark)
    setMarks(next)
    onMarks?.(next)
    const reply = thread.slice(0, index + 1).filter((held) => held.role === 'assistant').length
    setMarkFailed(false)
    sendMark(token, chatId, reply, cleared ? 'none' : mark).catch(() => setMarkFailed(true))
  }
  const quote = (source: string): void => {
    const quoted = quoteMarkdown(source)
    setDraft((held) => quoted + held)
    setCaret({ at: quoted.length })
  }
  const submit = (message: string): void => {
    if (message.trim() === '') return
    setDraft('')
    const composer = picks.body()
    picks.clearFiles()
    void send({ message, sessionId: chatId, ...(composer === undefined ? {} : { composer }) })
  }
  const lastReply = [...thread].reverse().find((message) => message.role === 'assistant')
  const contextTokens = lastReply === undefined ? undefined : turnUsageOf(lastReply)?.tokens
  const streaming = status === 'streaming'
  const last = thread.at(-1)
  const waiting = streaming && (last?.role !== 'assistant' || textOf(last) === '')
  const composer = (
    <Composer
      value={draft}
      onValueChange={setDraft}
      onSubmit={submit}
      running={streaming}
      onStop={abort}
      caret={caret}
      dictation={offer?.dictation === true ? { token } : undefined}
      model={offer === undefined ? model : undefined}
      talk={<TalkControl token={token} chatId={chatId} />}
      controls={
        offer === undefined ? undefined : (
          <ComposerControls
            offer={offer}
            picks={picks}
            defaultModel={model}
            contextTokens={contextTokens}
          />
        )
      }
      files={<PickedFiles picks={picks} />}
    />
  )
  if (thread.length === 0) {
    // Nothing said yet: the composer is the page, with a few first requests under it.
    return (
      <main className="webchat claw-ready">
        <div className="claw-ready-inner">
          <h2>{t('empty.title')}</h2>
          {composer}
          <ul className="claw-requests">
            {FIRST_REQUESTS.map((request) => (
              <li key={request}>
                <button type="button" onClick={() => setDraft(t(request))}>
                  <MessageSquare size={18} />
                  {t(request)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </main>
    )
  }
  return (
    <main className="webchat">
      <ChatThread className="webchat-thread">
        <div className="webchat-column">
          {thread.map((message: ThreadMessage, index: number) => (
            <div key={message.id} className="claw-turn" data-from={message.role}>
              {message.role === 'assistant' ? (
                <p className="claw-turn-head">
                  <span aria-hidden className="claw-turn-mark">
                    <BrandMark size={16} />
                  </span>
                  <span className="claw-turn-name">LoopClaw</span>
                  {(replyModelOf(message) ?? model) === undefined ? null : (
                    <span className="claw-turn-model">
                      {modelName(replyModelOf(message) ?? model ?? '')}
                    </span>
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
              {message.role === 'assistant' ? <TurnUsage usage={turnUsageOf(message)} /> : null}
              <MessageActions
                message={message}
                busy={streaming}
                canRetry={message.role === 'assistant' && index === thread.length - 1}
                onRetry={() => onRewind(thread, lastOwnerIndex(thread), 'retry')}
                onEdit={() => onRewind(thread, index, 'edit')}
                onReply={() => quote(textOf(message))}
                mark={marks.get(message.id)}
                onMark={(mark) => markReply(message, index, mark)}
              />
            </div>
          ))}
          <ChatTotal turns={thread.map(turnUsageOf)} />
          {error === undefined || streaming ? null : <TurnError error={error} />}
          {notice}
          {markFailed ? (
            <p className="claw-turn-error" role="alert">
              {t('actions.markFailed')}
            </p>
          ) : null}
          {/* A browser holding the owner's session answers its shell commands here (#54). */}
          {token === undefined ? <WaitingCommands credential={OWNER_SESSION} /> : null}
          {/* What the jobs scheduled from this chat answered (#53). */}
          {token === undefined ? <ScheduledAnswers chatId={chatId} /> : null}
          {waiting ? (
            <p className="claw-live" role="status">
              <Dot tone="success" live />
              {t('live.working')}
            </p>
          ) : null}
          <div ref={end} />
        </div>
      </ChatThread>
      <footer className="webchat-composer">{composer}</footer>
    </main>
  )
}

/**
 * Under a message (#61): copy its Markdown source; on the last reply, retry it; on the owner's
 * message, edit and resend it. Retry and edit wait while a turn runs.
 */
function MessageActions({
  message,
  busy,
  canRetry,
  onRetry,
  onEdit,
  onReply,
  mark,
  onMark,
}: {
  /** The owner's mark on this reply (#75). */
  readonly mark?: ReplyMark | undefined
  readonly onMark: (mark: ReplyMark) => void
  readonly message: ThreadMessage
  readonly busy: boolean
  readonly canRetry: boolean
  readonly onRetry: () => void
  readonly onEdit: () => void
  /** Quote the message at the start of the composer (#74). */
  readonly onReply: () => void
}) {
  const { t } = useI18n()
  const [copied, setCopied] = useState<'yes' | 'failed' | undefined>()
  const source = textOf(message)
  if (source === '') return null
  const copy = (): void => {
    copyText(source).then(
      () => setCopied('yes'),
      () => setCopied('failed'),
    )
  }
  return (
    <div className="claw-message-actions" data-from={message.role}>
      <Button variant="ghost" size="icon" type="button" aria-label={t('actions.copy')} title={t('actions.copy')} onClick={copy}>
        {copied === 'yes' ? <Check /> : <Copy />}
      </Button>
      <Button variant="ghost" size="icon" type="button" aria-label={t('actions.reply')} title={t('actions.reply')} onClick={onReply}>
        <Reply />
      </Button>
      {message.role === 'user' ? (
        <Button
          variant="ghost"
          size="icon"
          type="button"
          aria-label={t('actions.edit')}
          title={t('actions.edit')}
          disabled={busy}
          onClick={onEdit}
        >
          <Pencil />
        </Button>
      ) : null}
      {message.role === 'assistant' ? (
        <>
          <Button
            variant="ghost"
            size="icon"
            type="button"
            aria-label={t('actions.markGood')}
            title={t('actions.markGood')}
            aria-pressed={mark === 'good'}
            data-marked={mark === 'good' ? '' : undefined}
            onClick={() => onMark('good')}
          >
            <ThumbsUp />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            type="button"
            aria-label={t('actions.markBad')}
            title={t('actions.markBad')}
            aria-pressed={mark === 'bad'}
            data-marked={mark === 'bad' ? '' : undefined}
            onClick={() => onMark('bad')}
          >
            <ThumbsDown />
          </Button>
        </>
      ) : null}
      {canRetry ? (
        <Button
          variant="ghost"
          size="icon"
          type="button"
          aria-label={t('actions.retry')}
          title={t('actions.retry')}
          disabled={busy}
          onClick={onRetry}
        >
          <RotateCcw />
        </Button>
      ) : null}
      <span className="claw-hidden" aria-live="polite">
        {copied === 'yes'
          ? t('actions.copied')
          : copied === 'failed'
            ? t('actions.copyFailed')
            : ''}
      </span>
    </div>
  )
}

/** Where the owner's last message is in `thread`, or -1. */
function lastOwnerIndex(thread: readonly ThreadMessage[]): number {
  for (let at = thread.length - 1; at >= 0; at -= 1) if (thread[at]!.role === 'user') return at
  return -1
}

/** What a finished reply took, from its `finish` metadata; each field only when the server sent it. */
export interface TurnUsageFigures {
  readonly tokens?: number
  readonly durationMs?: number
  readonly costUsd?: number
}

function finiteOr(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** The model a reply ran on, from its metadata: a pick in the composer differs from the instance's. */
function replyModelOf(message: ThreadMessage): string | undefined {
  const metadata = (message as { metadata?: unknown }).metadata
  if (message.role !== 'assistant' || typeof metadata !== 'object' || metadata === null)
    return undefined
  const { model } = metadata as { model?: unknown }
  return typeof model === 'string' && model !== '' ? model : undefined
}

export function turnUsageOf(message: ThreadMessage): TurnUsageFigures | undefined {
  const metadata = (message as { metadata?: unknown }).metadata
  if (message.role !== 'assistant' || typeof metadata !== 'object' || metadata === null)
    return undefined
  const { usage, durationMs, cost } = metadata as {
    usage?: { totalTokens?: unknown }
    durationMs?: unknown
    cost?: unknown
  }
  const figures = {
    ...(finiteOr(usage?.totalTokens) === undefined ? {} : { tokens: finiteOr(usage?.totalTokens) }),
    ...(finiteOr(durationMs) === undefined || durationMs === 0
      ? {}
      : { durationMs: finiteOr(durationMs) }),
    ...(finiteOr(cost) === undefined ? {} : { costUsd: finiteOr(cost) }),
  }
  return Object.keys(figures).length === 0 ? undefined : figures
}

/** A dollar amount at three significant digits, so a fraction of a cent still reads (#57). */
/** Under a reply: its tokens, how long it took and, when the turn was priced, its cost (#57). */
function TurnUsage({ usage }: { readonly usage: TurnUsageFigures | undefined }) {
  const { t, formatNumber } = useI18n()
  const usd = useUsd()
  if (usage === undefined) return null
  const parts = [
    ...(usage.tokens === undefined
      ? []
      : [t('usage.tokens', { count: formatNumber(usage.tokens) })]),
    ...(usage.durationMs === undefined
      ? []
      : [
          t('usage.seconds', {
            seconds: formatNumber(usage.durationMs / 1000, { maximumFractionDigits: 1 }),
          }),
        ]),
    ...(usage.costUsd === undefined ? [] : [usd(usage.costUsd)]),
  ]
  return (
    <p className="claw-turn-usage">
      <MetaLine items={parts} />
    </p>
  )
}

/** The chat's tokens and cost so far; the cost only counts replies that were priced, and says so. */
function ChatTotal({ turns }: { readonly turns: readonly (TurnUsageFigures | undefined)[] }) {
  const { t, formatNumber } = useI18n()
  const usd = useUsd()
  const counted = turns.filter((turn): turn is TurnUsageFigures => turn !== undefined)
  if (counted.length < 2) return null
  const tokens = counted.reduce((sum, turn) => sum + (turn.tokens ?? 0), 0)
  const priced = counted.filter((turn) => turn.costUsd !== undefined)
  const cost = priced.reduce((sum, turn) => sum + (turn.costUsd ?? 0), 0)
  const unpriced = counted.length - priced.length
  return (
    <p className="claw-chat-total">
      <MetaLine
        className="justify-center"
        items={[
          t('usage.chatTokens', { count: formatNumber(tokens) }),
          priced.length > 0 && usd(cost),
          unpriced > 0 && t('usage.unpriced', { count: unpriced }),
        ]}
      />
    </p>
  )
}

/** The hint for each code a failed turn can carry (`src/webchat/create-run.ts`). */
const TURN_ERROR_HINTS: Readonly<Record<string, string>> = {
  provider_auth_failed: 'error.hint.key',
  provider_quota_exceeded: 'error.hint.credit',
  provider_rate_limited: 'error.hint.rate',
  provider_model_unavailable: 'error.hint.model',
  provider_context_too_long: 'error.hint.context',
}

/** What to tell the owner about a failed turn: the fix its code names, or where its details are. */
export function turnErrorHint(error: Error): string {
  const code = (error as { code?: unknown }).code
  return (typeof code === 'string' ? TURN_ERROR_HINTS[code] : undefined) ?? 'error.hint.log'
}

/**
 * A turn that failed, in the thread where the owner is looking (getloopscale/loopzero#48). The
 * server masks the provider's text, which can name a host or a path, and sends a code; the code says
 * what to fix, or the page points to the server log. The next message clears it.
 */
function TurnError({ error }: { readonly error: Error }) {
  const { t } = useI18n()
  return (
    <div className="claw-turn-error" role="alert">
      <p className="claw-turn-error-title">
        <Dot tone="destructive" />
        {t('error.title')}
      </p>
      <p className="claw-turn-error-hint">{t(turnErrorHint(error))}</p>
    </div>
  )
}

/** Where the agent answers: this page, and each platform the configuration connects. */
function ChannelsPage({ overview }: { readonly overview: Overview }) {
  const { t } = useI18n()
  return (
    <main className="claw-page">
      <PageHeader title={t('channels.title')} lede={t('channels.lede')} />
      <Surface label={t('channels.title')}>
        <Stats
          items={[
            { label: t('channels.connected'), value: overview.platforms.length + 1 },
            { label: t('channels.model'), value: modelName(overview.model) },
          ]}
        />
      </Surface>
      <Surface title={t('channels.list')} count={overview.platforms.length + 1}>
        <Rows>
          <Row
            lead={<Dot tone="primary" />}
            title="WebChat"
            meta={t('channels.thisPage')}
            trail={t('channels.live')}
          />
          {overview.platforms.map((platform) => (
            <Row
              key={platform}
              lead={<Dot tone="success" />}
              title={platformName(platform)}
              meta={platform}
              trail={t('channels.live')}
            />
          ))}
        </Rows>
      </Surface>
    </main>
  )
}

/** What the agent does by itself: each job, its cron expression and its time zone. */
function SchedulesPage({ overview }: { readonly overview: Overview }) {
  const { t } = useI18n()
  return (
    <main className="claw-page">
      <PageHeader title={t('schedules.title')} lede={t('schedules.lede')} />
      <Surface title={t('schedules.list')} count={overview.schedules.length}>
        {overview.schedules.length === 0 ? (
          <Quiet>{t('schedules.none')}</Quiet>
        ) : (
          <Table.Container>
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t('schedules.name')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('schedules.when')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('schedules.zone')}</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {overview.schedules.map((job) => (
                  <Table.Row key={job.id}>
                    <Table.Cell>{job.name ?? job.id}</Table.Cell>
                    <Table.Cell className="claw-mono">{job.cron}</Table.Cell>
                    <Table.Cell className="claw-mono">{job.timezone ?? 'UTC'}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </Table.Container>
        )}
      </Surface>
    </main>
  )
}

/** Whether the window is wide enough to keep the menu beside the page. */
function isWide(): boolean {
  return typeof matchMedia !== 'function' || matchMedia('(min-width: 900px)').matches
}

/** The operator page the URL's hash names, or the conversation. */
function operatorViewOfHash(): View {
  const named = location.hash.slice(1)
  return isOperatorView(named) ? named : 'chat'
}

/**
 * The page behind the token: the menu, the bar on top, the conversation or a page of the instance,
 * and the status line. The conversations live in the tab's memory and end with it, as the token
 * does: with transcripts off the server keeps no message in a file, and the page keeps none in the
 * browser's storage either.
 */
function Shell({ token }: { readonly token: string | undefined }) {
  const { t } = useI18n()
  // Read again when a reply ends and when a page listing what it holds opens (a reply may schedule a job).
  const [overviewVersion, setOverviewVersion] = useState(0)
  const refreshOverview = useCallback(() => setOverviewVersion((version) => version + 1), [])
  const overview = useOverview(token, overviewVersion)
  const [view, setView] = useState<View>(operatorViewOfHash)
  // A notification's link names an operator page in the hash (`/webchat#approvals`), as does a click that lands on an open panel.
  useEffect(() => {
    const follow = (): void => {
      const named = operatorViewOfHash()
      if (named !== 'chat') setView(named)
    }
    addEventListener('hashchange', follow)
    return () => removeEventListener('hashchange', follow)
  }, [])
  const [operatorToken, setOperatorToken] = useState(readOperatorToken)
  const keepOperatorToken = (value: string | undefined): void => {
    writeOperatorToken(value)
    setOperatorToken(value)
  }
  // A browser holding an owner's session reaches the operator pages with it, no token typed (#55);
  // the gate comes back only when the instance refused that session or a typed token.
  const [sessionRefused, setSessionRefused] = useState(false)
  const operatorCredential =
    operatorToken ?? (token === undefined && !sessionRefused ? OWNER_SESSION : undefined)
  const forgetOperatorToken = useCallback(() => {
    if (readOperatorToken() === undefined) setSessionRefused(true)
    writeOperatorToken(undefined)
    setOperatorToken(undefined)
  }, [])
  const [menu, setMenu] = useState(isWide)
  const [conversations, setConversations] = useState<Conversation[]>(() => [newConversation()])
  const [active, setActive] = useState(() => conversations[0]!.id)
  const threads = useRef(new Map<string, ThreadMessage[]>())
  const marks = useRef(new Map<string, ReadonlyMap<string, ReplyMark>>())
  // On a narrow window the menu lies over the page, so a choice in it closes it.
  const settle = (): void => {
    if (!isWide()) setMenu(false)
  }
  const show = (next: View): void => {
    // A page of the instance needs the overview; without one the tab leads nowhere. An operator
    // page reads the instance itself, behind the control token.
    setView(next === 'chat' || isOperatorView(next) || overview !== undefined ? next : 'chat')
    if (next === 'schedules' || next === 'channels') refreshOverview()
    settle()
  }
  const open = (id: string): void => {
    setActive(id)
    setView('chat')
    settle()
  }
  const startNew = (): void => {
    const fresh = newConversation()
    // A conversation nobody said anything in leaves no trace.
    setConversations((held) => [...held.filter((c) => c.title !== undefined), fresh])
    open(fresh.id)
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
    <div className="claw" data-menu={menu ? 'open' : 'hidden'}>
      {menu ? (
        <>
          <Sidebar
            overview={overview}
            view={view}
            conversations={conversations}
            active={active}
            onView={show}
            onOpen={open}
            onNew={startNew}
            onHide={() => setMenu(false)}
          />
          <button
            type="button"
            className="claw-scrim"
            aria-label={t('nav.close')}
            onClick={() => setMenu(false)}
          />
        </>
      ) : null}
      <div className="claw-body">
        <TopBar
          overview={overview}
          view={view}
          menuHidden={!menu}
          onView={show}
          onMenu={() => setMenu(true)}
        />
        {isOperatorView(view) ? (
          operatorCredential === undefined ? (
            <OperatorGate onToken={keepOperatorToken} />
          ) : (
            <OperatorPage view={view} token={operatorCredential} onRefused={forgetOperatorToken} />
          )
        ) : view === 'channels' && overview !== undefined ? (
          <ChannelsPage overview={overview} />
        ) : view === 'schedules' && overview !== undefined ? (
          <SchedulesPage overview={overview} />
        ) : (
          <Chat
            key={active}
            token={token}
            model={overview?.model}
            {...(overview?.composer === undefined ? {} : { offer: overview.composer })}
            chatId={active}
            initialThread={threads.current.get(active)}
            onThread={keep}
            onReplyEnd={refreshOverview}
            initialMarks={marks.current.get(active)}
            onMarks={(next) => marks.current.set(active, next)}
          />
        )}
        <StatusBar overview={overview} />
      </div>
    </div>
  )
}

/** Who the page talks to the server as: the WebChat token, or the session cookie this browser holds. */
type Access = { readonly kind: 'token'; readonly token: string } | { readonly kind: 'session' }

/**
 * The WebChat page: the token form first, then the chat, with the token kept for the tab (FR-008,
 * FR-009). A browser that holds a session cookie (paired by code, or opened as a Telegram Mini App)
 * skips the form; while pairing is on the form also shows a code an owner can approve (OC-129).
 */
export function ChatApp() {
  // Read once: a `loopclaw open` link's ticket, already gone from the address bar (#60).
  const [ticket] = useState(takeSignInTicket)
  const [linkSpent, setLinkSpent] = useState(false)
  const [access, setAccess] = useState<Access | 'checking' | 'gate'>(() => {
    const token = readToken()
    return token === undefined || ticket !== undefined ? 'checking' : { kind: 'token', token }
  })
  useEffect(() => {
    if (access !== 'checking') return
    const signIn = async (): Promise<boolean> => {
      if (ticket !== undefined) {
        if (await redeemSignInTicket(ticket)) return true
        setLinkSpent(true)
      }
      return holdsSession()
    }
    signIn()
      .then((held) => {
        const token = readToken()
        setAccess(
          held ? { kind: 'session' } : token === undefined ? 'gate' : { kind: 'token', token },
        )
      })
      .catch(() => setAccess('gate'))
  }, [access, ticket])
  const keep = (value: string): void => {
    writeToken(value)
    setAccess({ kind: 'token', token: value })
  }
  const paired = useCallback(() => setAccess({ kind: 'session' }), [])
  return (
    <I18nProvider locale={readLocale()} catalogues={WEBCHAT_MESSAGES}>
      <DocumentLanguage />
      {access === 'checking' ? null : access === 'gate' ? (
        <TokenForm onToken={keep} onPaired={paired} linkSpent={linkSpent} />
      ) : (
        <Shell token={access.kind === 'token' ? access.token : undefined} />
      )}
    </I18nProvider>
  )
}
