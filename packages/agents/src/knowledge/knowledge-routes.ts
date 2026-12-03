/**
 * The knowledge explorer and timeline over HTTP (OC-121): a read-only page and the JSON routes it
 * reads, for a host to mount under a path of its choosing. Every route answers only after
 * `authorize`; the one route that changes something (turning the scribe on or off) answers only
 * after `authorizeChange` and only to a JSON body, so a cross-site form cannot reach it.
 *
 * Routes, under `path`:
 *
 * - `GET <path>`: the explorer page; `GET <path>/explorer.js`: its script.
 * - `GET <path>/api/entities[?q=&kind=&limit=]`: entities, the most recently updated first, or
 *   those a name, an alias or part of one finds.
 * - `GET <path>/api/entities/<id>`: one entity with its vault page, every claim with its kind,
 *   excerpt and source, and its commitments.
 * - `GET <path>/api/entities/<id>/timeline`: the entity's dated history, and one row per source with
 *   the number of claims it gave.
 * - `GET <path>/api/checkpoints[?limit=]`: the Git checkpoints of the store, newest first.
 * - `GET <path>/api/conflicts`: vault pages whose hand edit conflicts with the store, with the copy
 *   kept of each, and records the ontology no longer declares the type of.
 * - `GET <path>/api/search?q=[&limit=]`: full-text search, with an index only (404 without).
 * - `GET <path>/api/ontology`: the entity types and relationship labels of the ontology the store
 *   loaded.
 * - `GET <path>/api/scribe`, `POST <path>/api/scribe` with `{ "enabled": boolean }`: the scribe's
 *   status, and turning it off or on.
 *
 * Text from a record reaches the page only through `textContent`, never as markup. Every read first
 * reads the vault's hand edits into the store.
 */
import type { KnowledgeCheckpoints } from './knowledge-checkpoints.js'
import { KNOWLEDGE_EXPLORER_SCRIPT, knowledgeExplorerPage } from './knowledge-explorer-page.js'
import type { KnowledgeIndex } from './knowledge-index.js'
import { resolveEntityType } from './knowledge-ontology.js'
import type { KnowledgeScribe } from './knowledge-scribe.js'
import type { KnowledgeStore, KnowledgeTimelineEntry } from './knowledge-store.js'
import { timelineEntryView } from './knowledge-tools.js'
import {
  assertionOriginOf,
  claimKindOf,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeFact,
  type KnowledgeSource,
} from './knowledge-types.js'

export interface KnowledgeRoutesOptions {
  readonly store: KnowledgeStore
  /** Where the routes are mounted, e.g. `/control/knowledge`: a path starting with `/`, without a trailing one. */
  readonly path: string
  /** Whether the request may read the knowledge. Called before anything else; a refusal is 401. */
  readonly authorize: (request: Request) => boolean
  /** Whether the request may turn the scribe on or off. Default: `authorize`. */
  readonly authorizeChange?: (request: Request) => boolean
  /** The store's checkpoints; without them `api/checkpoints` answers 404. */
  readonly checkpoints?: KnowledgeCheckpoints
  /** The scribe; without it `api/scribe` answers 404. */
  readonly scribe?: KnowledgeScribe
  /** The search index; without it `api/search` answers 404. */
  readonly index?: KnowledgeIndex
}

/** A handler that answers its own paths and `undefined` for every other. */
export type KnowledgeRouteHandler = (request: Request) => Promise<Response | undefined>

const NO_STORE = { 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 1024
const DEFAULT_LIST_LIMIT = 50
const MAX_LIST_LIMIT = 500
const DEFAULT_CHECKPOINT_LIMIT = 20
const MAX_CHECKPOINT_LIMIT = 200
const DEFAULT_SEARCH_LIMIT = 20
const MAX_SEARCH_LIMIT = 50
const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/
const ENTITY_PREFIX = '/api/entities/'
const TIMELINE_SUFFIX = '/timeline'
const ENTITY_ID = /^[A-Za-z0-9-]{1,64}$/
const PAGE_SECURITY = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })

/**
 * The explorer's routes over `options.store`. Throws `TypeError` when `options.path` is not an
 * absolute path without a trailing slash.
 */
export function knowledgeRoutes(options: KnowledgeRoutesOptions): KnowledgeRouteHandler {
  const { path, store } = options
  if (!isMountPath(path)) {
    throw new TypeError(
      `knowledgeRoutes: path must look like /control/knowledge, got ${JSON.stringify(path)}`,
    )
  }
  const authorizeChange = options.authorizeChange ?? options.authorize
  const page = knowledgeExplorerPage(path)

  return async (request) => {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname !== path && !pathname.startsWith(`${path}/`)) return undefined
    if (!options.authorize(request)) {
      return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
    }
    const rest = pathname.slice(path.length)
    if (rest === '/api/scribe') return scribeRoute(options.scribe, request, authorizeChange)
    if (request.method !== 'GET') return json(405, { error: 'method' }, { allow: 'GET' })
    const asset = staticAsset(rest, page)
    if (asset !== undefined) return asset
    if (rest.startsWith('/api/')) await store.reconcileVault()
    if (rest === '/api/entities') return listEntities(store, searchParams)
    if (rest === '/api/conflicts') {
      return json(200, {
        conflicts: store.conflicts().map((c) => ({ ...c, detectedAt: iso(c.detectedAt) })),
        diagnostics: store.diagnostics(),
      })
    }
    if (rest === '/api/search') return searchRoute(options.index, searchParams)
    if (rest === '/api/ontology') return json(200, ontologyView(store))
    if (rest === '/api/checkpoints') return listCheckpoints(options.checkpoints, searchParams)
    if (rest.startsWith(ENTITY_PREFIX)) {
      const tail = rest.slice(ENTITY_PREFIX.length)
      const wantsTimeline = tail.endsWith(TIMELINE_SUFFIX)
      const id = wantsTimeline ? tail.slice(0, -TIMELINE_SUFFIX.length) : tail
      const entity = ENTITY_ID.test(id) ? store.entity(id) : undefined
      if (entity === undefined) return json(404, { error: 'not_found', message: 'no such entity' })
      return json(200, wantsTimeline ? timelineOf(store, entity) : entityDetail(store, entity))
    }
    return json(404, { error: 'not_found' })
  }
}

/** The explorer page at the mount path and its script; `undefined` for any other path. */
function staticAsset(rest: string, page: string): Response | undefined {
  const headers = { ...NO_STORE, ...PAGE_SECURITY }
  if (rest === '' || rest === '/') {
    return new Response(page, {
      headers: { ...headers, 'content-type': 'text/html; charset=utf-8' },
    })
  }
  if (rest !== '/explorer.js') return undefined
  return new Response(KNOWLEDGE_EXPLORER_SCRIPT, {
    headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' },
  })
}

/** `/a/b`: segments of URL-safe characters, a leading slash and no trailing one. */
function isMountPath(path: string): boolean {
  const segments = path.split('/')
  return (
    segments[0] === '' &&
    segments.length > 1 &&
    segments.slice(1).every((s) => PATH_SEGMENT.test(s))
  )
}

function listEntities(store: KnowledgeStore, query: URLSearchParams): Response {
  const limit = boundedInteger(query.get('limit'), DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)
  if (limit === undefined)
    return json(400, {
      error: 'bad_limit',
      message: `limit must be 1 to ${String(MAX_LIST_LIMIT)}`,
    })
  const kindParam = query.get('kind') ?? ''
  const ontology = store.ontology()
  const kind = kindParam === '' ? undefined : resolveEntityType(ontology, kindParam)?.name
  if (kindParam !== '' && kind === undefined) {
    return json(400, {
      error: 'bad_kind',
      message: `kind must be one of ${[...ontology.entityTypes.keys()].join(', ')}`,
    })
  }
  const text = (query.get('q') ?? '').trim()
  const found =
    text === ''
      ? store
          .entities()
          .filter((entity) => kind === undefined || entity.kind === kind)
          .sort((a, b) => b.updatedAt - a.updatedAt)
      : store.findEntities(text, kind)
  return json(200, {
    total: found.length,
    entities: found.slice(0, limit).map((entity) => entitySummary(store, entity)),
  })
}

function entitySummary(store: KnowledgeStore, entity: KnowledgeEntity): Record<string, unknown> {
  const profile = store.profile(entity.id)
  return {
    ...entityView(store, entity),
    claims: profile.facts.length,
    openCommitments: profile.openCommitments.length,
  }
}

function entityDetail(store: KnowledgeStore, entity: KnowledgeEntity): Record<string, unknown> {
  const { entries } = store.timeline(entity.id)
  const facts = new Map<string, KnowledgeFact>()
  const commitments = new Map<string, KnowledgeCommitment>()
  for (const entry of entries) {
    if (entry.type === 'fact_recorded') facts.set(entry.fact.id, entry.fact)
    if (entry.type === 'commitment_recorded') commitments.set(entry.commitment.id, entry.commitment)
  }
  const all = [...facts.values()]
  return {
    entity: entityView(store, entity),
    claims: all.filter((fact) => fact.supersededBy === undefined).map(claimView),
    replacedClaims: all.filter((fact) => fact.supersededBy !== undefined).map(claimView),
    commitments: [...commitments.values()].map(commitmentView),
  }
}

/** The dated history, and one row per source (conversation or page) with the claims it gave. */
function timelineOf(store: KnowledgeStore, entity: KnowledgeEntity): Record<string, unknown> {
  const { entries } = store.timeline(entity.id)
  const sources = new Map<
    string,
    {
      source: Record<string, unknown>
      firstAt: number
      lastAt: number
      claims: number
      commitments: number
    }
  >()
  for (const entry of entries) {
    const source = sourceOf(entry)
    if (source === undefined) continue
    const key = sourceKey(source)
    const row = sources.get(key) ?? {
      source: sourceView(source),
      firstAt: entry.at,
      lastAt: entry.at,
      claims: 0,
      commitments: 0,
    }
    row.lastAt = Math.max(row.lastAt, entry.at)
    if (entry.type === 'fact_recorded') row.claims += 1
    else row.commitments += 1
    sources.set(key, row)
  }
  return {
    entity: entityView(store, entity),
    entries: entries.map(timelineEntryView),
    sources: [...sources.values()].map((row) => ({
      ...row,
      firstAt: iso(row.firstAt),
      lastAt: iso(row.lastAt),
    })),
  }
}

/** One source of records, as one row of the timeline's sources. */
function sourceKey(source: KnowledgeSource): string {
  switch (source.kind) {
    case 'conversation':
      return `conversation:${source.conversationId}`
    case 'url':
      return `url:${source.url}`
    case 'vault-edit':
      return `vault-edit:${source.path}`
    case 'mail':
      return `mail:${source.messageId}`
    case 'chat':
      return `chat:${source.platform}:${source.channelId}`
    case 'meeting-notes':
      return `meeting-notes:${source.path}`
  }
}

function sourceOf(entry: KnowledgeTimelineEntry): KnowledgeSource | undefined {
  if (entry.type === 'fact_recorded') return entry.fact.source
  if (entry.type === 'commitment_recorded') return entry.commitment.source
  return undefined
}

function searchRoute(index: KnowledgeIndex | undefined, query: URLSearchParams): Response {
  if (index === undefined)
    return json(404, { error: 'off', message: 'this store has no search index' })
  const text = (query.get('q') ?? '').trim()
  if (text === '') return json(400, { error: 'bad_query', message: 'q is empty' })
  const limit = boundedInteger(query.get('limit'), DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT)
  if (limit === undefined) {
    return json(400, {
      error: 'bad_limit',
      message: `limit must be 1 to ${String(MAX_SEARCH_LIMIT)}`,
    })
  }
  const result = index.search(text, { limit })
  return json(200, {
    queryMode: result.queryMode,
    hits: result.hits.map((hit) => ({
      recordKind: hit.recordKind,
      id: hit.id,
      entityId: hit.entityId,
      title: hit.title,
      body: hit.body,
      state: hit.state,
      ...(hit.via === undefined ? {} : { via: hit.via }),
    })),
  })
}

async function listCheckpoints(
  checkpoints: KnowledgeCheckpoints | undefined,
  query: URLSearchParams,
): Promise<Response> {
  if (checkpoints === undefined)
    return json(404, { error: 'off', message: 'this store keeps no checkpoints' })
  const limit = boundedInteger(query.get('limit'), DEFAULT_CHECKPOINT_LIMIT, MAX_CHECKPOINT_LIMIT)
  if (limit === undefined)
    return json(400, {
      error: 'bad_limit',
      message: `limit must be 1 to ${String(MAX_CHECKPOINT_LIMIT)}`,
    })
  const listed = await checkpoints.list(limit)
  return json(200, {
    checkpoints: listed.map((checkpoint) => ({ ...checkpoint, at: iso(checkpoint.at) })),
  })
}

async function scribeRoute(
  scribe: KnowledgeScribe | undefined,
  request: Request,
  authorizeChange: (request: Request) => boolean,
): Promise<Response> {
  if (scribe === undefined)
    return json(404, { error: 'off', message: 'no scribe runs on this store' })
  if (request.method === 'GET') return json(200, scribeView(scribe))
  if (request.method !== 'POST') return json(405, { error: 'method' }, { allow: 'GET, POST' })
  if (!authorizeChange(request)) {
    return json(403, {
      error: 'forbidden',
      message: 'this session may read the knowledge but not change the scribe',
    })
  }
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    return json(415, {
      error: 'content_type',
      message: 'send { "enabled": true | false } as application/json',
    })
  }
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) return json(413, { error: 'too_large' })
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return json(400, { error: 'bad_json', message: 'the body is not JSON' })
  }
  const enabled = (body as { enabled?: unknown } | null)?.enabled
  if (typeof enabled !== 'boolean') {
    return json(400, { error: 'bad_body', message: 'send { "enabled": true | false }' })
  }
  scribe.setEnabled(enabled)
  return json(200, scribeView(scribe))
}

function scribeView(scribe: KnowledgeScribe): Record<string, unknown> {
  const status = scribe.status()
  return {
    ...status,
    ...(status.lastRunAt === undefined ? {} : { lastRunAt: iso(status.lastRunAt) }),
  }
}

function ontologyView(store: KnowledgeStore): Record<string, unknown> {
  const ontology = store.ontology()
  return {
    name: ontology.name,
    entityTypes: [...ontology.entityTypes.values()].map((type) => ({
      name: type.name,
      label: type.label,
      aliases: type.aliases,
    })),
    relationships: [...ontology.relationships.values()].map((edge) => ({
      name: edge.name,
      label: edge.label,
    })),
  }
}

function entityView(store: KnowledgeStore, entity: KnowledgeEntity): Record<string, unknown> {
  return {
    id: entity.id,
    kind: entity.kind,
    name: entity.name,
    aliases: entity.aliases,
    ...(entity.fields === undefined ? {} : { fields: entity.fields }),
    ...(entity.mergedInto === undefined ? {} : { mergedInto: entity.mergedInto }),
    createdAt: iso(entity.createdAt),
    updatedAt: iso(entity.updatedAt),
    vaultPath: store.vaultPath(entity),
  }
}

function claimView(fact: KnowledgeFact): Record<string, unknown> {
  return {
    id: fact.id,
    claimKind: claimKindOf(fact),
    assertionOrigin: assertionOriginOf(fact),
    ...(fact.heldBy === undefined ? {} : { heldBy: fact.heldBy }),
    statement: fact.statement,
    source: sourceView(fact.source),
    ...(fact.withdrawnAt === undefined
      ? {}
      : { withdrawnAt: iso(fact.withdrawnAt), withdrawReason: fact.withdrawReason }),
    recordedAt: iso(fact.recordedAt),
    ...(fact.supersededBy === undefined
      ? {}
      : {
          supersededBy: fact.supersededBy,
          supersededAt: iso(fact.supersededAt ?? fact.recordedAt),
        }),
  }
}

function commitmentView(commitment: KnowledgeCommitment): Record<string, unknown> {
  return {
    id: commitment.id,
    direction: commitment.direction,
    description: commitment.description,
    status: commitment.status,
    ...(commitment.dueDate === undefined ? {} : { dueDate: commitment.dueDate }),
    source: sourceView(commitment.source),
    recordedAt: iso(commitment.recordedAt),
    ...(commitment.completedAt === undefined ? {} : { completedAt: iso(commitment.completedAt) }),
    ...(commitment.completionNote === undefined
      ? {}
      : { completionNote: commitment.completionNote }),
  }
}

function sourceView(source: KnowledgeSource): Record<string, unknown> {
  return { ...source }
}

/** `fallback` for an absent value, the integer for one within 1..max, `undefined` for anything else. */
function boundedInteger(raw: string | null, fallback: number, max: number): number | undefined {
  if (raw === null || raw === '') return fallback
  if (!/^\d+$/.test(raw)) return undefined
  const value = Number(raw)
  return value >= 1 && value <= max ? value : undefined
}

const iso = (ms: number): string => new Date(ms).toISOString()
