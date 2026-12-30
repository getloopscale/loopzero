import { useI18n } from 'loopzero-ui'
import { Button } from 'loopzero-ui/button'
import { MetaLine } from 'loopzero-ui/meta-line'
import { useCallback, useState } from 'react'

import { LIVE_MS, Loaded, Notice, type PageProps, when } from './operator-kit.js'
import { callOperator, type OperatorResult, useOperatorRead } from './operator-rpc.js'
import { Dot, PageHeader, Quiet, Row, Rows, Stats, Surface, type Tone } from './surface.js'

/** A run as `dreaming.status` and `dreaming.run` answer it (`loopzero-agents/dreaming`'s report). */
interface DreamRun {
  readonly id: string
  readonly trigger: string
  readonly dryRun: boolean
  readonly status: 'ok' | 'degraded' | 'skipped' | 'failed'
  readonly reason?: string
  readonly error?: string
  readonly startedAt: string
  readonly tracesRead: number
  readonly tracesUsed: number
  readonly promoted: readonly { readonly text: string; readonly score: number; readonly traces: number; readonly sessions: number }[]
  readonly rejected: Readonly<Record<string, number>>
  readonly undoneAt?: string
}

interface DreamingRead {
  readonly enabled: boolean
  readonly schedule: string
  readonly timezone?: string
  readonly nextRunAt?: number
  readonly running: boolean
  readonly model: boolean
  readonly recentRuns: readonly DreamRun[]
}

interface DiaryRead {
  readonly entries: readonly { readonly runId: string; readonly text: string }[]
}

const TONE: Record<DreamRun['status'], Tone> = { ok: 'success', degraded: 'warning', skipped: 'neutral', failed: 'destructive' }

/**
 * Dreaming (OC-153): the switch, the schedule and the next run, a run or a preview on demand, the
 * kept runs with what each saved and left out, undo of a run, and the Dream Diary
 * (`dreaming.status`, `dreaming.run`, `dreaming.setEnabled`, `dreaming.undo`, `doctor.memory.dreamDiary`).
 */
export function DreamingPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  // An instance without memory serves none of the dreaming methods.
  const served = useOperatorRead(useCallback(() => callOperator<{ methods: string[] }>(token, 'commands.list'), [token]))
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.dreaming.title')} lede={t('operator.dreaming.lede')} />
      <Loaded result={served.result} onRefused={onRefused} offKey="operator.dreaming.off">
        {({ methods }) =>
          methods.includes('dreaming.status') ? (
            <Dreaming token={token} onRefused={onRefused} />
          ) : (
            <Surface label={t('operator.dreaming.state')}>
              <Quiet>{t('operator.dreaming.off')}</Quiet>
            </Surface>
          )
        }
      </Loaded>
    </main>
  )
}

/** The blocks of the page, on an instance that dreams. */
function Dreaming({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const status = useOperatorRead(useCallback(() => callOperator<DreamingRead>(token, 'dreaming.status'), [token]), LIVE_MS)
  const diary = useOperatorRead(useCallback(() => callOperator<DiaryRead>(token, 'doctor.memory.dreamDiary', { limit: 10 }), [token]))
  const [notice, setNotice] = useState<string>()
  const [busy, setBusy] = useState(false)
  const settle = (result: OperatorResult<unknown>, done: string): void => {
    setNotice(result.ok ? done : result.message)
    status.reload()
    diary.reload()
  }
  const run = async (dryRun: boolean): Promise<void> => {
    setBusy(true)
    const result = await callOperator<{ report: DreamRun }>(token, 'dreaming.run', { dryRun })
    setBusy(false)
    if (!result.ok) return settle(result, '')
    const { report } = result.payload
    const summary = t(dryRun ? 'operator.dreaming.previewed' : 'operator.dreaming.ran', {
      status: report.status,
      saved: String(report.promoted.length),
      used: String(report.tracesUsed),
    })
    const would = dryRun && report.promoted.length > 0 ? ` ${report.promoted.map((entry) => `“${entry.text}”`).join(' ')}` : ''
    settle(result, `${summary}${report.reason === undefined ? '' : ` (${report.reason})`}${would}`)
  }
  const undo = async (runId: string): Promise<void> => {
    const result = await callOperator<{ removed: number }>(token, 'dreaming.undo', { runId })
    settle(result, t('operator.dreaming.undone', { id: runId, removed: result.ok ? String(result.payload.removed) : '0' }))
  }
  const toggle = async (enabled: boolean): Promise<void> => {
    const result = await callOperator(token, 'dreaming.setEnabled', { enabled })
    settle(result, t(enabled ? 'operator.dreaming.enabledNow' : 'operator.dreaming.disabledNow'))
  }
  return (
    <>
      <Notice text={notice} />
      <Loaded result={status.result} onRefused={onRefused} offKey="operator.dreaming.off">
        {(payload) => (
          <>
            <Surface title={t('operator.dreaming.state')}>
              <Stats
                items={[
                  { label: t('operator.dreaming.state'), value: payload.enabled ? t('operator.memory.on') : t('operator.memory.off') },
                  { label: t('operator.dreaming.schedule'), value: payload.timezone === undefined ? payload.schedule : `${payload.schedule} (${payload.timezone})` },
                  { label: t('operator.dreaming.next'), value: payload.nextRunAt === undefined ? '—' : when(payload.nextRunAt) },
                  { label: t('operator.dreaming.model'), value: payload.model ? t('operator.memory.on') : t('operator.memory.off') },
                ]}
              />
              <span className="claw-op-actions">
                <Button variant="secondary" size="sm" type="button" disabled={busy || payload.running} onClick={() => void run(false)}>
                  {t('operator.dreaming.runNow')}
                </Button>
                <Button variant="secondary" size="sm" type="button" disabled={busy || payload.running} onClick={() => void run(true)}>
                  {t('operator.dreaming.preview')}
                </Button>
                <Button variant="secondary" size="sm" type="button" onClick={() => void toggle(!payload.enabled)}>
                  {payload.enabled ? t('operator.dreaming.turnOff') : t('operator.dreaming.turnOn')}
                </Button>
              </span>
              {busy || payload.running ? <Quiet>{t('operator.dreaming.running')}</Quiet> : null}
            </Surface>
            <Surface title={t('operator.dreaming.runs')} count={payload.recentRuns.length}>
              {payload.recentRuns.length === 0 ? (
                <Quiet>{t('operator.dreaming.noRuns')}</Quiet>
              ) : (
                <Rows>
                  {payload.recentRuns.map((entry) => {
                    const left = Object.entries(entry.rejected).map(([why, count]) => `${String(count)} ${why.replace(/_/g, ' ')}`).join(', ')
                    return (
                      <Row
                        key={entry.id}
                        lead={<Dot tone={TONE[entry.status]} />}
                        title={<MetaLine items={[entry.id, entry.status, entry.undoneAt !== undefined && t('operator.dreaming.isUndone')]} />}
                        meta={
                          <MetaLine
                            items={[
                              new Date(entry.startedAt).toLocaleString(),
                              entry.trigger,
                              t('operator.dreaming.counts', { used: String(entry.tracesUsed), read: String(entry.tracesRead), saved: String(entry.promoted.length) }),
                              left,
                              entry.reason ?? entry.error,
                              ...entry.promoted.map((fact) => fact.text),
                            ]}
                          />
                        }
                        trail={
                          entry.promoted.length > 0 && entry.undoneAt === undefined ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              type="button"
                              aria-label={`${t('operator.dreaming.undo')} ${entry.id}`}
                              onClick={() => {
                                if (confirm(t('operator.dreaming.confirmUndo', { id: entry.id }))) void undo(entry.id)
                              }}
                            >
                              {t('operator.dreaming.undo')}
                            </Button>
                          ) : undefined
                        }
                      />
                    )
                  })}
                </Rows>
              )}
            </Surface>
          </>
        )}
      </Loaded>
      <Loaded result={diary.result} onRefused={onRefused} offKey="operator.dreaming.off">
        {(payload) => (
          <Surface title={t('operator.dreaming.diary')} count={payload.entries.length}>
            {payload.entries.length === 0 ? (
              <Quiet>{t('operator.dreaming.noDiary')}</Quiet>
            ) : (
              payload.entries.map((entry) => (
                <pre key={entry.runId} className="claw-op-pre" aria-label={`${t('operator.dreaming.diary')} ${entry.runId}`}>
                  {entry.text}
                </pre>
              ))
            )}
          </Surface>
        )}
      </Loaded>
    </>
  )
}
