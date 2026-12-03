import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { KnowledgeVaultConflictError } from '../../src/knowledge/knowledge-types.js'

let root: string
let directory: string
let file: string
let errors: unknown[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'knowledge-reconcile-'))
  directory = join(root, 'knowledge')
  file = join(directory, 'knowledge.json')
  errors = []
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function openVault(): KnowledgeStore {
  let clock = Date.parse('2026-12-02T10:00:00Z')
  return createKnowledgeStore(file, {
    now: () => (clock += 1000),
    vault: { onError: (error) => errors.push(error) },
  })
}

const said = (excerpt: string) => ({
  kind: 'conversation' as const,
  conversationId: 'telegram:42',
  excerpt,
})

async function pageOf(
  store: KnowledgeStore,
  entityId: string,
): Promise<{ path: string; text: string }> {
  const entity = store.entity(entityId)
  if (entity === undefined) throw new Error(`no entity ${entityId}`)
  const path = join(directory, 'vault', store.vaultPath(entity))
  return { path, text: await readFile(path, 'utf8') }
}

/** Write `text` as a hand edit: a later modification time than the store's own write. */
async function handEdit(path: string, text: string): Promise<void> {
  await writeFile(path, text)
}

async function seed(store: KnowledgeStore) {
  const decision = await store.recordFact({
    entity: { name: 'Billing service', kind: 'project' },
    statement: 'We chose Postgres over SQLite for the billing service.',
    claimKind: 'decision',
    source: said('vamos de Postgres no billing'),
  })
  const fact = await store.recordFact({
    entity: { id: decision.entity.id },
    statement: 'The billing service runs in us-east-1.',
    source: said('billing roda em us-east-1'),
  })
  return { entityId: decision.entity.id, decision: decision.fact, fact: fact.fact }
}

describe('reading hand edits of the vault back into the store', () => {
  it('corrects a claim whose statement was edited by hand, keeping the old one as replaced', async () => {
    const store = openVault()
    const { entityId, decision } = await seed(store)
    const page = await pageOf(store, entityId)
    await handEdit(
      page.path,
      page.text.replace(
        'We chose Postgres over SQLite for the billing service.',
        'We chose CockroachDB over Postgres for the billing service.',
      ),
    )

    const report = await store.reconcileVault()

    expect(report.applied).toHaveLength(1)
    const old = store.snapshot().facts.get(decision.id)
    expect(old?.supersededBy).toBeDefined()
    const current = store.profile(entityId).facts.find((f) => f.claimKind === 'decision')
    expect(current).toMatchObject({
      statement: 'We chose CockroachDB over Postgres for the billing service.',
      assertionOrigin: 'user_belief',
      source: { kind: 'vault-edit' },
    })
    // The page is written again from the store, with the new claim's id.
    const rewritten = await pageOf(store, entityId)
    expect(rewritten.text).toContain(`\`${current?.id ?? ''}\``)
    expect(rewritten.text).toMatch(/## Replaced claims\n\n- We chose Postgres/)
    expect(errors).toEqual([])
  })

  it('withdraws a current claim whose line was removed from the page', async () => {
    const store = openVault()
    const { entityId, fact } = await seed(store)
    const page = await pageOf(store, entityId)
    const lines = page.text.split('\n')
    const at = lines.findIndex((line) => line.includes(fact.id))
    // The headline, its quote and its source line.
    lines.splice(at, 3)
    await handEdit(page.path, lines.join('\n'))

    await store.reconcileVault()

    expect(store.snapshot().facts.get(fact.id)?.withdrawnAt).toBeDefined()
    expect(store.profile(entityId).facts.map((f) => f.id)).not.toContain(fact.id)
    expect((await pageOf(store, entityId)).text).toMatch(
      /## Withdrawn claims\n\n- The billing service runs/,
    )
  })

  it("records a new line under a claim section as the owner's claim of that kind", async () => {
    const store = openVault()
    const { entityId } = await seed(store)
    const page = await pageOf(store, entityId)
    await handEdit(
      page.path,
      page.text
        .replace('## Facts\n\n', '## Facts\n\n- The billing service bills in euros.\n')
        .replace('## Facts', '## Beliefs\n\n- Postgres will be enough for five years.\n\n## Facts'),
    )

    await store.reconcileVault()

    const facts = store.profile(entityId).facts
    expect(facts.find((f) => f.statement === 'The billing service bills in euros.')).toMatchObject({
      claimKind: 'fact',
      assertionOrigin: 'user_belief',
    })
    expect(
      facts.find((f) => f.statement === 'Postgres will be enough for five years.'),
    ).toMatchObject({
      claimKind: 'belief',
      heldBy: 'owner',
    })
  })

  it('updates the name, aliases and fields changed in the frontmatter', async () => {
    const store = openVault()
    const { entityId } = await seed(store)
    const page = await pageOf(store, entityId)
    await handEdit(
      page.path,
      page.text.replace('aliases: []\n', 'aliases:\n  - Billing\nfields:\n  status: active\n'),
    )

    await store.reconcileVault()

    expect(store.entity(entityId)).toMatchObject({
      aliases: ['Billing'],
      fields: { status: 'active' },
    })
    expect(store.findEntities('billing').map((e) => e.id)).toEqual([entityId])
  })

  it('refuses a field the ontology does not declare, as a conflict that applies nothing', async () => {
    const store = openVault()
    const { entityId } = await seed(store)
    const page = await pageOf(store, entityId)
    await handEdit(
      page.path,
      page.text.replace('aliases: []\n', 'aliases: []\nfields:\n  budget: 10\n'),
    )

    await store.reconcileVault()

    expect(store.entity(entityId)?.fields).toBeUndefined()
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(KnowledgeVaultConflictError)
  })

  it('applies nothing of a page that also holds an edit it cannot read, keeps the page and copies it', async () => {
    const store = openVault()
    const { entityId, decision, fact } = await seed(store)
    const page = await pageOf(store, entityId)
    const edited = page.text
      .replace('The billing service runs in us-east-1.', 'The billing service runs in eu-west-1.')
      .replace('  > vamos de Postgres no billing', '  > the excerpt changed by hand')
    await handEdit(page.path, edited)

    const report = await store.reconcileVault()

    expect(report.conflicts).toEqual([store.vaultPath(store.entity(entityId)!)])
    // Neither edit is applied: not the readable one either.
    expect(store.snapshot().facts.get(fact.id)?.supersededBy).toBeUndefined()
    expect(store.snapshot().facts.get(decision.id)?.supersededBy).toBeUndefined()
    expect(await readFile(page.path, 'utf8')).toBe(edited)
    const conflict = errors[0] as KnowledgeVaultConflictError
    expect(conflict).toBeInstanceOf(KnowledgeVaultConflictError)
    expect(conflict.items.map((item) => item.id)).toEqual([decision.id])
    expect(await readFile(join(directory, 'vault', conflict.copy), 'utf8')).toBe(edited)
    expect(store.conflicts()).toHaveLength(1)

    // A later change of the store keeps the conflicting page as the owner wrote it, and does not report it again.
    await store.recordFact({
      entity: { id: entityId },
      statement: 'The billing service has an on-call rotation.',
      source: said('billing tem plantão'),
    })
    expect(await readFile(page.path, 'utf8')).toBe(edited)
    expect(errors).toHaveLength(1)
  })

  it('reports a conflict when an item changed both on the page and in the store', async () => {
    const store = openVault()
    const { entityId, fact } = await seed(store)
    const page = await pageOf(store, entityId)
    // Another writer, without the vault, replaces the fact in the file.
    const other = createKnowledgeStore(file)
    await other.recordFact({
      entity: { id: entityId },
      statement: 'The billing service runs in sa-east-1.',
      source: said('billing foi pra sa-east-1'),
      supersedes: fact.id,
    })
    await handEdit(
      page.path,
      page.text.replace(
        'The billing service runs in us-east-1.',
        'The billing service runs in eu-west-1.',
      ),
    )

    await store.reconcileVault()

    const conflict = errors[0] as KnowledgeVaultConflictError
    expect(conflict).toBeInstanceOf(KnowledgeVaultConflictError)
    expect(conflict.items[0]).toMatchObject({
      id: fact.id,
      reason: expect.stringMatching(/both on the page and in the store/),
    })
    expect(store.profile(entityId).facts.map((f) => f.statement)).toContain(
      'The billing service runs in sa-east-1.',
    )
    expect(store.profile(entityId).facts.map((f) => f.statement)).not.toContain(
      'The billing service runs in eu-west-1.',
    )
  })

  it('clears a conflict once the page is put back, and writes the page again', async () => {
    const store = openVault()
    const { entityId } = await seed(store)
    const page = await pageOf(store, entityId)
    await handEdit(page.path, page.text.replace('## Facts', '## Notes'))
    await store.reconcileVault()
    expect(store.conflicts()).toHaveLength(1)

    await handEdit(page.path, page.text)
    await store.reconcileVault()

    expect(store.conflicts()).toEqual([])
    await store.recordFact({
      entity: { id: entityId },
      statement: 'The billing service has an on-call rotation.',
      source: said('billing tem plantão'),
    })
    expect((await pageOf(store, entityId)).text).toContain('on-call rotation')
  })

  it('never reads a page the store failed to write as a hand edit', async () => {
    const store = openVault()
    const { entityId } = await seed(store)
    const page = await pageOf(store, entityId)
    const typeDirectory = join(directory, 'vault', 'projects')
    await chmod(typeDirectory, 0o500)
    try {
      await store.recordFact({
        entity: { id: entityId },
        statement: 'The billing service has an on-call rotation.',
        source: said('billing tem plantão'),
      })
    } finally {
      await chmod(typeDirectory, 0o700)
    }
    expect(errors).toHaveLength(1)
    expect(await readFile(page.path, 'utf8')).toBe(page.text)

    // Any later change reads every page first.
    await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana leads billing.',
      source: said('Ana lidera'),
    })

    expect(store.profile(entityId).facts).toHaveLength(3)
    expect(store.conflicts()).toEqual([])
    expect(errors).toHaveLength(1)
  })

  it('writes a removed page again instead of withdrawing its records', async () => {
    const store = openVault()
    const { entityId } = await seed(store)
    const page = await pageOf(store, entityId)
    await rm(page.path)

    await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana leads billing.',
      source: said('Ana lidera o billing'),
    })

    expect(store.profile(entityId).facts).toHaveLength(2)
    expect(existsSync(page.path)).toBe(true)
  })

  it('reports a title line changed without its frontmatter as a conflict', async () => {
    const store = openVault()
    const { entityId } = await seed(store)
    const page = await pageOf(store, entityId)

    await handEdit(page.path, page.text.replace('# Billing service', '# Billing platform'))
    await store.reconcileVault()

    expect((errors[0] as KnowledgeVaultConflictError).items[0]?.id).toBe('#header')
    expect(store.entity(entityId)?.name).toBe('Billing service')
  })

  it('copies a page no entity owns to the conflicts and leaves the store as it was', async () => {
    const store = openVault()
    await seed(store)
    const stray = join(directory, 'vault', 'projects', 'someone-new.md')
    await writeFile(stray, '---\nname: Someone\n---\n\n# Someone\n')

    await store.reconcileVault()

    expect(store.entities()).toHaveLength(1)
    expect((errors[0] as KnowledgeVaultConflictError).path).toBe('projects/someone-new.md')
    const copies = await readdir(join(directory, 'vault', '.conflicts'))
    expect(copies).toHaveLength(1)
  })

  it('reads a version 1 store and writes its pages again without a conflict', async () => {
    await mkdir(join(directory, 'vault', 'people'), { recursive: true })
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        entities: [
          {
            id: 'ent-00000001',
            kind: 'person',
            name: 'Ana',
            aliases: [],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        facts: [],
        commitments: [],
      }),
    )
    await writeFile(
      join(directory, 'vault', 'people', 'ana-00000001.md'),
      '---\nformat: old\n---\n\n# Ana\n',
    )
    const store = openVault()

    await store.recordFact({
      entity: { id: 'ent-00000001' },
      statement: 'Ana works at Acme.',
      source: said('Ana trabalha na Acme'),
    })

    expect(errors).toEqual([])
    const saved = JSON.parse(await readFile(file, 'utf8')) as {
      version: number
      projection: Record<string, unknown>
    }
    expect(saved.version).toBe(2)
    expect(Object.keys(saved.projection)).toEqual(['people/ana-00000001.md'])
    expect(await readFile(join(directory, 'vault', 'people', 'ana-00000001.md'), 'utf8')).toContain(
      'Ana works at Acme.',
    )
  })

  // The in-process mutex queues the 16 writes one after another, each a reload, a vault read and a
  // save: about 260ms alone, past 5s when the disk is shared with a full parallel run.
  it('keeps every change when two stores write the same file at once', async () => {
    await mkdir(directory, { recursive: true })
    const first = createKnowledgeStore(file)
    const second = createKnowledgeStore(file)
    const writes = Array.from({ length: 8 }, (_, i) => [
      first.recordFact({
        entity: { name: 'Ana', kind: 'person' },
        statement: `First note ${String(i)}.`,
        source: said('x'),
      }),
      second.recordFact({
        entity: { name: 'Bruno', kind: 'person' },
        statement: `Second note ${String(i)}.`,
        source: said('y'),
      }),
    ]).flat()

    await Promise.all(writes)

    const reopened = createKnowledgeStore(file)
    expect(reopened.snapshot().facts.size).toBe(16)
  }, 30_000)
})
