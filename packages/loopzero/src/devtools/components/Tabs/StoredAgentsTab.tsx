/**
 * Stored agents tab: the versions of each agent the app keeps in `loopzero-agent-store`, and which one
 * runs get. It talks to the routes the app mounted at `/api/agent-store`, so it sees what the signed-in
 * person may see.
 *
 * NEVER use dangerouslySetInnerHTML in any devtools component — see plan EC-20.
 */
import { useCallback, useEffect, useState } from 'react'

import { tokens } from '../../styles/tokens.js'

const ROUTES = '/api/agent-store'

/** The part of the store's answers this tab shows. */
interface StoredAgent {
  id: string
  activeVersion: number | null
}

interface AgentVersion {
  version: number
  config: { instructions: string }
  author?: string
  note?: string
  createdAt: number
}

interface Loaded {
  agent: StoredAgent
  versions: AgentVersion[]
}

async function ask<Answer>(path: string, body?: object): Promise<Answer> {
  const response = await fetch(`${ROUTES}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-loopzero-action': '1' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.headers.get('content-type')?.includes('json') || !response.ok) {
    throw new Error(`${ROUTES}${path} answered ${String(response.status)}`)
  }
  return (await response.json()) as Answer
}

async function loadAgents(): Promise<Loaded[]> {
  const { agents } = await ask<{ agents: StoredAgent[] }>('')
  return await Promise.all(agents.map(({ id }) => ask<Loaded>(`/${id}`)))
}

const muted = { color: tokens.colors.textMuted }

function VersionRow({
  version,
  active,
  onActivate,
}: Readonly<{ version: AgentVersion; active: boolean; onActivate: () => void }>) {
  return (
    <li style={{ padding: '4px 0', borderBottom: `1px solid ${tokens.colors.borderSubtle}` }}>
      <strong>v{version.version}</strong>{' '}
      <span style={muted}>
        {new Date(version.createdAt).toLocaleString()} {version.author} {version.note}
      </span>{' '}
      {active ? (
        <span style={{ color: tokens.colors.accent }}>active</span>
      ) : (
        <button type="button" onClick={onActivate}>
          activate v{version.version}
        </button>
      )}
      <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: tokens.font.sizeXs }}>
        {version.config.instructions}
      </pre>
    </li>
  )
}

export function StoredAgentsTab() {
  const [loaded, setLoaded] = useState<Loaded[]>()
  const [failure, setFailure] = useState<string>()

  const refresh = useCallback(async (change?: () => Promise<unknown>) => {
    try {
      await change?.()
      setLoaded(await loadAgents())
      setFailure(undefined)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <div data-testid="devtools-stored-agents-tab" style={{ padding: tokens.spacing.md }}>
      {failure !== undefined && (
        <p role="alert" style={muted}>
          {failure}. This tab reads the routes of <code>loopzero-agent-store</code>, which the app
          mounts in <code>server/routes/agent-store/</code>.
        </p>
      )}
      {loaded?.length === 0 && <p style={muted}>No stored agents yet.</p>}
      {loaded?.map(({ agent, versions }) => (
        <section key={agent.id}>
          <h3 style={{ margin: 0, fontSize: tokens.font.sizeSm }}>{agent.id}</h3>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {versions.map((version) => (
              <VersionRow
                key={version.version}
                version={version}
                active={version.version === agent.activeVersion}
                onActivate={() => {
                  void refresh(() => ask(`/${agent.id}/activate`, { version: version.version }))
                }}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
