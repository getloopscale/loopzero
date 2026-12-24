import { BotFace, Button, TopNav } from 'loopzero-ui'
import { useEffect, useState } from 'react'

import type { BotRow, BotView } from '../../shared/bots'
import { useServer } from '../hooks/use-server'
import { Connections } from './Connections'
import { Conversation } from './Conversation'
import { Profile } from './Profile'
import { Routines } from './Routines'
import { ScreenHeader } from './ScreenHeader'

const VIEWS = [
  { value: 'chat', label: 'Chat' },
  { value: 'routines', label: 'Routines' },
  { value: 'connections', label: 'Connections' },
  { value: 'profile', label: 'Profile' },
]

/** One bot: its conversation, what it does on its own and who it is. */
export function BotScreen({
  row,
  team,
  model,
  onBack,
  onTeamChange,
  onDeleted,
}: {
  row: BotRow
  team: readonly BotRow[]
  /** The model of a bot that names none. */
  model: string
  onBack: () => void
  onTeamChange: () => Promise<void>
  onDeleted: () => Promise<void>
}) {
  const [view, setView] = useState('chat')
  const { data: bot, error, refresh } = useServer<BotView>(`/bots/${row.handle}`)
  const { name, face } = row.profile

  async function changed() {
    await Promise.all([refresh(), onTeamChange()])
  }

  // The team list sees a routine finish first; the open conversation follows it at once.
  useEffect(() => {
    void refresh()
  }, [row.state, row.lastMessageAt, refresh])

  const views = (
    <TopNav.ModeSwitcher ariaLabel="View" value={view} onChange={setView} options={VIEWS} />
  )

  return (
    <>
      <ScreenHeader onBack={onBack}>
        <BotFace look={face} seed={row.handle} size={36} still />
        <h2 title={name} className="min-w-0 flex-1 truncate font-medium">
          {name}
        </h2>
        <div className="max-md:hidden">{views}</div>
      </ScreenHeader>
      <div className="flex justify-center border-border/40 border-b py-2 md:hidden">{views}</div>
      {bot === undefined ? (
        <div className="m-auto grid justify-items-center gap-3 p-6 text-muted-foreground text-sm">
          <p role={error === undefined ? 'status' : 'alert'}>{error ?? `Opening ${name}…`}</p>
          {error === undefined ? null : (
            <Button size="sm" variant="secondary" onClick={() => void refresh()}>
              Try again
            </Button>
          )}
        </div>
      ) : (
        <>
          {/* Kept mounted behind the other tabs, so looking at a routine does not stop a reply. */}
          <div hidden={view !== 'chat'} className="contents [&[hidden]]:hidden">
            <Conversation row={row} bot={bot} team={team} onChange={changed} />
          </div>
          {view === 'routines' ? <Routines bot={bot} onChange={changed} /> : null}
          {view === 'connections' ? <Connections row={row} bot={bot} onChange={changed} /> : null}
          {view === 'profile' ? (
            <Profile row={row} bot={bot} model={model} onChange={changed} onDeleted={onDeleted} />
          ) : null}
        </>
      )}
    </>
  )
}
