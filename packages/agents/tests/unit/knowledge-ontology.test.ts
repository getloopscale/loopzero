import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  defaultKnowledgeOntology,
  parseKnowledgeOntology,
  resolveEntityType,
} from '../../src/knowledge/knowledge-ontology.js'
import { createKnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { KnowledgeInputError, KnowledgeOntologyError } from '../../src/knowledge/knowledge-types.js'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'knowledge-ontology-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const said = { kind: 'conversation' as const, conversationId: 'c-1', excerpt: 'said so' }

const RESEARCHER = `format: loopzero-knowledge-ontology-v1
extends: loopzero-knowledge-default
name: lab
definitions:
  - name: researcher
    kind: entity
    directory: researchers
    aliases: [scientist]
    fields:
      - { name: specialty, type: string, required: true, values: [ecology, history] }
  - name: investigates
    kind: relationship
    from_types: [researcher]
    to_types: [project]
`

describe('the knowledge ontology', () => {
  it('declares seven entity types and ten relationships by default', () => {
    const ontology = defaultKnowledgeOntology()

    expect([...ontology.entityTypes.keys()]).toEqual([
      'person',
      'organization',
      'project',
      'place',
      'concept',
      'meeting',
      'other',
    ])
    expect(ontology.relationships.size).toBe(10)
    expect(resolveEntityType(ontology, 'company')?.name).toBe('organization')
  })

  it('adds the types a file declares to the default', () => {
    const ontology = parseKnowledgeOntology(RESEARCHER, 'ontology.yaml')

    expect(ontology.name).toBe('lab')
    expect(ontology.entityTypes.get('researcher')).toMatchObject({ directory: 'researchers' })
    expect(ontology.entityTypes.has('person')).toBe(true)
    expect(ontology.relationships.get('investigates')).toMatchObject({ fromTypes: ['researcher'] })
    expect(ontology.fingerprint).not.toBe(defaultKnowledgeOntology().fingerprint)
  })

  it.each([
    ['another format', 'format: other-v1\n', /format must be/],
    ['YAML that does not parse', 'format: [unclosed\n', /not YAML \(line/],
    [
      'a directory two types share',
      'format: loopzero-knowledge-ontology-v1\ndefinitions:\n  - { name: lab, kind: entity, directory: people }\n',
      /share the directory people/,
    ],
    [
      'the reserved conflicts directory',
      'format: loopzero-knowledge-ontology-v1\ndefinitions:\n  - { name: lab, kind: entity, directory: .conflicts }\n',
      /needs a directory/,
    ],
    [
      'a relationship to an undeclared type',
      'format: loopzero-knowledge-ontology-v1\ndefinitions:\n  - { name: funds, kind: relationship, to_types: [grant] }\n',
      /undeclared entity type grant/,
    ],
    [
      'a field of an unknown type',
      'format: loopzero-knowledge-ontology-v1\ndefinitions:\n  - name: lab\n    kind: entity\n    directory: labs\n    fields: [{ name: size, type: decimal }]\n',
      /has type "decimal"/,
    ],
  ])('refuses %s', (_label, text, message) => {
    expect(() => parseKnowledgeOntology(text, 'ontology.yaml')).toThrow(KnowledgeOntologyError)
    expect(() => parseKnowledgeOntology(text, 'ontology.yaml')).toThrow(message)
  })

  it('refuses to open a store whose vault holds a bad ontology', async () => {
    await mkdir(join(directory, 'vault'), { recursive: true })
    await writeFile(join(directory, 'vault', 'ontology.yaml'), 'format: nope\n')

    expect(() => createKnowledgeStore(join(directory, 'knowledge.json'))).toThrow(
      KnowledgeOntologyError,
    )
  })

  it('files an entity of a declared type under its directory and checks its fields', async () => {
    await mkdir(join(directory, 'vault'), { recursive: true })
    await writeFile(join(directory, 'vault', 'ontology.yaml'), RESEARCHER)
    const store = createKnowledgeStore(join(directory, 'knowledge.json'), {
      vault: {
        onError: (error) => {
          throw error
        },
      },
    })

    await expect(
      store.recordFact({
        entity: { name: 'Marina', kind: 'scientist' },
        statement: 'Marina studies bees.',
        source: said,
      }),
    ).rejects.toThrow(/requires the field specialty/)
    await expect(
      store.recordFact({
        entity: { name: 'Marina', kind: 'researcher', fields: { specialty: 'physics' } },
        statement: 'Marina studies bees.',
        source: said,
      }),
    ).rejects.toThrow(KnowledgeInputError)
    const { entity } = await store.recordFact({
      entity: { name: 'Marina', kind: 'scientist', fields: { specialty: 'ecology' } },
      statement: 'Marina studies bees.',
      source: said,
    })

    expect(entity.kind).toBe('researcher')
    expect(store.vaultPath(entity)).toMatch(/^researchers\/marina-/)
    const page = await readFile(join(directory, 'vault', store.vaultPath(entity)), 'utf8')
    expect(page).toContain('fields:\n  specialty: ecology')
  })

  it("checks a connection's label and the types at its ends", async () => {
    await mkdir(join(directory, 'vault'), { recursive: true })
    await writeFile(join(directory, 'vault', 'ontology.yaml'), RESEARCHER)
    const store = createKnowledgeStore(join(directory, 'knowledge.json'))
    const marina = { name: 'Marina', kind: 'researcher', fields: { specialty: 'ecology' } } as const

    await expect(
      store.recordRelationship({
        from: marina,
        to: { name: 'Acme', kind: 'organization' },
        label: 'investigates',
        source: said,
      }),
    ).rejects.toThrow(/ends at project, not at the organization Acme/)
    await expect(
      store.recordRelationship({
        from: marina,
        to: { name: 'Bees', kind: 'project' },
        label: 'likes',
        source: said,
      }),
    ).rejects.toThrow(/label must be a relationship the ontology declares/)
    const { relationship } = await store.recordRelationship({
      from: marina,
      to: { name: 'Bees', kind: 'project' },
      label: 'investigates',
      source: said,
    })

    expect(relationship.label).toBe('investigates')
  })

  it('reports a record whose type the ontology stopped declaring, and keeps reading it', async () => {
    const file = join(directory, 'knowledge.json')
    await mkdir(join(directory, 'vault'), { recursive: true })
    await writeFile(join(directory, 'vault', 'ontology.yaml'), RESEARCHER)
    const first = createKnowledgeStore(file)
    await first.recordFact({
      entity: { name: 'Marina', kind: 'researcher', fields: { specialty: 'ecology' } },
      statement: 'Marina studies bees.',
      source: said,
    })
    await rm(join(directory, 'vault', 'ontology.yaml'))

    const store = createKnowledgeStore(file)

    expect(store.entities()).toHaveLength(1)
    expect(store.diagnostics()).toEqual([
      expect.stringMatching(/type researcher, which the ontology does not declare/),
    ])
    expect(store.vaultPath(store.entities()[0]!)).toMatch(/^other\//)
  })
})
