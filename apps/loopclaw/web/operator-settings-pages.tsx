import { useI18n } from 'loopzero-ui'
import { useCallback, useState } from 'react'

import { Loaded, Notice, type PageProps, when } from './operator-kit.js'
import { callOperator, useOperatorRead } from './operator-rpc.js'
import { Dot, PageHeader, Quiet, Row, Rows, Stats, Surface } from './surface.js'

/**
 * The settings pages of the operator console (OC-153): the effective configuration with its live
 * settings editable, the secrets by name, the models and providers, the skills, plugins and MCP
 * servers, and the installed version beside the memory. Every value comes from the running
 * instance through the admin RPC; a secret's value never reaches the page.
 */

interface ConfigEntry {
  readonly key: string
  readonly value?: string
  readonly secret: boolean
  readonly set: boolean
  readonly applies: 'live' | 'restart'
  readonly channel?: string
}

interface ConfigRead {
  readonly file?: string
  readonly entries: readonly ConfigEntry[]
}

/** One setting: its value (never a secret's), when it applies, and an edit for a live one. */
function SettingRow({ entry, token, onSaved }: { readonly entry: ConfigEntry; readonly token: string; readonly onSaved: (text: string) => void }) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(entry.value ?? '')
  const editable = entry.applies === 'live' && !entry.secret
  const shown = entry.secret ? (entry.set ? t('operator.config.secretSet') : t('operator.config.unset')) : entry.set ? (entry.value ?? '') : t('operator.config.unset')
  const save = async (): Promise<void> => {
    const result = await callOperator(token, 'config.set', { key: entry.key, value: draft.trim() === '' ? null : draft.trim() })
    onSaved(result.ok ? t('operator.config.saved', { key: entry.key }) : result.message)
  }
  return (
    <Row
      lead={<Dot tone={entry.set ? (entry.secret ? 'warning' : 'success') : 'neutral'} />}
      title={<code className="claw-mono">{entry.key}</code>}
      meta={entry.applies === 'live' ? t('operator.config.live') : t('operator.config.restart')}
      trail={
        editable ? (
          <form
            className="claw-op-form claw-op-inline"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <input className="claw-mono" aria-label={entry.key} value={draft} onChange={(event) => setDraft(event.target.value)} />
            <button type="submit" className="claw-op-button">
              {t('operator.config.save')}
            </button>
          </form>
        ) : (
          <span className="claw-mono">{shown}</span>
        )
      }
    />
  )
}

/** The settings a group holds, each in its own row. */
export function SettingRows({ entries, token, onSaved }: { readonly entries: readonly ConfigEntry[]; readonly token: string; readonly onSaved: (text: string) => void }) {
  return (
    <Rows>
      {entries.map((entry) => (
        <SettingRow key={`${entry.key}:${entry.value ?? ''}`} entry={entry} token={token} onSaved={onSaved} />
      ))}
    </Rows>
  )
}

/** The effective configuration, the live settings editable, and the secrets by name only (`config.*`, `secrets.list`). */
function ConfigPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const config = useOperatorRead(useCallback(() => callOperator<ConfigRead>(token, 'config.get'), [token]))
  const secrets = useOperatorRead(useCallback(() => callOperator<{ secrets: { name: string; present: boolean }[] }>(token, 'secrets.list'), [token]))
  const [notice, setNotice] = useState<string>()
  const saved = (text: string): void => {
    setNotice(text)
    config.reload()
  }
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.config.title')} lede={t('operator.config.lede')} />
      <Notice text={notice} />
      <Loaded result={config.result} onRefused={onRefused}>
        {(payload) => {
          const general = payload.entries.filter((entry) => entry.channel === undefined && !entry.secret)
          return (
            <Surface title={t('operator.config.list')} count={general.length}>
              <p className="claw-op-notice">{payload.file === undefined ? t('operator.config.noFile') : t('operator.config.file', { file: payload.file })}</p>
              <SettingRows entries={general} token={token} onSaved={saved} />
            </Surface>
          )
        }}
      </Loaded>
      <Loaded result={secrets.result} onRefused={onRefused}>
        {(payload) => (
          <Surface title={t('operator.secrets.title')} count={payload.secrets.length}>
            <p className="claw-op-notice">{t('operator.secrets.lede')}</p>
            {payload.secrets.length === 0 ? (
              <Quiet>{t('operator.secrets.none')}</Quiet>
            ) : (
              <Rows>
                {payload.secrets.map((secret) => (
                  <Row
                    key={secret.name}
                    lead={<Dot tone={secret.present ? 'success' : 'neutral'} />}
                    title={<code className="claw-mono">{secret.name}</code>}
                    trail={secret.present ? t('operator.secrets.present') : t('operator.secrets.missing')}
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

interface ModelsRead {
  readonly active: string | null
  readonly fallbacks: readonly string[]
  readonly catalog: readonly { id: string; label: string; note?: string }[]
  readonly providers: readonly { name: string; credential: 'present' | 'missing'; login?: { state: string; expiresAt?: number } }[]
}

/** The active route and its fallbacks, the providers' credential state and the suggested models (`models.list`). */
function ModelsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const read = useOperatorRead(useCallback(() => callOperator<ModelsRead>(token, 'models.list'), [token]))
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.models.title')} lede={t('operator.models.lede')} />
      <Loaded result={read.result} onRefused={onRefused}>
        {(payload) => (
          <>
            <Surface title={t('operator.models.routes')}>
              <Rows>
                <Row lead={<Dot tone="primary" live />} title={<code className="claw-mono">{payload.active ?? '—'}</code>} meta={t('operator.models.active')} />
                {payload.fallbacks.map((model, index) => (
                  <Row key={model} lead={<Dot tone="neutral" />} title={<code className="claw-mono">{model}</code>} meta={t('operator.models.fallback', { n: index + 1 })} />
                ))}
              </Rows>
            </Surface>
            <Surface title={t('operator.models.providers')} count={payload.providers.length}>
              <Rows>
                {payload.providers.map((provider) => (
                  <Row
                    key={provider.name}
                    lead={<Dot tone={provider.credential === 'present' ? 'success' : 'neutral'} />}
                    title={provider.name}
                    {...(provider.login === undefined
                      ? {}
                      : { meta: `${t('operator.models.login', { state: provider.login.state })}${provider.login.expiresAt === undefined ? '' : ` · ${t('operator.models.expires', { at: when(provider.login.expiresAt) })}`}` })}
                    trail={provider.credential === 'present' ? t('operator.secrets.present') : t('operator.secrets.missing')}
                  />
                ))}
              </Rows>
            </Surface>
            <Surface title={t('operator.models.catalog')} count={payload.catalog.length}>
              <Rows>
                {payload.catalog.map((model) => (
                  <Row key={model.id} lead={<Dot tone="neutral" />} title={model.label} meta={<code className="claw-mono">{model.id}</code>} {...(model.note === undefined ? {} : { trail: model.note })} />
                ))}
              </Rows>
            </Surface>
          </>
        )}
      </Loaded>
    </main>
  )
}

interface Extension {
  readonly name: string
  readonly source: string
  readonly state: 'ready' | 'unavailable' | 'configured'
  readonly description?: string
  readonly missing?: readonly string[]
}

function ExtensionList({ title, items, empty }: { readonly title: string; readonly items: readonly Extension[]; readonly empty: string }) {
  const { t } = useI18n()
  return (
    <Surface title={title} count={items.length}>
      {items.length === 0 ? (
        <Quiet>{empty}</Quiet>
      ) : (
        <Rows>
          {items.map((item) => (
            <Row
              key={`${item.source}:${item.name}`}
              lead={<Dot tone={item.state === 'unavailable' ? 'warning' : 'success'} />}
              title={item.name}
              meta={`${item.source}${item.description === undefined ? '' : ` · ${item.description}`}`}
              trail={item.missing === undefined ? t(`operator.extensions.state.${item.state}`) : t('operator.extensions.missing', { bins: item.missing.join(', ') })}
            />
          ))}
        </Rows>
      )}
    </Surface>
  )
}

/** The skills, the plugins and the MCP servers, each with its state (`extensions.list`). */
function ExtensionsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const read = useOperatorRead(useCallback(() => callOperator<{ skills: Extension[]; plugins: Extension[]; mcpServers: Extension[] }>(token, 'extensions.list'), [token]))
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.extensions.title')} lede={t('operator.extensions.lede')} />
      <Loaded result={read.result} onRefused={onRefused}>
        {(payload) => (
          <>
            <ExtensionList title={t('operator.extensions.skills')} items={payload.skills} empty={t('operator.extensions.none')} />
            <ExtensionList title={t('operator.extensions.plugins')} items={payload.plugins} empty={t('operator.extensions.none')} />
            <ExtensionList title={t('operator.extensions.mcp')} items={payload.mcpServers} empty={t('operator.extensions.none')} />
          </>
        )}
      </Loaded>
    </main>
  )
}

interface UpdateRead {
  readonly version: string
  readonly commit?: string
  readonly channel?: string
  readonly availableCommit?: string
  readonly availableError?: string
  readonly command: string
}

const short = (commit: string | undefined): string => (commit === undefined ? '—' : commit.slice(0, 12))

/** The installed version against the update channel, the update command, and the memory (`update.status`, `memory.status`). */
function SystemPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const update = useOperatorRead(useCallback(() => callOperator<UpdateRead>(token, 'update.status'), [token]))
  const memory = useOperatorRead(useCallback(() => callOperator<{ enabled: boolean; backend?: string; detail?: Record<string, string | number | boolean> }>(token, 'memory.status'), [token]))
  return (
    <main className="claw-page">
      <PageHeader title={t('operator.system.title')} lede={t('operator.system.lede')} />
      <Loaded result={update.result} onRefused={onRefused}>
        {(payload) => (
          <Surface title={t('operator.update.title')}>
            <Stats
              items={[
                { label: t('operator.update.version'), value: payload.version },
                { label: t('operator.update.installed'), value: short(payload.commit) },
                { label: t('operator.update.channel'), value: payload.channel ?? '—' },
                { label: t('operator.update.available'), value: short(payload.availableCommit) },
              ]}
            />
            <p className="claw-op-notice">
              {payload.availableCommit === undefined
                ? (payload.availableError ?? t('operator.update.unknown'))
                : payload.availableCommit === payload.commit
                  ? t('operator.update.current')
                  : t('operator.update.behind')}
            </p>
            <p>{t('operator.update.command')}</p>
            <pre className="claw-op-pre" aria-label={t('operator.update.command')}>
              {payload.command}
            </pre>
          </Surface>
        )}
      </Loaded>
      <Loaded result={memory.result} onRefused={onRefused}>
        {(payload) => (
          <Surface title={t('operator.memory.title')}>
            <Stats
              items={[
                { label: t('operator.memory.state'), value: payload.enabled ? t('operator.memory.on') : t('operator.memory.off') },
                { label: t('operator.memory.backend'), value: payload.backend ?? '—' },
                ...Object.entries(payload.detail ?? {}).map(([label, value]) => ({ label, value: String(value) })),
              ]}
            />
            <p className="claw-op-notice">{t('operator.memory.dreaming')}</p>
          </Surface>
        )}
      </Loaded>
    </main>
  )
}

export const SETTINGS_PAGES = {
  config: ConfigPage,
  models: ModelsPage,
  extensions: ExtensionsPage,
  system: SystemPage,
} as const
