import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { createKnowledgeCheckpoints } from '../../src/knowledge/knowledge-checkpoints.js'
import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { knowledgeVaultPath } from '../../src/knowledge/knowledge-vault.js'

let root: string
let directory: string
let file: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'knowledge-vault-'))
  directory = join(root, 'project', '.assistant', 'knowledge')
  file = join(directory, 'knowledge.json')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): string {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the test runs the Git the code under test runs
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function openVault(errors: unknown[] = []): KnowledgeStore {
  let clock = Date.parse('2026-12-02T10:00:00Z')
  return createKnowledgeStore(file, {
    now: () => clock++,
    vault: { onError: (error) => errors.push(error) },
    checkpoints: {
      history: createKnowledgeCheckpoints(file),
      onError: (error) => errors.push(error),
    },
  })
}

/** The frontmatter and the body of a vault page. */
function splitPage(text: string): { frontmatter: Record<string, unknown>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  if (match === null) throw new Error(`no frontmatter in:\n${text}`)
  return { frontmatter: parse(match[1] ?? '') as Record<string, unknown>, body: match[2] ?? '' }
}

const said = (excerpt: string) => ({
  kind: 'conversation' as const,
  conversationId: 'telegram:42',
  excerpt,
})

describe('the knowledge vault', () => {
  it('writes one typed Markdown page per entity with each claim under its kind, its excerpt and its source', async () => {
    const store = openVault()
    const { entity: teodora } = await store.recordFact({
      entity: { name: 'Teodora Quillan', kind: 'person', aliases: ['Teo'] },
      statement: 'Teodora Quillan is head of procurement at Initech.',
      source: said('Teodora Quillan is our new head of procurement at Initech'),
    })
    const { entity: lisbon } = await store.recordFact({
      entity: { name: 'Lisbon office move', kind: 'project' },
      statement: 'The Lisbon office move uses Postgres instead of SQLite.',
      claimKind: 'decision',
      source: said('we decided the Lisbon office move goes with Postgres, not SQLite'),
    })
    await store.recordCommitment({
      entity: { id: teodora.id },
      direction: 'owed-by-owner',
      description: 'Send Teodora the Q4 budget slides.',
      dueDate: '2026-12-04',
      source: said('I promised Teodora the Q4 budget slides by Friday'),
    })

    const teodoraPage = join(directory, 'vault', knowledgeVaultPath(teodora))
    const lisbonPage = join(directory, 'vault', knowledgeVaultPath(lisbon))
    expect(knowledgeVaultPath(teodora)).toMatch(/^people\/teodora-quillan-[0-9a-f]{8}\.md$/)
    expect(knowledgeVaultPath(lisbon)).toMatch(/^projects\/lisbon-office-move-[0-9a-f]{8}\.md$/)
    expect(statSync(teodoraPage).mode & 0o777).toBe(0o600)

    const person = splitPage(await readFile(teodoraPage, 'utf8'))
    expect(person.frontmatter).toMatchObject({
      format: 'loopzero-knowledge-page-v1',
      id: teodora.id,
      kind: 'person',
      name: 'Teodora Quillan',
      aliases: ['Teo'],
      claim_counts: { fact: 1, decision: 0, preference: 0, event: 0 },
      open_commitments: 1,
    })
    expect(person.body).toContain('# Teodora Quillan')
    expect(person.body).toMatch(
      /## Facts\n\n- Teodora Quillan is head of procurement at Initech\. \(`fact-[0-9a-f]{8}`, fact, recorded 2026-12-02T10:00:00\.\d{3}Z\)\n {2}> Teodora Quillan is our new head of procurement at Initech\n {2}Source: conversation `telegram:42`/,
    )
    expect(person.body).toMatch(
      /## Commitments\n\n- Send Teodora the Q4 budget slides\. \(`com-[0-9a-f]{8}`, open, owed by the owner, due 2026-12-04/,
    )
    expect(person.body).toContain('  > I promised Teodora the Q4 budget slides by Friday')

    const project = splitPage(await readFile(lisbonPage, 'utf8'))
    expect(project.frontmatter).toMatchObject({
      kind: 'project',
      claim_counts: { decision: 1, fact: 0 },
    })
    expect(project.body).toMatch(
      /## Decisions\n\n- The Lisbon office move uses Postgres instead of SQLite\./,
    )
    expect(project.body).toContain(
      '  > we decided the Lisbon office move goes with Postgres, not SQLite',
    )
  })

  it('moves a replaced claim under its own heading, naming the claim that replaced it', async () => {
    const store = openVault()
    const { entity, fact: old } = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana works at Initech.',
      source: said('Ana works at Initech these days'),
    })
    const { fact: current } = await store.recordFact({
      entity: { id: entity.id },
      statement: 'Ana works at Acme Robotics.',
      supersedes: old.id,
      source: said('Ana left Initech and joined Acme Robotics'),
    })

    const { body } = splitPage(
      await readFile(join(directory, 'vault', knowledgeVaultPath(entity)), 'utf8'),
    )
    expect(body).toMatch(/## Facts\n\n- Ana works at Acme Robotics\./)
    expect(body).toContain(
      `## Replaced claims\n\n- Ana works at Initech. (\`${old.id}\`, fact, recorded`,
    )
    expect(body).toContain(`replaced by \`${current.id}\``)
  })

  it('commits the vault pages with the knowledge file in the vault repository, never the enclosing one', async () => {
    const project = join(root, 'project')
    await mkdir(project, { recursive: true })
    git(project, 'init', '--quiet')
    const store = openVault()

    const { entity } = await store.recordFact({
      entity: { name: 'Initech', kind: 'organization' },
      statement: 'Initech sells printers.',
      source: said('Initech is the printer company'),
    })

    expect(
      git(directory, 'ls-files')
        .trim()
        .split('\n')
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(
      ['knowledge.json', `vault/${knowledgeVaultPath(entity)}`].sort((a, b) => a.localeCompare(b)),
    )
    const changed = git(directory, 'log', '-1', '--name-only', '--format=%s').trim().split('\n')
    expect(changed[0]).toMatch(/^record fact-[0-9a-f]{8} about Initech$/)
    expect(
      changed
        .slice(1)
        .filter((line) => line !== '')
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(
      ['knowledge.json', `vault/${knowledgeVaultPath(entity)}`].sort((a, b) => a.localeCompare(b)),
    )
    expect(git(project, 'log', '--oneline', '--all').trim()).toBe('')
    expect(git(project, 'diff', '--cached', '--name-only').trim()).toBe('')
  })

  it('removes the page of an entity a restore takes away, and commits the removal', async () => {
    const store = openVault()
    const history = createKnowledgeCheckpoints(file)
    await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana works at Acme.',
      source: said('Ana works at Acme'),
    })
    const first = (await history.list()).at(0)!
    const { entity: bruno } = await store.recordFact({
      entity: { name: 'Bruno', kind: 'person' },
      statement: 'Bruno lives in Porto.',
      source: said('Bruno lives in Porto'),
    })
    const brunoPage = join(directory, 'vault', knowledgeVaultPath(bruno))
    expect(existsSync(brunoPage)).toBe(true)

    await store.restore(first.commit)

    expect(existsSync(brunoPage)).toBe(false)
    expect(git(directory, 'ls-files', 'vault').trim().split('\n')).toHaveLength(1)
    expect(git(directory, 'status', '--porcelain').trim()).toBe('')
  })

  it('escapes markup in a record so a Markdown viewer renders none of it, and keeps the frontmatter closed', async () => {
    const store = openVault()
    const { entity } = await store.recordFact({
      entity: { name: 'Mallory <img src=x onerror=alert(1)>', kind: 'person' },
      statement: 'Mallory wrote <script>alert(1)</script> & left.',
      source: said('---\nkind: organization\n<iframe src="https://example.invalid">'),
    })

    const text = await readFile(join(directory, 'vault', knowledgeVaultPath(entity)), 'utf8')
    const { frontmatter, body } = splitPage(text)
    expect(frontmatter.kind).toBe('person')
    expect(frontmatter.name).toBe('Mallory <img src=x onerror=alert(1)>')
    expect(body).not.toMatch(/<(script|img|iframe)/)
    expect(body).toContain('Mallory wrote &lt;script&gt;alert(1)&lt;/script&gt; &amp; left.')
    expect(body).toContain('  > ---\n  > kind: organization\n  > &lt;iframe')
  })

  it('keeps the change when the vault cannot be written, and reports the error', async () => {
    const errors: unknown[] = []
    await mkdir(directory, { recursive: true })
    // A file where the vault directory should be: every page write fails.
    await writeFile(join(directory, 'vault'), 'not a directory')
    const store = openVault(errors)

    const { entity } = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana works at Acme.',
      source: said('Ana works at Acme'),
    })

    expect(createKnowledgeStore(file).profile(entity.id).facts).toHaveLength(1)
    expect(errors.length).toBeGreaterThanOrEqual(1)
    expect((errors[0] as NodeJS.ErrnoException).code).toMatch(/^(EEXIST|ENOTDIR)$/)
  })

  it('reads a store written before claim kinds existed, each claim as a fact', async () => {
    await mkdir(directory, { recursive: true })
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
        facts: [
          {
            id: 'fact-00000001',
            entityId: 'ent-00000001',
            statement: 'Ana works at Acme.',
            source: { kind: 'conversation', conversationId: 'c-1' },
            recordedAt: 1,
          },
        ],
        commitments: [],
      }),
    )
    const store = openVault()

    await store.recordFact({
      entity: { id: 'ent-00000001' },
      statement: 'Ana prefers mornings.',
      claimKind: 'preference',
      source: said('Ana prefers morning meetings'),
    })

    const { frontmatter } = splitPage(
      await readFile(join(directory, 'vault', 'people', 'ana-00000001.md'), 'utf8'),
    )
    expect(frontmatter.claim_counts).toEqual({
      fact: 1,
      preference: 1,
      decision: 0,
      event: 0,
      belief: 0,
    })
  })
})
