import { BotMemoryList, BotProfileForm, DeleteBotButton, FormField, Input } from 'loopzero-ui'
import { useState } from 'react'

import type { BotRow, BotView } from '../../shared/bots'
import { api } from '../lib/api'
import { shortTime } from '../lib/time'
import { ScrollRegion } from './ScrollRegion'

/** Who the bot is, what it remembers, and the way out. */
export function Profile({
  row,
  bot,
  model,
  onChange,
  onDeleted,
}: {
  row: BotRow
  bot: BotView
  /** The model of a bot that names none. */
  model: string
  onChange: () => Promise<void>
  onDeleted: () => Promise<void>
}) {
  const [ownModel, setOwnModel] = useState(row.profile.model ?? '')
  const path = `/bots/${bot.handle}`
  const call = async (target: string, method: string, body?: unknown) => {
    await api(target, method, body)
    await onChange()
  }
  return (
    <ScrollRegion label="Profile">
      <BotProfileForm
        defaultValue={row.profile}
        onSave={(profile) => call(path, 'PUT', { ...profile, model: ownModel })}
      >
        <FormField>
          <FormField.Label>Model</FormField.Label>
          <FormField.Control>
            <Input
              value={ownModel}
              onChange={(event) => setOwnModel(event.target.value)}
              placeholder={model}
              maxLength={200}
              spellCheck={false}
              autoCapitalize="none"
            />
          </FormField.Control>
          <FormField.Hint>Leave it empty to use the model of the app.</FormField.Hint>
        </FormField>
      </BotProfileForm>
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
