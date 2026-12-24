import { BotRoutineForm, BotRoutineList } from 'loopzero-ui'

import type { BotView } from '../../shared/bots'
import { api } from '../lib/api'
import { shortTime } from '../lib/time'
import { ScrollRegion } from './ScrollRegion'

/** What the bot does on its own, and when. */
export function Routines({ bot, onChange }: { bot: BotView; onChange: () => Promise<void> }) {
  const path = `/bots/${bot.handle}/routines`
  const call = async (target: string, method: string, body?: unknown) => {
    await api(target, method, body)
    await onChange()
  }
  return (
    <ScrollRegion label="Routines">
      <BotRoutineList
        routines={bot.routines.map(({ lastRun, ...routine }) => ({
          ...routine,
          startsOn: 'schedule' as const,
          ...(lastRun === undefined ? {} : { lastRun: { ...lastRun, at: shortTime(lastRun.at) } }),
        }))}
        onRun={(id) => call(`${path}/${id}`, 'POST')}
        onEnabledChange={(id, enabled) => call(`${path}/${id}`, 'PATCH', { enabled })}
        onRemove={(id) => call(`${path}/${id}`, 'DELETE')}
      />
      <div className="grid gap-4 border-border border-t pt-6">
        <BotRoutineForm onAdd={(routine) => call(path, 'POST', routine)} />
        <p className="text-muted-foreground text-sm">Routines run while this app is running.</p>
      </div>
    </ScrollRegion>
  )
}
