import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createKnowledgeCheckpoints,
  KnowledgeCheckpointError,
} from '../../src/knowledge/knowledge-checkpoints.js'
import { createKnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { KnowledgeInputError, KnowledgeStoreError } from '../../src/knowledge/knowledge-types.js'

let root: string
let file: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'knowledge-checkpoints-'))
  file = join(root, 'project', '.assistant', 'knowledge', 'knowledge.json')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const said = { kind: 'conversation' as const, conversationId: 'c-1' }

function git(cwd: string, ...args: string[]): string {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the test runs the Git the code under test runs
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function openWithHistory(errors: unknown[] = []) {
  const history = createKnowledgeCheckpoints(file)
  const store = createKnowledgeStore(file, {
    checkpoints: { history, onError: (error) => errors.push(error) },
  })
  return { history, store }
}

describe('knowledge checkpoints', () => {
  it('commits the knowledge file after every change, newest first, in a repository of its own', async () => {
    const { history, store } = openWithHistory()

    const { fact } = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana works at Acme.',
      source: said,
    })
    await store.recordCommitment({
      entity: { id: fact.entityId },
      direction: 'owed-to-owner',
      description: 'Ana sends the contract.',
      source: said,
    })

    const listed = await history.list()
    expect(listed.map((c) => c.message)).toEqual([
      expect.stringMatching(/^record com-[0-9a-f]{8} with Ana$/),
      `record ${fact.id} about Ana`,
    ])
    expect(listed[0]?.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(existsSync(join(root, 'project', '.assistant', 'knowledge', '.git'))).toBe(true)
    expect(git(join(root, 'project', '.assistant', 'knowledge'), 'ls-files').trim()).toBe(
      'knowledge.json',
    )
  })

  it('never touches a repository that encloses the knowledge directory', async () => {
    const project = join(root, 'project')
    await mkdir(project, { recursive: true })
    git(project, 'init', '--quiet')
    await writeFile(join(project, 'readme.txt'), 'hello')
    const { store } = openWithHistory()

    await store.recordFact({
      entity: { name: 'Ana' },
      statement: 'Ana works at Acme.',
      source: said,
    })

    expect(git(project, 'log', '--oneline', '--all').trim()).toBe('')
    expect(git(project, 'diff', '--cached', '--name-only').trim()).toBe('')
  })

  it('restores the file as it was at a checkpoint, and commits the restore so it can be undone', async () => {
    const { history, store } = openWithHistory()
    await store.recordFact({
      entity: { name: 'Ana' },
      statement: 'Ana works at Acme.',
      source: said,
    })
    const [first] = await history.list()
    await store.recordFact({
      entity: { name: 'Bruno' },
      statement: 'Bruno works at Initech.',
      source: said,
    })

    const restored = await store.restore(first!.commit)

    expect(store.entities().map((e) => e.name)).toEqual(['Ana'])
    expect(restored?.message).toBe(`restore ${first!.commit}`)
    expect((await history.list()).map((c) => c.message)[0]).toBe(`restore ${first!.commit}`)
    // Another process opening the file sees the restored version.
    expect(
      createKnowledgeStore(file)
        .entities()
        .map((e) => e.name),
    ).toEqual(['Ana'])
  })

  it('refuses a restore of an unknown commit or a version that is not knowledge, changing nothing', async () => {
    const { history, store } = openWithHistory()
    await store.recordFact({
      entity: { name: 'Ana' },
      statement: 'Ana works at Acme.',
      source: said,
    })
    const before = await readFile(file, 'utf8')
    // A version of the file that is not knowledge, committed by hand.
    await writeFile(file, '{"version": 9}')
    await history.commit('broken by hand')
    const [broken] = await history.list()
    await writeFile(file, before)

    await expect(store.restore('deadbeef')).rejects.toMatchObject({
      code: 'KNOWLEDGE_CHECKPOINT_NOT_FOUND',
    })
    await expect(store.restore(broken!.commit)).rejects.toBeInstanceOf(KnowledgeStoreError)
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('keeps a change when the git executable is missing and reports a typed error', async () => {
    const errors: unknown[] = []
    const history = createKnowledgeCheckpoints(file, { gitBinary: join(root, 'no-such-git') })
    const store = createKnowledgeStore(file, {
      checkpoints: { history, onError: (error) => errors.push(error) },
    })

    await store.recordFact({
      entity: { name: 'Ana' },
      statement: 'Ana works at Acme.',
      source: said,
    })

    expect(
      createKnowledgeStore(file)
        .entities()
        .map((e) => e.name),
    ).toEqual(['Ana'])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(KnowledgeCheckpointError)
    expect(errors[0]).toMatchObject({ code: 'KNOWLEDGE_GIT_MISSING' })
    await expect(history.list()).resolves.toEqual([])
  })

  it('commits nothing when the file did not change since the last checkpoint', async () => {
    const { history, store } = openWithHistory()
    await store.recordFact({
      entity: { name: 'Ana' },
      statement: 'Ana works at Acme.',
      source: said,
    })

    await expect(history.commit('again')).resolves.toBeUndefined()
    expect(await history.list()).toHaveLength(1)
  })

  it('refuses a restore on a store opened without checkpoints', async () => {
    const store = createKnowledgeStore(file)

    await expect(store.restore('abcdef1')).rejects.toBeInstanceOf(KnowledgeInputError)
  })
})
