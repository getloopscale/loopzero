import {
  AgentComposer,
  AgentErrorCard,
  ApprovalCard,
  BotFace,
  BotMessage,
  BotStatus,
  ChatMessage,
  Markdown,
  QuickActionChips,
} from 'loopzero-ui'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { BotRow, BotView } from '../../shared/bots'
import { findReadyMade } from '../../shared/ready-made'
import { useConversation } from '../hooks/use-conversation'
import { api } from '../lib/api'
import { doingIn, spokenOf } from '../lib/live'
import { toRenderable } from '../lib/renderable'
import { Entry } from './Entry'
import { ScrollRegion } from './ScrollRegion'

/** Within this distance of the end, a new message keeps the end in view. */
const NEAR_END_PX = 120

export function Conversation({
  row,
  bot,
  team,
  onChange,
}: {
  row: BotRow
  bot: BotView
  team: readonly BotRow[]
  onChange: () => Promise<void>
}) {
  const { profile } = row
  const [draft, setDraft] = useState('')
  const { live, streaming, answering, problem, say, stop, answer } = useConversation(
    bot.sessionId,
    onChange,
  )
  const reply = live.at(-1)?.role === 'assistant' ? live.at(-1) : undefined
  const doing = doingIn(reply)
  const spoken = live.map(spokenOf).filter((message) => message.parts.length > 0)
  const writing = doing === undefined && spoken.at(-1)?.role === 'assistant'
  // The server stores a turn while it runs, and `live` already shows it. Until it ends, the
  // conversation on screen is the one from before it.
  const stored = useRef(bot.entries.length)
  if (live.length === 0) stored.current = bot.entries.length
  const entries = bot.entries.slice(0, stored.current)
  const thinking = answering || (streaming && !writing) || row.state === 'working'

  const region = useRef<HTMLElement>(null)
  const atEnd = useRef(true)
  // Mounted is not seen: behind another tab, or behind the team list on a phone, it has no height.
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    const element = region.current
    if (element === null) return
    const onScroll = () => {
      if (element.clientHeight === 0) return
      atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END_PX
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    const size = new ResizeObserver(() => {
      setOnScreen(element.clientHeight > 0)
      if (atEnd.current) element.scrollTo({ top: element.scrollHeight })
    })
    size.observe(element)
    return () => {
      element.removeEventListener('scroll', onScroll)
      size.disconnect()
    }
  }, [])
  // Follow the reply, unless the owner scrolled up to read something older.
  useLayoutEffect(() => {
    if (atEnd.current) region.current?.scrollTo({ top: region.current.scrollHeight })
  }, [bot.entries.length, bot.requests.length, live, thinking])

  const { handle, unread } = row
  useEffect(() => {
    if (onScreen && unread > 0) void api(`/bots/${handle}/read`, 'POST').then(onChange)
    // `onChange` is new on every render; a new unread count is what asks for this.
  }, [handle, onScreen, unread])

  const ideas = (row.madeFrom === undefined ? undefined : findReadyMade(row.madeFrom))?.ideas ?? []

  // A message the server refused is in no conversation, so it goes back to the field.
  const sent = useRef('')
  const lastSaid = bot.entries.filter((one) => one.from === 'person').at(-1)?.text
  useEffect(() => {
    if (problem === undefined || sent.current === '' || lastSaid === sent.current) return
    const refused = sent.current
    sent.current = ''
    setDraft((now) => (now === '' ? refused : now))
  }, [problem, lastSaid])

  function submit(text: string) {
    const message = text.trim()
    if (message === '') return
    atEnd.current = true
    sent.current = message
    say(message)
    setDraft('')
  }

  return (
    <>
      <ScrollRegion ref={region} label={`Conversation with ${profile.name}`}>
        {entries.length === 0 && live.length === 0 ? (
          <div className="grid justify-items-center gap-3 py-12 text-center">
            <BotFace look={profile.face} seed={handle} size={128} />
            <p className="mt-2 font-semibold text-3xl tracking-tight">{profile.name}</p>
            <p className="max-w-md text-balance text-muted-foreground">{profile.role}</p>
            {profile.enabled && ideas.length > 0 ? (
              <QuickActionChips
                className="mt-4 max-w-xl"
                actions={ideas.map((idea) => ({ id: idea, label: idea }))}
                onSelect={submit}
              />
            ) : null}
          </div>
        ) : null}
        {entries.map((entry, index) => (
          <div key={entry.id} className="contents">
            <Entry entry={entry} profile={profile} team={team} />
            {index === bot.examples - 1 ? (
              <p className="flex items-center gap-3 text-muted-foreground text-xs before:h-px before:flex-1 before:bg-border/60 after:h-px after:flex-1 after:bg-border/60">
                Example. Your conversation starts here
              </p>
            ) : null}
          </div>
        ))}
        {spoken.map((message) =>
          message.role === 'user' ? (
            <ChatMessage key={message.id} className="break-words" message={toRenderable(message)} />
          ) : (
            <BotMessage
              key={message.id}
              name={profile.name}
              face={profile.face}
              mood={streaming ? 'writing' : undefined}
              message={toRenderable(message)}
            />
          ),
        )}
        {answering
          ? null
          : bot.requests.map((request) => (
              <div key={request.id} className="ml-11 grid gap-3">
                <article
                  aria-label={request.subject}
                  className="rounded-2xl border border-border bg-card p-5"
                >
                  <h3 className="mb-2 break-words font-semibold text-xl tracking-tight">
                    {request.subject}
                  </h3>
                  <Markdown source={request.preview} />
                </article>
                <ApprovalCard
                  severity="info"
                  title={request.question}
                  request={request.subject}
                  onApprove={() => answer(request.id, true)}
                  onDeny={() => answer(request.id, false)}
                />
              </div>
            ))}
        {thinking ? (
          <BotStatus
            name={profile.name}
            face={profile.face}
            mood="thinking"
            {...(doing === undefined ? {} : { detail: doing })}
          />
        ) : null}
        {problem === undefined ? null : (
          <AgentErrorCard kind="network" title="The reply did not finish" detail={problem} />
        )}
      </ScrollRegion>
      <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-2 pb-4 md:px-6">
        {profile.enabled ? (
          <AgentComposer
            value={draft}
            onValueChange={setDraft}
            onSubmit={submit}
            placeholder={
              bot.requests.length > 0
                ? `Answer above, or write to ${profile.name} to change it`
                : `Message ${profile.name}`
            }
            files={team
              .filter((one) => one.handle !== handle && one.profile.enabled)
              .map((one) => ({
                id: one.handle,
                label: one.profile.name,
                description: one.profile.role,
              }))}
            menuTitles={{ '@': 'Bots' }}
            running={streaming}
            onStop={stop}
          />
        ) : (
          <p className="text-center text-muted-foreground text-sm">
            {profile.name} is off. Turn it on in Profile to talk to it.
          </p>
        )}
      </div>
    </>
  )
}
