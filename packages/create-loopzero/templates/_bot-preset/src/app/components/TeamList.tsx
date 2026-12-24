import { BotRoster, type BotSummary, Button } from 'loopzero-ui'
import { LayoutGrid, MessagesSquare, Plus, Settings2 } from 'lucide-react'

import type { BotRow } from '../../shared/bots'
import { plainText } from '../lib/plain-text'
import { shortTime } from '../lib/time'

function summaryOf(row: BotRow): BotSummary {
  const { name, role, face, enabled } = row.profile
  return {
    handle: row.handle,
    name,
    role,
    face,
    enabled,
    ...(row.state === 'idle' ? {} : { mood: row.state === 'waiting' ? 'waiting' : 'thinking' }),
    // One line of text, without the marks of Markdown.
    lastMessage: row.lastMessage === undefined ? undefined : plainText(row.lastMessage),
    lastMessageAt: shortTime(row.lastMessageAt),
    unread: row.state === 'waiting' ? Math.max(1, row.unread) : row.unread,
  }
}

/** The team: who is there, who is working and who needs an answer. */
export function TeamList({
  bots,
  activeHandle,
  browsing,
  error,
  onRetry,
  onOpen,
  onBrowse,
  onRoom,
  onCreate,
  onSettings,
}: {
  bots: BotRow[] | undefined
  activeHandle: string | undefined
  browsing: boolean
  error: string | undefined
  onRetry: () => void
  onOpen: (handle: string) => void
  onBrowse: () => void
  onRoom: () => void
  onCreate: () => void
  onSettings: () => void
}) {
  return (
    <>
      <div className="flex h-16 shrink-0 items-center gap-1 px-4">
        <h1 className="flex-1 font-semibold text-xl tracking-tight">Bots</h1>
        <Button
          variant="ghost"
          size="icon"
          className="max-md:size-11!"
          aria-label="Team room"
          title="Team room"
          onClick={onRoom}
        >
          <MessagesSquare />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="max-md:size-11!"
          aria-label="Ready-made bots"
          title="Ready-made bots"
          aria-pressed={browsing}
          onClick={onBrowse}
        >
          <LayoutGrid />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="max-md:size-11!"
          aria-label="Team rules"
          title="Team rules"
          onClick={onSettings}
        >
          <Settings2 />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="max-md:size-11!"
          aria-label="New bot"
          title="New bot"
          onClick={onCreate}
        >
          <Plus />
        </Button>
      </div>
      <BotRoster
        className="min-h-0 flex-1 overflow-y-auto p-2"
        bots={(bots ?? []).map(summaryOf)}
        loading={bots === undefined && error === undefined}
        error={bots === undefined ? error : undefined}
        onRetry={onRetry}
        activeHandle={activeHandle}
        onSelect={onOpen}
        emptyAction={
          <Button size="sm" onClick={onCreate}>
            New bot
          </Button>
        }
      />
    </>
  )
}
