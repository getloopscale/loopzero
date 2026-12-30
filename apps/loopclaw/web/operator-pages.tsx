import { useI18n } from 'loopzero-ui'
import { Button } from 'loopzero-ui/button'
import { Checkbox } from 'loopzero-ui/checkbox'
import { Input } from 'loopzero-ui/input'
import { NativeSelect } from 'loopzero-ui/native-select'
import { Table } from 'loopzero-ui/table'
import { MetaLine } from 'loopzero-ui/meta-line'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import {
  Failure,
  formatDuration,
  LIVE_MS,
  Loaded,
  LOGS_MS,
  Notice,
  type PageProps,
  when,
} from './operator-kit.js'

import {
  callBrowsers,
  callOperator,
  type OperatorCredential,
  type OperatorResult,
  useOperatorRead,
} from './operator-rpc.js'
import { useUsd } from './currency.js'
import { DreamingPage } from './operator-dreaming-page.js'
import { WaitingCommands } from './waiting-commands.js'
import { NotificationsPage } from './notifications.js'
import { SETTINGS_PAGES, SettingRows } from './operator-settings-pages.js'
import { Dot, PageHeader, Quiet, Row, Rows, Stats, Surface, type Tone } from './surface.js'

/**
 * The operator pages (OC-153): what OpenClaw's Control UI shows an operator, read and changed
 * through the admin RPC and the browser-access admin route with the control token. Nothing here
 * holds data of its own: every page reads the running instance.
 */
export const OPERATOR_VIEWS = [
  'overview',
  'live-channels',
  'agents',
  'automations',
  'sessions',
  'usage',
  'approvals',
  'devices',
  'notifications',
  'logs',
  'config',
  'models',
  'extensions',
  'system',
  'dreaming',
] as const
export type OperatorView = (typeof OPERATOR_VIEWS)[number]

export function isOperatorView(value: string): value is OperatorView {
  return (OPERATOR_VIEWS as readonly string[]).includes(value)
}

/** The control token form, shown on an operator page until the owner gives the token. */
export function OperatorGate({ onToken }: { readonly onToken: (token: string) => void }) {
  const { t } = useI18n()
  const [value, setValue] = useState('')
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.gate.title')} lede={t('operator.gate.lede')} />
      <Surface label={t('operator.gate.title')}>
        <form
          className="claw-op-form"
          onSubmit={(event) => {
            event.preventDefault()
            const token = value.trim()
            if (token !== '') onToken(token)
          }}
        >
          <label>
            {t('operator.gate.token')}
            <Input
              type="password"
              autoComplete="off"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <Button type="submit">{t('operator.gate.open')}</Button>
          <p className="claw-gate-note">{t('operator.gate.note')}</p>
        </form>
      </Surface>
    </main>
  )
}

interface ChannelState {
  readonly platform: string
  readonly state: string
}

const CHANNEL_TONE: Record<string, Tone> = {
  started: 'success',
  failed: 'destructive',
  starting: 'warning',
}

interface Status {
  readonly status: string
  readonly model: string | null
  readonly uptimeMs: number
  readonly channels: readonly ChannelState[]
  readonly scheduledJobs: number | null
}

/** The instance at a glance, the methods this token may call, and a call of any of them by hand. */
function OverviewPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const status = useOperatorRead(
    useCallback(() => callOperator<Status>(token, 'status'), [token]),
    LIVE_MS,
  )
  const methods = useOperatorRead(
    useCallback(() => callOperator<{ methods: string[] }>(token, 'commands.list'), [token]),
  )
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.overview.title')} lede={t('operator.overview.lede')} />
      <Loaded result={status.result} onRefused={onRefused}>
        {(payload) => (
          <Surface label={t('operator.overview.title')}>
            <Stats
              items={[
                { label: t('operator.overview.health'), value: payload.status },
                { label: t('operator.overview.uptime'), value: formatDuration(payload.uptimeMs) },
                { label: t('operator.overview.model'), value: payload.model ?? '—' },
                {
                  label: t('operator.overview.channels'),
                  value: payload.channels.filter((c) => c.state === 'started').length,
                },
                { label: t('operator.overview.jobs'), value: payload.scheduledJobs ?? '—' },
              ]}
            />
          </Surface>
        )}
      </Loaded>
      <Loaded result={methods.result} onRefused={onRefused}>
        {(payload) => <ManualCall token={token} methods={payload.methods} />}
      </Loaded>
    </main>
  )
}

/** OpenClaw's Debug page call: pick a method, give its params as JSON, read the answer. */
function ManualCall({
  token,
  methods,
}: {
  readonly token: OperatorCredential
  readonly methods: readonly string[]
}) {
  const { t } = useI18n()
  const [method, setMethod] = useState(methods[0] ?? '')
  const [params, setParams] = useState('')
  const [answer, setAnswer] = useState<string>()
  const call = async (): Promise<void> => {
    let parsed: unknown
    try {
      parsed = params.trim() === '' ? undefined : JSON.parse(params)
    } catch {
      setAnswer(t('operator.call.badJson'))
      return
    }
    const result = await callOperator<unknown>(token, method, parsed)
    setAnswer(JSON.stringify(result.ok ? result.payload : { error: result.message }, null, 2))
  }
  return (
    <Surface title={t('operator.call.title')} count={methods.length}>
      <form
        className="claw-op-form"
        onSubmit={(event) => {
          event.preventDefault()
          void call()
        }}
      >
        <label>
          {t('operator.call.method')}
          <NativeSelect value={method} onChange={(event) => setMethod(event.target.value)}>
            {methods.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label>
          {t('operator.call.params')}
          <Input
            className="claw-mono"
            value={params}
            placeholder='{"id": "…"}'
            onChange={(event) => setParams(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={method === ''}>
          {t('operator.call.run')}
        </Button>
      </form>
      {answer === undefined ? null : (
        <pre className="claw-op-pre" aria-label={t('operator.call.answer')}>
          {answer}
        </pre>
      )}
    </Surface>
  )
}

/** The latest login QR of a channel that pairs by scanning one, read again while the page is open (`channels.login.code`). */
function LoginCode({
  token,
  channel,
}: {
  readonly token: OperatorCredential
  readonly channel: string
}) {
  const { t } = useI18n()
  const read = useOperatorRead(
    useCallback(
      () =>
        callOperator<{ code: { text: string; issuedAt: number } | null }>(
          token,
          'channels.login.code',
          { channel },
        ),
      [token, channel],
    ),
    LIVE_MS,
  )
  if (read.result === undefined || !read.result.ok) return null
  const code = read.result.payload.code
  return code === null ? (
    <Quiet>{t('operator.channels.noCode')}</Quiet>
  ) : (
    <>
      <p className="claw-op-notice">{t('operator.channels.scan', { at: when(code.issuedAt) })}</p>
      <pre className="claw-op-pre claw-op-qr" aria-label={t('operator.channels.code', { channel })}>
        {code.text}
      </pre>
    </>
  )
}

interface ChannelSetting {
  readonly key: string
  readonly value?: string
  readonly secret: boolean
  readonly set: boolean
  readonly applies: 'live' | 'restart'
  readonly channel?: string
}

/** Each configured platform, whether its adapter started, its settings and, for WhatsApp, the login QR. */
function LiveChannelsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const read = useOperatorRead(
    useCallback(
      () => callOperator<{ ts: number; channels: ChannelState[] }>(token, 'channels.status'),
      [token],
    ),
    LIVE_MS,
  )
  const config = useOperatorRead(
    useCallback(() => callOperator<{ entries: ChannelSetting[] }>(token, 'config.get'), [token]),
  )
  const methods = useOperatorRead(
    useCallback(() => callOperator<{ methods: string[] }>(token, 'commands.list'), [token]),
  )
  const [notice, setNotice] = useState<string>()
  const settings = config.result?.ok === true ? config.result.payload.entries : []
  const loginCodes =
    methods.result?.ok === true && methods.result.payload.methods.includes('channels.login.code')
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.channels.title')} lede={t('operator.channels.lede')} />
      <Notice text={notice} />
      <Loaded result={read.result} onRefused={onRefused}>
        {(payload) =>
          payload.channels.length === 0 ? (
            <Surface title={t('operator.channels.list')} count={0}>
              <Quiet>{t('operator.channels.none')}</Quiet>
            </Surface>
          ) : (
            <>
              {payload.channels.map((channel) => {
                const own = settings.filter((entry) => entry.channel === channel.platform)
                return (
                  <Surface key={channel.platform} title={channel.platform}>
                    <Rows>
                      <Row
                        lead={
                          <Dot
                            tone={CHANNEL_TONE[channel.state] ?? 'neutral'}
                            live={channel.state === 'started'}
                          />
                        }
                        title={t(`operator.channels.state.${channel.state}`)}
                        meta={t('operator.channels.checked', { at: when(payload.ts) })}
                      />
                    </Rows>
                    {channel.platform === 'whatsapp' && loginCodes ? (
                      <LoginCode token={token} channel="whatsapp" />
                    ) : null}
                    <h3 className="claw-group">{t('operator.channels.settings')}</h3>
                    {own.length === 0 ? (
                      <Quiet>{t('operator.channels.noSettings')}</Quiet>
                    ) : (
                      <SettingRows
                        entries={own}
                        token={token}
                        onSaved={(text) => {
                          setNotice(text)
                          config.reload()
                        }}
                      />
                    )}
                  </Surface>
                )
              })}
            </>
          )
        }
      </Loaded>
    </main>
  )
}

/** The agents the instance runs: the main one and each claw from `LOOPCLAW_CLAWS`. */
function AgentsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const agents = useOperatorRead(
    useCallback(
      () => callOperator<{ agents: { id: string; default: boolean }[] }>(token, 'agents.list'),
      [token],
    ),
  )
  const status = useOperatorRead(useCallback(() => callOperator<Status>(token, 'status'), [token]))
  const model = status.result?.ok === true ? (status.result.payload.model ?? undefined) : undefined
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.agents.title')} lede={t('operator.agents.lede')} />
      <Loaded result={agents.result} onRefused={onRefused}>
        {(payload) => (
          <Surface title={t('operator.agents.list')} count={payload.agents.length}>
            <Rows>
              {payload.agents.map((agent) => (
                <Row
                  key={agent.id}
                  lead={<Dot tone={agent.default ? 'primary' : 'neutral'} />}
                  title={agent.id}
                  meta={agent.default ? t('operator.agents.default') : t('operator.agents.claw')}
                  {...(model === undefined ? {} : { trail: model })}
                />
              ))}
            </Rows>
          </Surface>
        )}
      </Loaded>
    </main>
  )
}

interface Job {
  readonly id: string
  readonly name?: string
  readonly cron: string
  readonly timezone?: string
  readonly prompt: string
  readonly nextRunAt?: number
  readonly paused?: boolean
  readonly target: { readonly platform: string; readonly channelId: string }
}

interface JobRun {
  readonly jobId: string
  readonly startedAt: number
  readonly endedAt: number
  readonly outcome: string
}

interface JobDraft {
  readonly name: string
  readonly cron: string
  readonly timezone: string
  readonly prompt: string
  readonly platform: string
  readonly channelId: string
}

const EMPTY_DRAFT: JobDraft = {
  name: '',
  cron: '',
  timezone: '',
  prompt: '',
  platform: '',
  channelId: '',
}

/** The form that creates a job, or edits one (`editing` set: the target is kept, as the scheduler keeps it). */
function JobForm({
  draft,
  editing,
  onChange,
  onSubmit,
  onCancel,
}: {
  readonly draft: JobDraft
  readonly editing: string | undefined
  readonly onChange: (draft: JobDraft) => void
  readonly onSubmit: () => void
  readonly onCancel: () => void
}) {
  const { t } = useI18n()
  const field = (key: keyof JobDraft, label: string, mono = false) => (
    <label>
      {label}
      <Input
        className={mono ? 'claw-mono' : undefined}
        value={draft[key]}
        onChange={(event) => onChange({ ...draft, [key]: event.target.value })}
      />
    </label>
  )
  return (
    <form
      className="claw-op-form"
      aria-label={
        editing === undefined
          ? t('operator.automations.new')
          : t('operator.automations.edit', { id: editing })
      }
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      {field('name', t('operator.automations.name'))}
      {field('cron', t('operator.automations.cron'), true)}
      {field('timezone', t('operator.automations.timezone'), true)}
      {field('prompt', t('operator.automations.prompt'))}
      {editing === undefined ? (
        <>
          {field('platform', t('operator.automations.platform'), true)}
          {field('channelId', t('operator.automations.channelId'), true)}
        </>
      ) : null}
      <span className="claw-op-actions">
        <Button type="submit">
          {editing === undefined
            ? t('operator.automations.create')
            : t('operator.automations.save')}
        </Button>
        <Button variant="ghost" type="button" onClick={onCancel}>
          {t('operator.automations.cancel')}
        </Button>
      </span>
    </form>
  )
}

/** The scheduled jobs: create, edit, pause, resume, run now, remove, and the runs since the start (`cron.*`). */
function AutomationsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const read = useOperatorRead(
    useCallback(() => callOperator<{ jobs: Job[] }>(token, 'cron.list'), [token]),
    LIVE_MS,
  )
  const runs = useOperatorRead(
    useCallback(() => callOperator<{ runs: JobRun[] }>(token, 'cron.runs'), [token]),
    LIVE_MS,
  )
  const [notice, setNotice] = useState<string>()
  const [running, setRunning] = useState<string>()
  const [form, setForm] = useState<{ editing: string | undefined; draft: JobDraft }>()
  const report = (result: OperatorResult<unknown>, done: string): void => {
    setNotice(result.ok ? done : result.message)
    read.reload()
    runs.reload()
  }
  const act = async (
    method: 'cron.run' | 'cron.remove' | 'cron.pause' | 'cron.resume',
    id: string,
  ): Promise<void> => {
    if (method === 'cron.run') setRunning(id)
    const result = await callOperator<{ outcome?: string }>(token, method, { id })
    setRunning(undefined)
    const done = {
      'cron.run': t('operator.automations.ran', {
        id,
        outcome: result.ok ? (result.payload.outcome ?? '') : '',
      }),
      'cron.remove': t('operator.automations.removed', { id }),
      'cron.pause': t('operator.automations.paused', { id }),
      'cron.resume': t('operator.automations.resumed', { id }),
    }[method]
    report(result, done)
  }
  const submit = async (): Promise<void> => {
    if (form === undefined) return
    const { editing, draft } = form
    const base = {
      ...(draft.name.trim() === '' ? {} : { name: draft.name.trim() }),
      cron: draft.cron.trim(),
      prompt: draft.prompt.trim(),
    }
    const result =
      editing === undefined
        ? await callOperator(token, 'cron.add', {
            ...base,
            ...(draft.timezone.trim() === '' ? {} : { timezone: draft.timezone.trim() }),
            target: { platform: draft.platform.trim(), channelId: draft.channelId.trim() },
          })
        : await callOperator(token, 'cron.update', {
            id: editing,
            patch: {
              ...base,
              timezone: draft.timezone.trim() === '' ? null : draft.timezone.trim(),
            },
          })
    if (result.ok) setForm(undefined)
    report(
      result,
      editing === undefined
        ? t('operator.automations.created')
        : t('operator.automations.updated', { id: editing }),
    )
  }
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.automations.title')} lede={t('operator.automations.lede')} />
      <Notice text={notice} />
      <Loaded result={read.result} onRefused={onRefused} offKey="operator.automations.off">
        {(payload) => (
          <Surface title={t('operator.automations.list')} count={payload.jobs.length}>
            {form === undefined ? (
              <span className="claw-op-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={() => setForm({ editing: undefined, draft: EMPTY_DRAFT })}
                >
                  {t('operator.automations.new')}
                </Button>
              </span>
            ) : (
              <JobForm
                draft={form.draft}
                editing={form.editing}
                onChange={(draft) => setForm({ ...form, draft })}
                onSubmit={() => void submit()}
                onCancel={() => setForm(undefined)}
              />
            )}
            {payload.jobs.length === 0 ? (
              <Quiet>{t('operator.automations.none')}</Quiet>
            ) : (
              <Rows>
                {payload.jobs.map((job) => (
                  <Row
                    key={job.id}
                    lead={
                      <Dot
                        tone={
                          job.paused === true
                            ? 'neutral'
                            : running === job.id
                              ? 'warning'
                              : 'success'
                        }
                        live={running === job.id}
                      />
                    }
                    title={<MetaLine items={[job.name ?? job.id, job.paused === true && t('operator.automations.isPaused')]} />}
                    meta={
                      <MetaLine
                        items={[
                          job.timezone === undefined ? job.cron : `${job.cron} (${job.timezone})`,
                          `${job.target.platform}:${job.target.channelId}`,
                          job.nextRunAt !== undefined &&
                            job.paused !== true &&
                            t('operator.automations.next', { at: when(job.nextRunAt) }),
                        ]}
                      />
                    }
                    trail={
                      <span className="claw-op-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() => void act('cron.run', job.id)}
                        >
                          {t('operator.automations.run')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() =>
                            void act(job.paused === true ? 'cron.resume' : 'cron.pause', job.id)
                          }
                        >
                          {job.paused === true
                            ? t('operator.automations.resume')
                            : t('operator.automations.pause')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() =>
                            setForm({
                              editing: job.id,
                              draft: {
                                name: job.name ?? '',
                                cron: job.cron,
                                timezone: job.timezone ?? '',
                                prompt: job.prompt,
                                platform: job.target.platform,
                                channelId: job.target.channelId,
                              },
                            })
                          }
                        >
                          {t('operator.automations.editButton')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() => {
                            if (confirm(t('operator.automations.confirmRemove', { id: job.id })))
                              void act('cron.remove', job.id)
                          }}
                        >
                          {t('operator.automations.remove')}
                        </Button>
                      </span>
                    }
                  />
                ))}
              </Rows>
            )}
          </Surface>
        )}
      </Loaded>
      <Loaded result={runs.result} onRefused={onRefused} offKey="operator.automations.off">
        {(payload) => (
          <Surface title={t('operator.automations.history')} count={payload.runs.length}>
            {payload.runs.length === 0 ? (
              <Quiet>{t('operator.automations.noRuns')}</Quiet>
            ) : (
              <Table.Container>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>{t('operator.automations.job')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.automations.started')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.automations.took')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.automations.outcome')}</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {payload.runs.map((run) => (
                      <Table.Row key={`${run.jobId}-${run.startedAt}`}>
                        <Table.Cell className="claw-mono">{run.jobId}</Table.Cell>
                        <Table.Cell>{when(run.startedAt)}</Table.Cell>
                        <Table.Cell>{formatDuration(run.endedAt - run.startedAt)}</Table.Cell>
                        <Table.Cell>{run.outcome}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </Table.Container>
            )}
          </Surface>
        )}
      </Loaded>
    </main>
  )
}

interface StoredSession {
  readonly id: string
  readonly modifiedAt: number
  readonly title?: string
  readonly archived?: boolean
  readonly thinking?: string
}

/** One conversation: its title, renamed in place, its archive flag and its reasoning level (`sessions.patch`). */
function SessionRow({
  session,
  levels,
  token,
  onDone,
}: {
  readonly session: StoredSession
  readonly levels: readonly string[]
  readonly token: OperatorCredential
  readonly onDone: (result: OperatorResult<unknown>, text: string) => void
}) {
  const { t } = useI18n()
  const [title, setTitle] = useState(session.title ?? '')
  const patch = async (change: Record<string, unknown>, done: string): Promise<void> => {
    onDone(await callOperator(token, 'sessions.patch', { id: session.id, ...change }), done)
  }
  return (
    <Table.Row>
      <Table.Cell>
        <form
          className="claw-op-form claw-op-inline"
          onSubmit={(event) => {
            event.preventDefault()
            void patch(
              { title: title.trim() === '' ? null : title.trim() },
              t('operator.sessions.renamed'),
            )
          }}
        >
          <Input
            size="sm"
            aria-label={t('operator.sessions.titleOf', { id: session.id })}
            value={title}
            placeholder={t('operator.sessions.untitled')}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Button variant="secondary" size="sm" type="submit">
            {t('operator.sessions.rename')}
          </Button>
        </form>
        <span className="claw-mono">{session.id}</span>
      </Table.Cell>
      <Table.Cell>{when(session.modifiedAt)}</Table.Cell>
      <Table.Cell>
        {levels.length === 0 ? (
          '—'
        ) : (
          <NativeSelect
            size="sm"
            aria-label={t('operator.sessions.thinkingOf', { id: session.id })}
            value={session.thinking ?? ''}
            onChange={(event) => {
              if (event.target.value !== '')
                void patch({ thinking: event.target.value }, t('operator.sessions.thinkingSet'))
            }}
          >
            <option value="">{t('operator.sessions.default')}</option>
            {levels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </NativeSelect>
        )}
      </Table.Cell>
      <Table.Cell>
        <Button
          variant="secondary"
          size="sm"
          type="button"
          onClick={() =>
            void patch(
              { archived: session.archived !== true },
              session.archived === true
                ? t('operator.sessions.restored')
                : t('operator.sessions.archivedDone'),
            )
          }
        >
          {session.archived === true
            ? t('operator.sessions.restore')
            : t('operator.sessions.archive')}
        </Button>
      </Table.Cell>
    </Table.Row>
  )
}

/** The stored conversations, newest first, with their titles, archive flags and reasoning levels (`sessions.*`). */
function SessionsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const [archived, setArchived] = useState(false)
  const read = useOperatorRead(
    useCallback(
      () =>
        callOperator<{ count: number; sessions: StoredSession[]; thinkingLevels?: string[] }>(
          token,
          'sessions.list',
          { limit: 200, includeArchived: archived },
        ),
      [token, archived],
    ),
  )
  const [notice, setNotice] = useState<string>()
  const done = (result: OperatorResult<unknown>, text: string): void => {
    setNotice(result.ok ? text : result.message)
    read.reload()
  }
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.sessions.title')} lede={t('operator.sessions.lede')} />
      <Notice text={notice} />
      <Loaded result={read.result} onRefused={onRefused}>
        {(payload) => (
          <Surface title={t('operator.sessions.list')} count={payload.count}>
            <label className="claw-op-inline">
              <Checkbox
                checked={archived}
                onCheckedChange={(checked) => setArchived(checked === true)}
              />
              {t('operator.sessions.showArchived')}
            </label>
            {payload.sessions.length === 0 ? (
              <Quiet>{t('operator.sessions.none')}</Quiet>
            ) : (
              <Table.Container>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>{t('operator.sessions.id')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.sessions.changed')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.sessions.thinking')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.sessions.state')}</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {payload.sessions.map((session) => (
                      <SessionRow
                        key={`${session.id}:${session.title ?? ''}:${String(session.archived)}:${session.thinking ?? ''}`}
                        session={session}
                        levels={payload.thinkingLevels ?? []}
                        token={token}
                        onDone={done}
                      />
                    ))}
                  </Table.Body>
                </Table>
              </Table.Container>
            )}
          </Surface>
        )}
      </Loaded>
    </main>
  )
}

interface UsageGroup {
  readonly key: string
  readonly turns: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd: number
  readonly unpricedTurns: number
}

interface UsageSummary {
  readonly since: number
  readonly totals: Omit<UsageGroup, 'key'>
  readonly bySurface: readonly UsageGroup[]
  readonly byModel: readonly UsageGroup[]
}

function UsageTable({
  title,
  groups,
}: {
  readonly title: string
  readonly groups: readonly UsageGroup[]
}) {
  const { t } = useI18n()
  const usd = useUsd()
  return (
    <Surface title={title} count={groups.length}>
      {groups.length === 0 ? (
        <Quiet>{t('operator.usage.none')}</Quiet>
      ) : (
        <Table.Container>
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>{title}</Table.HeaderCell>
                <Table.HeaderCell align="right">{t('operator.usage.turns')}</Table.HeaderCell>
                <Table.HeaderCell align="right">{t('operator.usage.input')}</Table.HeaderCell>
                <Table.HeaderCell align="right">{t('operator.usage.output')}</Table.HeaderCell>
                <Table.HeaderCell align="right">{t('operator.usage.cost')}</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {groups.map((group) => (
                <Table.Row key={group.key}>
                  <Table.Cell className="claw-mono">{group.key}</Table.Cell>
                  <Table.Cell align="right" numeric>{group.turns}</Table.Cell>
                  <Table.Cell align="right" numeric>{group.inputTokens}</Table.Cell>
                  <Table.Cell align="right" numeric>{group.outputTokens}</Table.Cell>
                  <Table.Cell align="right" numeric>
                    {usd(group.costUsd)}
                    {group.unpricedTurns === 0
                      ? null
                      : ` + ${t('operator.usage.unpriced', { count: group.unpricedTurns })}`}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </Table.Container>
      )}
    </Surface>
  )
}

/** Tokens and cost since the instance started, by surface and by model (`sessions.usage`). */
function UsagePage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const usd = useUsd()
  const read = useOperatorRead(
    useCallback(() => callOperator<UsageSummary>(token, 'sessions.usage'), [token]),
    LIVE_MS,
  )
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.usage.title')} lede={t('operator.usage.lede')} />
      <Loaded result={read.result} onRefused={onRefused}>
        {(payload) => (
          <>
            <Surface label={t('operator.usage.title')}>
              <Stats
                items={[
                  { label: t('operator.usage.since'), value: when(payload.since) },
                  { label: t('operator.usage.turns'), value: payload.totals.turns },
                  { label: t('operator.usage.input'), value: payload.totals.inputTokens },
                  { label: t('operator.usage.output'), value: payload.totals.outputTokens },
                  { label: t('operator.usage.cost'), value: usd(payload.totals.costUsd) },
                ]}
              />
            </Surface>
            <UsageTable title={t('operator.usage.bySurface')} groups={payload.bySurface} />
            <UsageTable title={t('operator.usage.byModel')} groups={payload.byModel} />
          </>
        )}
      </Loaded>
    </main>
  )
}

/** The shell commands the owner chose to let run again, and a revoke for each (`exec.approvals.*`). */
function ApprovalsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const read = useOperatorRead(
    useCallback(
      () =>
        callOperator<{ approvals: { command: string; grantedAt: string; expiresAt?: number }[] }>(
          token,
          'exec.approvals.get',
        ),
      [token],
    ),
  )
  const history = useOperatorRead(
    useCallback(
      () =>
        callOperator<{
          count: number
          decisions: {
            at: string
            tool: string
            command?: string
            allowed: boolean
            decidedBy: string
            reason: string
          }[]
        }>(token, 'exec.approvals.history', { limit: 200 }),
      [token],
    ),
  )
  const [notice, setNotice] = useState<string>()
  const revoke = async (command: string): Promise<void> => {
    const result = await callOperator(token, 'exec.approvals.revoke', { command })
    setNotice(result.ok ? t('operator.approvals.revoked') : result.message)
    read.reload()
  }
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.approvals.title')} lede={t('operator.approvals.lede')} />
      <Notice text={notice} />
      <WaitingCommands credential={token} />
      <Loaded result={read.result} onRefused={onRefused} offKey="operator.approvals.off">
        {(payload) => (
          <Surface title={t('operator.approvals.list')} count={payload.approvals.length}>
            {payload.approvals.length === 0 ? (
              <Quiet>{t('operator.approvals.none')}</Quiet>
            ) : (
              <Rows>
                {payload.approvals.map((approval) => (
                  <Row
                    key={approval.command}
                    lead={<Dot tone="warning" />}
                    title={<code className="claw-mono">{approval.command}</code>}
                    meta={t('operator.approvals.granted', {
                      at: new Date(approval.grantedAt).toLocaleString(),
                    })}
                    trail={
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() => void revoke(approval.command)}
                      >
                        {t('operator.approvals.revoke')}
                      </Button>
                    }
                  />
                ))}
              </Rows>
            )}
          </Surface>
        )}
      </Loaded>
      <Loaded result={history.result} onRefused={onRefused} offKey="operator.approvals.off">
        {(payload) => (
          <Surface title={t('operator.approvals.history')} count={payload.count}>
            {payload.decisions.length === 0 ? (
              <Quiet>{t('operator.approvals.noHistory')}</Quiet>
            ) : (
              <Table.Container>
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>{t('operator.approvals.at')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.approvals.command')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.approvals.decision')}</Table.HeaderCell>
                      <Table.HeaderCell>{t('operator.approvals.by')}</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {payload.decisions.map((decision, index) => (
                      <Table.Row key={`${decision.at}-${index}`}>
                        <Table.Cell>{new Date(decision.at).toLocaleString()}</Table.Cell>
                        <Table.Cell className="claw-mono">{decision.command ?? decision.tool}</Table.Cell>
                        <Table.Cell>
                          {decision.allowed
                            ? t('operator.approvals.allowed')
                            : t('operator.approvals.refused')}
                        </Table.Cell>
                        <Table.Cell>
                          <MetaLine items={[decision.decidedBy, decision.reason]} />
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </Table.Container>
            )}
          </Surface>
        )}
      </Loaded>
    </main>
  )
}

interface PendingDevice {
  readonly requestId: string
  readonly name: string
  readonly since: number
  readonly city?: string
}

interface BrowserSession {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly createdAt: number
  readonly expiresAt: number
}

interface PendingBrowser {
  readonly label: string
  readonly expiresAt: number
  readonly approved: boolean
}

/** Devices waiting to pair and paired browsers: approve, reject, revoke (`device.pair.*`, `/control/browsers`). */
function DevicesPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const devices = useOperatorRead(
    useCallback(
      () =>
        callOperator<{
          pending: PendingDevice[]
          paired: { deviceId: string; name: string; city?: string }[]
        }>(token, 'device.pair.list'),
      [token],
    ),
    LIVE_MS,
  )
  const browsers = useOperatorRead(
    useCallback(
      () =>
        callBrowsers<{ sessions: BrowserSession[]; pending: PendingBrowser[] }>(token, {
          method: 'GET',
        }),
      [token],
    ),
    LIVE_MS,
  )
  const [notice, setNotice] = useState<string>()
  const [code, setCode] = useState('')
  const report = (result: OperatorResult<unknown>, done: string): void => {
    setNotice(result.ok ? done : result.message)
    devices.reload()
    browsers.reload()
  }
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.devices.title')} lede={t('operator.devices.lede')} />
      <Notice text={notice} />
      <Loaded result={devices.result} onRefused={onRefused} offKey="operator.devices.off">
        {(payload) => (
          <Surface title={t('operator.devices.pending')} count={payload.pending.length}>
            {payload.pending.length === 0 ? (
              <Quiet>{t('operator.devices.none')}</Quiet>
            ) : (
              <Rows>
                {payload.pending.map((device) => (
                  <Row
                    key={device.requestId}
                    lead={<Dot tone="warning" live />}
                    title={device.name}
                    meta={<MetaLine items={[device.requestId, when(device.since), device.city]} />}
                    trail={
                      <span className="claw-op-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() =>
                            void callOperator(token, 'device.pair.approve', {
                              requestId: device.requestId,
                            }).then((r) => report(r, t('operator.devices.approved')))
                          }
                        >
                          {t('operator.devices.approve')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() =>
                            void callOperator(token, 'device.pair.reject', {
                              requestId: device.requestId,
                            }).then((r) => report(r, t('operator.devices.rejected')))
                          }
                        >
                          {t('operator.devices.reject')}
                        </Button>
                      </span>
                    }
                  />
                ))}
              </Rows>
            )}
          </Surface>
        )}
      </Loaded>
      <Loaded result={devices.result} onRefused={onRefused} offKey="operator.devices.off">
        {(payload) => (
          <Surface title={t('operator.devices.paired')} count={payload.paired.length}>
            {payload.paired.length === 0 ? (
              <Quiet>{t('operator.devices.nonePaired')}</Quiet>
            ) : (
              <Rows>
                {payload.paired.map((device) => (
                  <Row
                    key={device.deviceId}
                    lead={<Dot tone="success" />}
                    title={device.name}
                    meta={<MetaLine items={[device.deviceId, device.city]} />}
                    trail={
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() => {
                          if (confirm(t('operator.devices.confirmRemove', { name: device.name })))
                            void callOperator(token, 'device.pair.remove', {
                              deviceId: device.deviceId,
                            }).then((r) => report(r, t('operator.devices.removed')))
                        }}
                      >
                        {t('operator.devices.remove')}
                      </Button>
                    }
                  />
                ))}
              </Rows>
            )}
          </Surface>
        )}
      </Loaded>
      <Loaded result={browsers.result} onRefused={onRefused} offKey="operator.browsers.off">
        {(payload) => (
          <Surface title={t('operator.browsers.title')} count={payload.sessions.length}>
            <form
              className="claw-op-form claw-op-inline"
              onSubmit={(event) => {
                event.preventDefault()
                const given = code.trim()
                if (given === '') return
                void callBrowsers(token, {
                  method: 'POST',
                  suffix: '/approve',
                  body: { code: given },
                }).then((r) => {
                  setCode('')
                  report(r, t('operator.browsers.approved'))
                })
              }}
            >
              <label>
                {t('operator.browsers.code')}
                <Input
                  className="claw-mono"
                  value={code}
                  placeholder="ABCD-EFGH"
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
              <Button type="submit">{t('operator.browsers.approve')}</Button>
            </form>
            {payload.pending.filter((entry) => !entry.approved).length === 0 ? null : (
              <Rows>
                {payload.pending
                  .filter((entry) => !entry.approved)
                  .map((entry) => (
                    <Row
                      key={`${entry.label}-${entry.expiresAt}`}
                      lead={<Dot tone="warning" live />}
                      title={entry.label}
                      meta={t('operator.browsers.waiting', { at: when(entry.expiresAt) })}
                    />
                  ))}
              </Rows>
            )}
            {payload.sessions.length === 0 ? (
              <Quiet>{t('operator.browsers.none')}</Quiet>
            ) : (
              <Rows>
                {payload.sessions.map((session) => (
                  <Row
                    key={session.id}
                    lead={<Dot tone="success" />}
                    title={session.label}
                    meta={<MetaLine items={[session.id, session.kind, t('operator.browsers.expires', { at: when(session.expiresAt) })]} />}
                    trail={
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() =>
                          void callBrowsers(token, {
                            method: 'DELETE',
                            suffix: `/${session.id}`,
                          }).then((r) => report(r, t('operator.browsers.revoked')))
                        }
                      >
                        {t('operator.browsers.revoke')}
                      </Button>
                    }
                  />
                ))}
              </Rows>
            )}
          </Surface>
        )}
      </Loaded>
    </main>
  )
}

/** The instance's masked log lines, followed live by cursor (`logs.tail`). */
function LogsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const [lines, setLines] = useState<string[]>([])
  const [truncated, setTruncated] = useState(false)
  const [filter, setFilter] = useState('')
  const [failure, setFailure] = useState<OperatorResult<never>>()
  const cursor = useRef(0)
  useEffect(() => {
    let live = true
    const read = async (): Promise<void> => {
      const result = await callOperator<{ cursor: number; lines: string[]; truncated: boolean }>(
        token,
        'logs.tail',
        { cursor: cursor.current },
      )
      if (!live) return
      if (!result.ok) {
        setFailure(result)
        return
      }
      setFailure(undefined)
      cursor.current = result.payload.cursor
      if (result.payload.truncated) setTruncated(true)
      const fresh = result.payload.lines
      if (fresh.length > 0) setLines((held) => [...held, ...fresh].slice(-2000))
    }
    void read()
    const timer = setInterval(() => void read(), LOGS_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [token])
  const shown =
    filter === ''
      ? lines
      : lines.filter((line) => line.toLowerCase().includes(filter.toLowerCase()))
  const download = (): void => {
    const url = URL.createObjectURL(new Blob([`${lines.join('\n')}\n`], { type: 'text/plain' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'loopclaw.log'
    link.click()
    URL.revokeObjectURL(url)
  }
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.logs.title')} lede={t('operator.logs.lede')} />
      {failure !== undefined && !failure.ok ? (
        <Failure result={failure} onRefused={onRefused} />
      ) : null}
      <Surface title={t('operator.logs.list')} count={shown.length}>
        <div className="claw-op-form claw-op-inline">
          <label>
            {t('operator.logs.filter')}
            <Input value={filter} onChange={(event) => setFilter(event.target.value)} />
          </label>
          <Button variant="secondary" type="button" onClick={download} disabled={lines.length === 0}>
            {t('operator.logs.export')}
          </Button>
        </div>
        {truncated ? <p className="claw-op-notice">{t('operator.logs.truncated')}</p> : null}
        <pre className="claw-op-pre claw-op-log" aria-label={t('operator.logs.list')}>
          {shown.join('\n')}
        </pre>
      </Surface>
    </main>
  )
}

const PAGES: Record<OperatorView, (props: PageProps) => ReactNode> = {
  overview: OverviewPage,
  'live-channels': LiveChannelsPage,
  agents: AgentsPage,
  automations: AutomationsPage,
  sessions: SessionsPage,
  usage: UsagePage,
  approvals: ApprovalsPage,
  devices: DevicesPage,
  notifications: NotificationsPage,
  logs: LogsPage,
  ...SETTINGS_PAGES,
  dreaming: DreamingPage,
}

/** One operator page, behind the control token. */
export function OperatorPage({
  view,
  token,
  onRefused,
}: { readonly view: OperatorView } & PageProps) {
  const Page = PAGES[view]
  return <Page token={token} onRefused={onRefused} />
}
