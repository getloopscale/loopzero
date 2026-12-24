import { Badge, BotRoutineForm, BotRoutineList } from 'loopzero-ui'

import type { BotView, RoutineRun } from '../../shared/bots'
import { api } from '../lib/api'
import { shortTime } from '../lib/time'
import { ScrollRegion } from './ScrollRegion'

const OUTCOME = {
  running: { variant: 'default', label: 'Running' },
  done: { variant: 'success', label: 'Done' },
  failed: { variant: 'destructive', label: 'Failed' },
} as const satisfies Record<RoutineRun['state'], unknown>

/** What the bot does on its own, and when. */
export function Routines({ bot, onChange }: { bot: BotView; onChange: () => Promise<void> }) {
  const path = `/bots/${bot.handle}/routines`
  const call = async (target: string, method: string, body?: unknown) => {
    await api(target, method, body)
    await onChange()
  }
  const history = bot.routines
    .flatMap((one) => one.runs.map((run) => ({ ...run, id: one.id, instruction: one.instruction })))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 20)
  return (
    <ScrollRegion label="Routines">
      <BotRoutineList
        routines={bot.routines.map(({ runs: [last], link, ...routine }) => ({
          ...routine,
          ...(link === undefined
            ? { startsOn: 'schedule' as const }
            : { startsOn: 'webhook' as const, webhookUrl: window.location.origin + link }),
          ...(last === undefined ? {} : { lastRun: { ...last, at: shortTime(last.at) } }),
        }))}
        onRun={(id) => call(`${path}/${id}`, 'POST')}
        onEnabledChange={(id, enabled) => call(`${path}/${id}`, 'PATCH', { enabled })}
        onRemove={(id) => call(`${path}/${id}`, 'DELETE')}
      />
      <div className="grid gap-4 border-border border-t pt-6">
        <BotRoutineForm
          onAdd={(routine) => call(path, 'POST', routine)}
          onAddTriggered={({ instruction }) => call(path, 'POST', { instruction })}
        />
        <p className="text-muted-foreground text-sm">Routines run while this app is running.</p>
      </div>
      {history.length === 0 ? null : (
        <section aria-label="History" className="grid gap-3 border-border border-t pt-6">
          <h3 className="font-medium">History</h3>
          <ul className="grid gap-3 text-sm">
            {history.map((run) => (
              <li key={run.id + run.at} className="flex min-w-0 items-start gap-3">
                <Badge size="sm" variant={OUTCOME[run.state].variant}>
                  {OUTCOME[run.state].label}
                </Badge>
                <div className="min-w-0 flex-1 break-words">
                  <p>{run.instruction}</p>
                  {run.error === undefined ? null : (
                    <p className="text-muted-foreground">{run.error}</p>
                  )}
                </div>
                <time dateTime={run.at} className="shrink-0 text-muted-foreground">
                  {shortTime(run.at)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      )}
    </ScrollRegion>
  )
}
