import { AgentComposer, AgentErrorCard, BotStatus } from 'loopzero-ui'
import { useEffect, useRef, useState } from 'react'

import type { BotRow, RoomView } from '../../shared/bots'
import { useSend } from '../hooks/use-send'
import { useServer } from '../hooks/use-server'
import { api } from '../lib/api'
import { Entry } from './Entry'
import { ScreenHeader } from './ScreenHeader'
import { ScrollRegion } from './ScrollRegion'

/** One conversation with the whole team. */
export function Room({ team, onBack }: { team: readonly BotRow[]; onBack: () => void }) {
  const { data: room, error: unread, refresh } = useServer<RoomView>('/room')
  const { busy, error, run } = useSend()
  const [draft, setDraft] = useState('')
  const region = useRef<HTMLElement>(null)
  const problem = error ?? unread
  const count = room?.entries.length

  useEffect(() => {
    region.current?.scrollTo({ top: region.current.scrollHeight })
  }, [count])

  function submit(text: string) {
    void run(async () => {
      await api('/room', 'POST', { text })
      setDraft('')
      await refresh()
    })
  }

  const on = team.filter((one) => one.profile.enabled)
  return (
    <>
      <ScreenHeader onBack={onBack}>
        <h2 className="flex-1 font-medium">Team room</h2>
      </ScreenHeader>
      <ScrollRegion ref={region} label="Team room">
        {count === 0 ? (
          <p className="py-12 text-balance text-center text-muted-foreground">
            Ask the whole team at once. Write @ and a name to hear only that bot.
          </p>
        ) : null}
        {room?.entries.map(({ handle, ...said }) => {
          const bot = team.find((one) => one.handle === handle)
          const from = handle === undefined ? ('person' as const) : ('bot' as const)
          const profile = bot?.profile ?? { ...FORMER, name: handle ?? '' }
          return <Entry key={said.id} entry={{ ...said, from }} profile={profile} team={team} />
        })}
        {on
          .filter((one) => room?.working.includes(one.handle))
          .map(({ handle, profile }) => (
            <BotStatus key={handle} name={profile.name} face={profile.face} mood="thinking" />
          ))}
        {problem === undefined ? null : (
          <AgentErrorCard kind="network" title="The room did not answer" detail={problem} />
        )}
      </ScrollRegion>
      <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-2 pb-4 md:px-6">
        <AgentComposer
          value={draft}
          onValueChange={setDraft}
          onSubmit={submit}
          placeholder="Message the team"
          disabled={busy}
          files={on.map((one) => ({
            id: one.handle,
            label: one.profile.name,
            description: one.profile.role,
          }))}
          menuTitles={{ '@': 'Bots' }}
        />
      </div>
    </>
  )
}

/** How a bot that left the team is still shown. */
const FORMER = {
  role: '',
  voice: '',
  instructions: '',
  face: { shape: 'round', color: 'blue' },
  enabled: false,
} as const
