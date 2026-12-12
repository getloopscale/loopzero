import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type {
  KnowledgeCheckpoint,
  KnowledgeCheckpoints,
} from '../../src/knowledge/knowledge-checkpoints.js'
import type { KnowledgeExtractor } from '../../src/knowledge/knowledge-extractor.js'
import {
  knowledgeRoutes,
  type KnowledgeRouteHandler,
} from '../../src/knowledge/knowledge-routes.js'
import {
  createKnowledgeScribe,
  type KnowledgeScribe,
} from '../../src/knowledge/knowledge-scribe.js'
import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'

let dir: string
let store: KnowledgeStore
let checkpoints: KnowledgeCheckpoints
let scribe: KnowledgeScribe
let routes: KnowledgeRouteHandler

const OWNER = 'Bearer owner-token'
const READER = 'Bearer reader-token'

const idleExtractor: KnowledgeExtractor = {
  extract: (input) =>
    Promise.resolve({
      conversationId: input.conversationId,
      facts: [],
      commitments: [],
      superseded: [],
      skipped: [],
    }),
}

/**
 * The checkpoints in memory, held to the `KnowledgeCheckpoints` contract. These routes only list
 * what the history returns; Git itself is tested in `knowledge-checkpoints.test.ts`. With the real
 * one, each `seed()` spawned Git about twenty times, and under a loaded CI runner one case here
 * passed the 5 s test timeout (CI run 48923796069, 17.7 s for the file against under 1 s locally).
 */
function checkpointsInMemory(file: string): KnowledgeCheckpoints {
  const commits: (KnowledgeCheckpoint & { text: string })[] = []
  return {
    file,
    commit: (message) => {
      const text = existsSync(file) ? readFileSync(file, 'utf8') : undefined
      if (text === undefined || text === commits[0]?.text) return Promise.resolve(undefined)
      const commit = createHash('sha256')
        .update(`${String(commits.length)}\n${text}`)
        .digest('hex')
        .slice(0, 40)
      const checkpoint = { commit, at: Date.now(), message }
      commits.unshift({ ...checkpoint, text })
      return Promise.resolve(checkpoint)
    },
    list: (limit) =>
      Promise.resolve(
        commits
          .slice(0, limit ?? commits.length)
          .map(({ commit, at, message }) => ({ commit, at, message })),
      ),
    read: (commit) => {
      const found = commits.find((entry) => entry.commit.startsWith(commit))
      return found === undefined
        ? Promise.reject(new Error(`no checkpoint ${commit}`))
        : Promise.resolve(found.text)
    },
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'knowledge-routes-'))
  const file = join(dir, 'knowledge', 'knowledge.json')
  let clock = Date.parse('2026-12-02T10:00:00Z')
  checkpoints = checkpointsInMemory(file)
  store = createKnowledgeStore(file, {
    now: () => (clock += 60_000),
    vault: {
      onError: (error) => {
        throw error
      },
    },
    checkpoints: {
      history: checkpoints,
      onError: (error) => {
        throw error
      },
    },
  })
  scribe = createKnowledgeScribe({ extractor: idleExtractor })
  routes = knowledgeRoutes({
    store,
    path: '/control/knowledge',
    checkpoints,
    scribe,
    authorize: (request) => [OWNER, READER].includes(request.headers.get('authorization') ?? ''),
    authorizeChange: (request) => request.headers.get('authorization') === OWNER,
  })
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function call(path: string, init: RequestInit & { as?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.as !== '') headers.set('authorization', init.as ?? OWNER)
  const answer = await routes(new Request(`http://127.0.0.1${path}`, { ...init, headers }))
  if (answer === undefined) throw new Error(`no answer for ${path}`)
  return answer
}

async function body(
  path: string,
  init: RequestInit & { as?: string } = {},
): Promise<Record<string, any>> {
  const response = await call(path, init)
  expect(response.status, await response.clone().text()).toBe(200)
  return (await response.json()) as Record<string, any>
}

/** Teodora, with a replaced fact, a commitment, and Initech with a decision, from two conversations. */
async function seed() {
  const { entity: teodora, fact: old } = await store.recordFact({
    entity: { name: 'Teodora Quillan', kind: 'person' },
    statement: 'Teodora works at Initech.',
    source: {
      kind: 'conversation',
      conversationId: 'telegram:42',
      excerpt: 'Teodora works at Initech now',
    },
  })
  await store.recordFact({
    entity: { id: teodora.id },
    statement: 'Teodora works at Acme Robotics.',
    supersedes: old.id,
    source: {
      kind: 'conversation',
      conversationId: 'telegram:43',
      excerpt: 'Teodora moved to Acme Robotics',
    },
  })
  await store.recordCommitment({
    entity: { id: teodora.id },
    direction: 'owed-by-owner',
    description: 'Send Teodora the slides.',
    source: {
      kind: 'conversation',
      conversationId: 'telegram:43',
      excerpt: 'I owe Teodora the slides',
    },
  })
  const { entity: initech } = await store.recordFact({
    entity: { name: 'Initech', kind: 'organization' },
    statement: 'Initech chose Postgres for billing.',
    claimKind: 'decision',
    source: {
      kind: 'url',
      url: 'https://example.com/minutes',
      excerpt: 'Initech will use Postgres for billing',
    },
  })
  return { teodora, initech, old }
}

describe('the knowledge explorer routes', () => {
  it('answers 401 before reading anything when authorize refuses, and leaves other paths alone', async () => {
    const refused = await call('/control/knowledge/api/entities', { as: '' })
    const other = await routes(new Request('http://127.0.0.1/control/knowledgebase'))

    expect(refused.status).toBe(401)
    expect(refused.headers.get('www-authenticate')).toBe('Bearer')
    expect(other).toBeUndefined()
  })

  it('lists entities newest first and finds them by name, kind and alias, each with its vault page and counts', async () => {
    const { teodora, initech } = await seed()

    const all = await body('/control/knowledge/api/entities')
    const people = await body('/control/knowledge/api/entities?kind=person')
    const found = await body('/control/knowledge/api/entities?q=teodora')

    expect(all.entities.map((e: { id: string }) => e.id)).toEqual([initech.id, teodora.id])
    expect(people.entities.map((e: { id: string }) => e.id)).toEqual([teodora.id])
    expect(found.entities[0]).toMatchObject({
      id: teodora.id,
      kind: 'person',
      name: 'Teodora Quillan',
      claims: 1,
      openCommitments: 1,
      vaultPath: expect.stringMatching(/^people\/teodora-quillan-[0-9a-f]{8}\.md$/),
    })
    expect((await call('/control/knowledge/api/entities?kind=planet')).status).toBe(400)
    expect((await call('/control/knowledge/api/entities?limit=0')).status).toBe(400)
  })

  it("returns an entity's claims with their kind, excerpt and source, its commitments and its replaced claims", async () => {
    const { teodora, initech, old } = await seed()

    const person = await body(`/control/knowledge/api/entities/${teodora.id}`)
    const organization = await body(`/control/knowledge/api/entities/${initech.id}`)

    expect(person.claims).toEqual([
      expect.objectContaining({
        claimKind: 'fact',
        statement: 'Teodora works at Acme Robotics.',
        source: {
          kind: 'conversation',
          conversationId: 'telegram:43',
          excerpt: 'Teodora moved to Acme Robotics',
        },
      }),
    ])
    expect(person.replacedClaims).toEqual([
      expect.objectContaining({ id: old.id, supersededBy: person.claims[0].id }),
    ])
    expect(person.commitments).toEqual([
      expect.objectContaining({
        status: 'open',
        direction: 'owed-by-owner',
        description: 'Send Teodora the slides.',
      }),
    ])
    expect(organization.claims).toEqual([
      expect.objectContaining({
        claimKind: 'decision',
        source: {
          kind: 'url',
          url: 'https://example.com/minutes',
          excerpt: 'Initech will use Postgres for billing',
        },
      }),
    ])
    expect((await call('/control/knowledge/api/entities/ent-ffffffff')).status).toBe(404)
  })

  it('returns the timeline oldest first and one row per source with the claims and commitments it gave', async () => {
    const { teodora } = await seed()

    const timeline = await body(`/control/knowledge/api/entities/${teodora.id}/timeline`)

    expect(timeline.entries.map((e: { type: string }) => e.type)).toEqual([
      'entity_created',
      'fact_recorded',
      'fact_recorded',
      'fact_superseded',
      'commitment_recorded',
    ])
    const ats = timeline.entries.map((e: { at: string }) => e.at)
    expect(ats).toEqual([...ats].sort((a, b) => a.localeCompare(b)))
    expect(timeline.sources).toEqual([
      expect.objectContaining({
        source: expect.objectContaining({ conversationId: 'telegram:42' }),
        claims: 1,
        commitments: 0,
      }),
      expect.objectContaining({
        source: expect.objectContaining({ conversationId: 'telegram:43' }),
        claims: 1,
        commitments: 1,
      }),
    ])
  })

  it('lists the checkpoints newest first', async () => {
    await seed()

    const listed = await body('/control/knowledge/api/checkpoints?limit=2')

    expect(listed.checkpoints).toHaveLength(2)
    expect(listed.checkpoints[0].message).toMatch(/^record fact-[0-9a-f]{8} about Initech$/)
    expect(listed.checkpoints[0].commit).toMatch(/^[0-9a-f]{40}$/)
  })

  it('turns the scribe off and on with a JSON body, and refuses a reader and a form post', async () => {
    const off = await body('/control/knowledge/api/scribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    const byReader = await call('/control/knowledge/api/scribe', {
      as: READER,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    const asForm = await call('/control/knowledge/api/scribe', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'enabled=true',
    })
    const read = await body('/control/knowledge/api/scribe', { as: READER })

    expect(off.enabled).toBe(false)
    expect(byReader.status).toBe(403)
    expect(asForm.status).toBe(415)
    expect(read).toMatchObject({ enabled: false, maxRunsPerDay: 200 })
    expect(
      scribe.observe({ conversationId: 'c', messages: [{ role: 'user', text: 'hello there' }] }),
    ).toBe('disabled')
  })

  it('serves the explorer page under a policy that runs only its own script, and refuses a write to a read route', async () => {
    const page = await call('/control/knowledge')
    const script = await call('/control/knowledge/explorer.js')
    const write = await call('/control/knowledge/api/entities', { method: 'POST' })

    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'")
    const html = await page.text()
    expect(html).toContain('<script src="/control/knowledge/explorer.js"></script>')
    expect(html).not.toMatch(/<script>/)
    expect(await script.text()).not.toContain('innerHTML')
    expect(write.status).toBe(405)
  })

  it('answers api/ontology with the entity types and relationship labels the store loaded', async () => {
    const ontology = await body('/control/knowledge/api/ontology')

    expect(ontology.name).toBe('loopzero-knowledge-default')
    expect(ontology.entityTypes.map((type: { name: string }) => type.name)).toEqual([
      'person',
      'organization',
      'project',
      'place',
      'concept',
      'meeting',
      'other',
    ])
    expect(ontology.relationships.length).toBeGreaterThan(0)
  })

  it('gives the timeline one source row per mail, chat channel and meeting-notes file', async () => {
    const entity = { name: 'Acme', kind: 'organization' } as const
    await store.recordFact({
      entity,
      statement: 'Acme renewed for 2027.',
      source: {
        kind: 'mail',
        messageId: 'm-1',
        from: 'b@outside.test',
        receivedAt: 1,
        excerpt: 'renewed for 2027',
      },
    })
    await store.recordFact({
      entity,
      statement: 'Acme moved its office.',
      source: {
        kind: 'chat',
        platform: 'slack',
        channelId: 'C1',
        messageId: '1.0',
        author: 'U1',
        postedAt: 2,
      },
    })
    const { entity: acme } = await store.recordFact({
      entity,
      statement: 'Acme hires in March.',
      source: { kind: 'meeting-notes', path: 'standup.md', modifiedAt: 3 },
    })

    const timeline = await body(`/control/knowledge/api/entities/${acme.id}/timeline`)

    expect(timeline.sources.map((row: { source: { kind: string } }) => row.source.kind)).toEqual([
      'mail',
      'chat',
      'meeting-notes',
    ])
  })

  it('refuses a mount path that is not an absolute path without a trailing slash', () => {
    for (const path of ['knowledge', '/knowledge/', '/', '/a b']) {
      expect(() => knowledgeRoutes({ store, path, authorize: () => true })).toThrow(TypeError)
    }
  })
})
