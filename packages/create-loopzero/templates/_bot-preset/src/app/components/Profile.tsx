import { BotMemoryList, BotProfileForm, DeleteBotButton } from 'loopzero-ui'

import type { BotRow, BotView } from '../../shared/bots'
import { api } from '../lib/api'
import { shortTime } from '../lib/time'
import { ScrollRegion } from './ScrollRegion'

/** Who the bot is, what it remembers, and the way out. */
export function Profile({
  row,
  bot,
  onChange,
  onDeleted,
}: {
  row: BotRow
  bot: BotView
  onChange: () => Promise<void>
  onDeleted: () => Promise<void>
}) {
  const path = `/bots/${bot.handle}`
  const call = async (target: string, method: string, body?: unknown) => {
    await api(target, method, body)
    await onChange()
  }
  return (
    <ScrollRegion label="Profile">
      <BotProfileForm defaultValue={row.profile} onSave={(profile) => call(path, 'PUT', profile)} />
      <section aria-label="Memory" className="border-border border-t pt-6">
        <h3 className="font-medium">Memory</h3>
        <BotMemoryList
          memories={bot.memories.map((one) => ({ ...one, learnedAt: shortTime(one.learnedAt) }))}
          onEdit={(id, text) => call(`${path}/memories/${id}`, 'PATCH', { text })}
          onForget={(id) => call(`${path}/memories/${id}`, 'DELETE')}
        />
      </section>
      <div className="border-border border-t pt-6">
        <DeleteBotButton
          botName={row.profile.name}
          onDelete={async () => {
            await api(path, 'DELETE')
            await onDeleted()
          }}
        />
      </div>
    </ScrollRegion>
  )
}
