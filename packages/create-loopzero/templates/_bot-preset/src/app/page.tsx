'use client'

import { AutopilotSwitch, NewBotDialog, type NewBotRequest, TeamRulesDialog } from 'loopzero-ui'
import { Metadata } from 'loopzero/client'
import { useState } from 'react'

import type { BotProfile, TeamView } from '../shared/bots'
import { BotScreen } from './components/BotScreen'
import { Gallery } from './components/Gallery'
import { Room } from './components/Room'
import { TeamList } from './components/TeamList'
import { useServer } from './hooks/use-server'
import { api } from './lib/api'

type Added = { handle: string }

/** The description is all a new bot starts with. Its voice and instructions come later, in Profile. */
function profileOf(request: NewBotRequest): BotProfile {
  const role = request.kind === 'description' ? request.description : ''
  return {
    name: request.name,
    face: request.face,
    role,
    voice: '',
    instructions: '',
    enabled: true,
  }
}

/**
 * The team. The list says who needs you and the open bot takes the rest of the window; on a phone
 * the two take turns.
 */
export default function Page() {
  const { data: team, error, refresh } = useServer<TeamView>('/bots')
  const [handle, setHandle] = useState<string>()
  /** What fills the window when it is not a bot. */
  const [place, setPlace] = useState<'gallery' | 'room'>()
  // Only matters on a phone, where the list and the open bot share the screen.
  const [inside, setInside] = useState(false)
  const [creating, setCreating] = useState(false)
  const [settings, setSettings] = useState(false)

  const bots = team?.bots ?? []
  const open = bots.find((one) => one.handle === handle) ?? bots[0]

  function show(next: string) {
    setPlace(undefined)
    setHandle(next)
    setInside(true)
  }

  function go(next: 'gallery' | 'room') {
    setPlace(next)
    setInside(true)
  }

  function back() {
    setPlace(undefined)
    setInside(false)
  }

  async function changeTeam(change: { rules?: string; autopilot?: boolean }) {
    await api('/team', 'PATCH', change)
    await refresh()
  }

  async function create(request: NewBotRequest) {
    const added = await api<Added>('/bots', 'POST', { profile: profileOf(request) })
    await refresh()
    show(added.handle)
  }

  return (
    <div className="flex h-full">
      <Metadata title="Bots" description="Your team of bots." />
      <nav
        aria-label="Team"
        className={`w-full shrink-0 flex-col border-border/40 md:flex md:w-80 md:border-r ${inside ? 'hidden' : 'flex'}`}
      >
        <TeamList
          bots={team?.bots}
          activeHandle={place === undefined ? open?.handle : undefined}
          browsing={place === 'gallery'}
          error={error}
          onRetry={() => void refresh()}
          onOpen={show}
          onBrowse={() => go('gallery')}
          onRoom={() => go('room')}
          onCreate={() => setCreating(true)}
          onSettings={() => setSettings(true)}
        />
      </nav>
      <main className={`min-w-0 flex-1 flex-col md:flex ${inside ? 'flex' : 'hidden'}`}>
        {place === 'room' ? (
          <Room team={bots} onBack={back} />
        ) : place === 'gallery' ? (
          <Gallery
            bots={bots}
            onBack={back}
            onAdd={async (id) => {
              await api('/bots', 'POST', { readyMade: id })
              await refresh()
            }}
          />
        ) : team === undefined || open === undefined ? (
          <p className="m-auto p-6 text-muted-foreground">
            {team === undefined ? '' : 'Create a bot, or add a ready-made one, to start.'}
          </p>
        ) : (
          <BotScreen
            key={open.handle}
            row={open}
            team={bots}
            model={team.model}
            onBack={() => setInside(false)}
            onTeamChange={refresh}
            onDeleted={async () => {
              setInside(false)
              setHandle(undefined)
              await refresh()
            }}
          />
        )}
      </main>
      <NewBotDialog
        open={creating}
        onOpenChange={setCreating}
        onCreate={create}
        labels={{ description: 'Say what it should do. You can change the details later.' }}
      />
      {team === undefined ? null : (
        <TeamRulesDialog
          open={settings}
          onOpenChange={setSettings}
          rules={team.rules}
          onSave={(rules) => changeTeam({ rules })}
        >
          <AutopilotSwitch
            checked={team.autopilot}
            onCheckedChange={(autopilot) => changeTeam({ autopilot })}
            description={
              team.autopilot
                ? 'Posts go out without waiting for you.'
                : 'Every post waits for your approval.'
            }
          />
        </TeamRulesDialog>
      )}
    </div>
  )
}
