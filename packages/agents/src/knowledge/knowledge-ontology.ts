/**
 * The vocabulary of a knowledge store (OC-121): the entity types it files, the fields each type
 * carries and the typed relationships it allows between them.
 *
 * Without a file the store uses `loopzero-knowledge-default`. A store extends it with
 * `vault/ontology.yaml`:
 *
 * ```yaml
 * format: loopzero-knowledge-ontology-v1
 * extends: loopzero-knowledge-default
 * definitions:
 *   - name: researcher
 *     kind: entity
 *     directory: researchers
 *     aliases: [scientist]
 *     fields:
 *       - { name: specialty, type: string, required: true, values: [ecology, history] }
 *   - name: investigates
 *     kind: relationship
 *     from_types: [researcher]
 *     to_types: [project]
 * ```
 *
 * A definition whose name the default already has replaces it whole (fields, aliases and endpoints
 * are not merged). One file, one level: there is no chain of manifests and no import.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   the only path read is the ontology file inside the vault directory the store chose */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { parseDocument } from 'yaml'

import { KnowledgeOntologyError, type KnowledgeFieldValue } from './knowledge-types.js'

export const KNOWLEDGE_ONTOLOGY_FORMAT = 'loopzero-knowledge-ontology-v1'
const KNOWLEDGE_DEFAULT_ONTOLOGY = 'loopzero-knowledge-default'
/** The ontology file, relative to the vault directory. */
export const KNOWLEDGE_ONTOLOGY_FILE = 'ontology.yaml'

export const KNOWLEDGE_FIELD_TYPES = ['string', 'number', 'boolean', 'string[]'] as const
export type KnowledgeFieldType = (typeof KNOWLEDGE_FIELD_TYPES)[number]

export interface KnowledgeFieldDefinition {
  readonly name: string
  readonly type: KnowledgeFieldType
  readonly required: boolean
  /** For a `string` field: the values it may take. */
  readonly values?: readonly string[]
}

export interface KnowledgeEntityTypeDefinition {
  readonly name: string
  readonly label: string
  /** The directory of the vault its pages are filed under. */
  readonly directory: string
  /** Other names a request may use for this type (`company` for `organization`). */
  readonly aliases: readonly string[]
  readonly fields: readonly KnowledgeFieldDefinition[]
}

export interface KnowledgeRelationshipDefinition {
  readonly name: string
  readonly label: string
  /** The entity types an edge may start from; empty: any. */
  readonly fromTypes: readonly string[]
  /** The entity types an edge may end at; empty: any. */
  readonly toTypes: readonly string[]
}

export interface KnowledgeOntology {
  /** `loopzero-knowledge-default`, or the `name` of the file that extends it. */
  readonly name: string
  readonly entityTypes: ReadonlyMap<string, KnowledgeEntityTypeDefinition>
  readonly relationships: ReadonlyMap<string, KnowledgeRelationshipDefinition>
  /** SHA-256 of the effective definitions, so two readers can tell they hold the same vocabulary. */
  readonly fingerprint: string
}

const NAME = /^[a-z][a-z0-9_-]{0,47}$/
const DIRECTORY = /^[a-z0-9][a-z0-9_-]{0,47}$/
const RESERVED_DIRECTORIES = new Set(['.conflicts', '.git'])

const entity = (
  name: string,
  directory: string,
  options: { aliases?: string[]; fields?: KnowledgeFieldDefinition[] } = {},
): KnowledgeEntityTypeDefinition => ({
  name,
  label: name,
  directory,
  aliases: options.aliases ?? [],
  fields: options.fields ?? [],
})

const relationship = (
  name: string,
  fromTypes: string[] = [],
  toTypes: string[] = [],
): KnowledgeRelationshipDefinition => ({ name, label: name.replace(/_/g, ' '), fromTypes, toTypes })

const DEFAULT_ENTITY_TYPES: readonly KnowledgeEntityTypeDefinition[] = [
  entity('person', 'people', { fields: [{ name: 'role', type: 'string', required: false }] }),
  entity('organization', 'organizations', { aliases: ['company'] }),
  entity('project', 'projects', {
    fields: [
      {
        name: 'status',
        type: 'string',
        required: false,
        values: ['active', 'paused', 'completed', 'cancelled'],
      },
    ],
  }),
  entity('place', 'places'),
  entity('concept', 'concepts'),
  entity('meeting', 'meetings', {
    fields: [{ name: 'occurred_at', type: 'string', required: false }],
  }),
  entity('other', 'other'),
]

const DEFAULT_RELATIONSHIPS: readonly KnowledgeRelationshipDefinition[] = [
  relationship('works_at', ['person'], ['organization']),
  relationship('leads', ['person'], ['project']),
  relationship('member_of', ['person'], ['organization', 'project']),
  relationship('reports_to', ['person'], ['person']),
  relationship('founded', ['person'], ['organization']),
  relationship('attended', ['person'], ['meeting']),
  relationship('advises'),
  relationship('owes_to'),
  relationship('mentions'),
  relationship('relates_to'),
]

/** The default vocabulary: 7 entity types and 10 relationships. */
export function defaultKnowledgeOntology(): KnowledgeOntology {
  return build(KNOWLEDGE_DEFAULT_ONTOLOGY, DEFAULT_ENTITY_TYPES, DEFAULT_RELATIONSHIPS)
}

/**
 * The ontology `file` declares (the vault's `ontology.yaml`): the default, extended by the file
 * when it exists. Throws {@link KnowledgeOntologyError} for a file that cannot be used; any read error
 * other than an absent file (or an absent vault directory) is thrown as it is.
 */
export function loadKnowledgeOntology(file: string): KnowledgeOntology {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    // ENOTDIR: something that is not a directory stands where the vault should be, so no file is there.
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return defaultKnowledgeOntology()
    throw error
  }
  return parseKnowledgeOntology(text, file)
}

/** The ontology `text` declares, checked as {@link loadKnowledgeOntology} checks a file; `label` names it in errors. */
export function parseKnowledgeOntology(text: string, label: string): KnowledgeOntology {
  const fail = (detail: string): never => {
    throw new KnowledgeOntologyError(label, detail)
  }
  const document = parseDocument(text)
  const first = document.errors.at(0)
  if (first !== undefined) {
    const line = first.linePos?.[0]?.line
    const where = line === undefined ? '' : ` (line ${String(line)})`
    return fail(`not YAML${where}: ${first.message}`)
  }
  const raw: unknown = document.toJS()
  if (!isRecord(raw)) return fail('is not a mapping')
  if (raw.format !== KNOWLEDGE_ONTOLOGY_FORMAT) {
    fail(`format must be ${KNOWLEDGE_ONTOLOGY_FORMAT}, got ${JSON.stringify(raw.format)}`)
  }
  if (raw.extends !== undefined && raw.extends !== KNOWLEDGE_DEFAULT_ONTOLOGY) {
    fail(`extends must be ${KNOWLEDGE_DEFAULT_ONTOLOGY}, got ${JSON.stringify(raw.extends)}`)
  }
  const name = raw.name === undefined ? 'local' : raw.name
  if (typeof name !== 'string' || !NAME.test(name)) fail('name must be a lowercase identifier')
  const definitions = raw.definitions ?? []
  if (!Array.isArray(definitions)) return fail('definitions must be a list')
  const entities = new Map(DEFAULT_ENTITY_TYPES.map((d) => [d.name, d]))
  const relationships = new Map(DEFAULT_RELATIONSHIPS.map((d) => [d.name, d]))
  const declared = new Set<string>()
  definitions.forEach((definition: unknown, index: number) => {
    const where = `definition ${String(index + 1)}`
    if (!isRecord(definition)) return fail(`${where} is not a mapping`)
    const defName = definition.name
    if (typeof defName !== 'string' || !NAME.test(defName)) {
      return fail(`${where} has no lowercase name`)
    }
    if (declared.has(defName)) return fail(`${where} declares ${defName} twice`)
    declared.add(defName)
    const at = `${where} (${defName})`
    if (definition.kind === 'entity') {
      if (relationships.has(defName)) fail(`${at} is already a relationship`)
      entities.set(defName, readEntityType(definition, defName, at, fail))
    } else if (definition.kind === 'relationship') {
      if (entities.has(defName)) fail(`${at} is already an entity type`)
      relationships.set(defName, readRelationship(definition, defName, at, fail))
    } else {
      fail(`${at} has kind ${JSON.stringify(definition.kind)}; expected entity or relationship`)
    }
  })
  checkVocabulary(entities, relationships, fail)
  return build(name as string, [...entities.values()], [...relationships.values()])
}

/** The declared type `kind` names directly or by an alias; `undefined` when none does. */
export function resolveEntityType(
  ontology: KnowledgeOntology,
  kind: string,
): KnowledgeEntityTypeDefinition | undefined {
  const direct = ontology.entityTypes.get(kind)
  if (direct !== undefined) return direct
  for (const definition of ontology.entityTypes.values()) {
    if (definition.aliases.includes(kind)) return definition
  }
  return undefined
}

/**
 * The problem with `value` as the field `field` of a type, or `undefined` when it fits: a string of
 * one of the declared values, a finite number, a boolean, or a list of strings.
 */
export function fieldProblem(
  field: KnowledgeFieldDefinition,
  value: KnowledgeFieldValue,
): string | undefined {
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string' || value.trim() === '') return 'must be a nonempty string'
      if (field.values !== undefined && !field.values.includes(value)) {
        return `must be one of ${field.values.join(', ')}`
      }
      return undefined
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? undefined : 'must be a number'
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'must be true or false'
    case 'string[]':
      return Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() !== '')
        ? undefined
        : 'must be a list of nonempty strings'
  }
}

function readEntityType(
  raw: Record<string, unknown>,
  name: string,
  at: string,
  fail: (detail: string) => never,
): KnowledgeEntityTypeDefinition {
  const directory = raw.directory
  if (
    typeof directory !== 'string' ||
    !DIRECTORY.test(directory) ||
    RESERVED_DIRECTORIES.has(directory)
  ) {
    fail(`${at} needs a directory of lowercase letters, digits, hyphens or underscores`)
  }
  const aliases = stringList(raw.aliases, `${at} aliases`, fail)
  for (const alias of aliases)
    if (!NAME.test(alias))
      fail(`${at} has the alias ${JSON.stringify(alias)}, not a lowercase name`)
  const fieldsRaw = raw.fields ?? []
  if (!Array.isArray(fieldsRaw)) fail(`${at} fields must be a list`)
  const seen = new Set<string>()
  const fields = (fieldsRaw as unknown[]).map((field, index): KnowledgeFieldDefinition => {
    const fieldAt = `${at} field ${String(index + 1)}`
    if (!isRecord(field)) return fail(`${fieldAt} is not a mapping`)
    if (typeof field.name !== 'string' || !NAME.test(field.name))
      return fail(`${fieldAt} has no lowercase name`)
    if (seen.has(field.name)) fail(`${fieldAt} repeats ${field.name}`)
    seen.add(field.name)
    if (!(KNOWLEDGE_FIELD_TYPES as readonly unknown[]).includes(field.type)) {
      fail(
        `${fieldAt} has type ${JSON.stringify(field.type)}; expected ${KNOWLEDGE_FIELD_TYPES.join(', ')}`,
      )
    }
    if (field.required !== undefined && typeof field.required !== 'boolean')
      fail(`${fieldAt} required must be true or false`)
    const values =
      field.values === undefined ? undefined : stringList(field.values, `${fieldAt} values`, fail)
    if (values !== undefined && field.type !== 'string')
      fail(`${fieldAt} has values but is not a string field`)
    return {
      name: field.name,
      type: field.type as KnowledgeFieldType,
      required: field.required === true,
      ...(values === undefined ? {} : { values }),
    }
  })
  return {
    name,
    label: typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label.trim() : name,
    directory,
    aliases,
    fields,
  }
}

function readRelationship(
  raw: Record<string, unknown>,
  name: string,
  at: string,
  fail: (detail: string) => never,
): KnowledgeRelationshipDefinition {
  return {
    name,
    label:
      typeof raw.label === 'string' && raw.label.trim() !== ''
        ? raw.label.trim()
        : name.replace(/_/g, ' '),
    fromTypes: stringList(raw.from_types, `${at} from_types`, fail),
    toTypes: stringList(raw.to_types, `${at} to_types`, fail),
  }
}

/** Every endpoint names a declared type; no two types share a directory or an alias. */
function checkVocabulary(
  entities: ReadonlyMap<string, KnowledgeEntityTypeDefinition>,
  relationships: ReadonlyMap<string, KnowledgeRelationshipDefinition>,
  fail: (detail: string) => never,
): void {
  const directories = new Map<string, string>()
  const aliases = new Map<string, string>()
  for (const definition of entities.values()) {
    const other = directories.get(definition.directory)
    if (other !== undefined)
      fail(`${definition.name} and ${other} share the directory ${definition.directory}`)
    directories.set(definition.directory, definition.name)
    for (const alias of definition.aliases) {
      const holder = aliases.get(alias) ?? (entities.has(alias) ? alias : undefined)
      if (holder !== undefined)
        fail(`the alias ${alias} of ${definition.name} is already ${holder}`)
      aliases.set(alias, definition.name)
    }
  }
  for (const definition of relationships.values()) {
    for (const type of [...definition.fromTypes, ...definition.toTypes]) {
      if (!entities.has(type))
        fail(`relationship ${definition.name} names the undeclared entity type ${type}`)
    }
  }
}

function build(
  name: string,
  entities: readonly KnowledgeEntityTypeDefinition[],
  relationships: readonly KnowledgeRelationshipDefinition[],
): KnowledgeOntology {
  const sortedEntities = [...entities].sort((a, b) => a.name.localeCompare(b.name))
  const sortedRelationships = [...relationships].sort((a, b) => a.name.localeCompare(b.name))
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ name, entities: sortedEntities, relationships: sortedRelationships }))
    .digest('hex')
  return {
    name,
    entityTypes: new Map(entities.map((d) => [d.name, d])),
    relationships: new Map(relationships.map((d) => [d.name, d])),
    fingerprint,
  }
}

function stringList(value: unknown, at: string, fail: (detail: string) => never): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && v.trim() !== '')) {
    return fail(`${at} must be a list of strings`)
  }
  return value as string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
