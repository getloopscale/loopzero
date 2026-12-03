/**
 * The knowledge vault: the store rendered as typed Markdown pages, one file per entity, in a
 * directory beside the store file (OC-121). A page opens with YAML frontmatter that types it (its
 * id, type, name, aliases and fields) and lists every current claim about the entity under its kind
 * (decisions, facts, preferences, beliefs, events), then its commitments, its typed connections,
 * the claims later replaced and the claims withdrawn, each with the excerpt it was taken from and
 * its source.
 *
 * The JSON file stays the record the store reads. The vault is written from it after every change,
 * and the store keeps, per page, the hash of every item it wrote (the projection), so a hand edit of
 * a page is read back as operations on the store (`knowledge-vault-reconcile.ts`) instead of being
 * overwritten. A page whose hand edit conflicts with the store is not rewritten until the conflict
 * is resolved.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   every path is under the vault directory the store chose; a file name is built from an entity's
   type directory, a slug of letters, digits and hyphens, and the entity id, never from a raw name */
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { stringify } from 'yaml'

import type { KnowledgeState, ProjectedPage } from './knowledge-file.js'
import { defaultKnowledgeOntology, type KnowledgeOntology } from './knowledge-ontology.js'
import {
  assertionOriginOf,
  KNOWLEDGE_CLAIM_KINDS,
  claimKindOf,
  type KnowledgeClaimKind,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeFact,
  type KnowledgeRelationship,
  type KnowledgeSource,
} from './knowledge-types.js'

/** The vault's directory, beside the store file: `<directory of the file>/vault`. */
export const KNOWLEDGE_VAULT_DIRECTORY = 'vault'

/** The `format` of a vault page's frontmatter. */
export const KNOWLEDGE_PAGE_FORMAT = 'loopzero-knowledge-page-v1'

/** Where pages whose hand edit conflicts with the store are copied, relative to the vault. */
export const KNOWLEDGE_CONFLICTS_DIRECTORY = '.conflicts'

/** The directory each entity type of the default ontology is filed under. */
export const KNOWLEDGE_VAULT_KIND_DIRECTORIES: Readonly<Record<string, string>> =
  Object.fromEntries(
    [...defaultKnowledgeOntology().entityTypes.values()].map((d) => [d.name, d.directory]),
  )

/** The pseudo-item of a page that holds its title lines, which are written from the frontmatter. */
export const PAGE_HEADER_ITEM = '#header'

/** The section titles of a page, by what they hold. */
export const CLAIM_SECTION_TITLES: Readonly<Record<KnowledgeClaimKind, string>> = {
  decision: 'Decisions',
  fact: 'Facts',
  preference: 'Preferences',
  belief: 'Beliefs',
  event: 'Events',
}
export const COMMITMENTS_SECTION = 'Commitments'
export const CONNECTIONS_SECTION = 'Connections'
export const REPLACED_SECTION = 'Replaced claims'
export const WITHDRAWN_SECTION = 'Withdrawn claims'

/** The order the claim sections appear in on a page: decisions first, as the owner asks for them most. */
const CLAIM_SECTION_ORDER: readonly KnowledgeClaimKind[] = [
  'decision',
  'fact',
  'preference',
  'belief',
  'event',
]

const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700
const MAX_SLUG_CHARS = 60
const MAX_MERGE_HOPS = 8

/** One rendered page: its text, and the hashes the projection keeps of it. */
export interface RenderedPage {
  readonly entityId: string
  readonly text: string
  /** The canonical frontmatter values a hand edit may change: type, name, aliases, fields. */
  readonly entityHash: string
  /** Each item's text, by record id (and {@link PAGE_HEADER_ITEM}). */
  readonly items: ReadonlyMap<string, string>
}

/**
 * The page of `entity`, relative to the vault directory: `<type directory>/<slug of the name>-<id>.md`,
 * for example `people/teodora-quillan-1a2b3c4d.md`. The id keeps two entities of the same name apart.
 * `directory` is the type's directory in the store's ontology; by default the default ontology's, or
 * `other` for a type it does not declare.
 */
export function knowledgeVaultPath(
  entity: Pick<KnowledgeEntity, 'id' | 'kind' | 'name'>,
  directory: string = KNOWLEDGE_VAULT_KIND_DIRECTORIES[entity.kind] ?? 'other',
): string {
  const suffix = entity.id.replace(/^ent-/, '').replace(/[^a-z0-9-]/gi, '')
  return `${directory}/${slug(entity.name)}-${suffix}.md`
}

/** The page of `entity` under `ontology`: its type's directory, `other` for a type it does not declare. */
export function vaultPathIn(ontology: KnowledgeOntology, entity: KnowledgeEntity): string {
  return knowledgeVaultPath(entity, ontology.entityTypes.get(entity.kind)?.directory ?? 'other')
}

/** SHA-256 of `text`, hex. */
export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** The canonical form of what a hand edit may change in the frontmatter, hashed. */
export function entityHashOf(values: {
  readonly kind: string
  readonly name: string
  readonly aliases: readonly string[]
  readonly fields?: Readonly<Record<string, unknown>>
}): string {
  const fields = values.fields ?? {}
  const sorted = Object.fromEntries(
    Object.keys(fields)
      .sort((a, b) => a.localeCompare(b))
      .map((key) => [key, fields[key]]),
  )
  return hashText(
    JSON.stringify({
      kind: values.kind,
      name: values.name,
      aliases: [...values.aliases],
      fields: sorted,
    }),
  )
}

/** The entity `entityId` stands for: itself, or the entity it was merged into, followed to the end. */
export function survivorOf(state: KnowledgeState, entityId: string): KnowledgeEntity | undefined {
  let entity = state.entities.get(entityId)
  for (let hop = 0; entity?.mergedInto !== undefined && hop < MAX_MERGE_HOPS; hop++) {
    entity = state.entities.get(entity.mergedInto)
  }
  return entity?.mergedInto === undefined ? entity : undefined
}

/** A fact neither replaced nor withdrawn. */
export function isCurrentFact(fact: KnowledgeFact): boolean {
  return fact.supersededBy === undefined && fact.withdrawnAt === undefined
}

/** Every page of the vault for `state`, by path relative to the vault directory. */
export function renderKnowledgeVault(
  state: KnowledgeState,
  ontology: KnowledgeOntology,
): Map<string, RenderedPage> {
  const pages = new Map<string, RenderedPage>()
  for (const entity of state.entities.values()) {
    if (entity.mergedInto !== undefined) continue
    pages.set(vaultPathIn(ontology, entity), renderEntityPage(state, entity))
  }
  return pages
}

/**
 * The projection of `pages`: their hashes, keeping the conflict of a page `skip` leaves unwritten,
 * whose projection stays as it was so the hand edit is still compared against what the store wrote.
 */
export function projectionOf(
  pages: ReadonlyMap<string, RenderedPage>,
  previous: ReadonlyMap<string, ProjectedPage>,
  skip: ReadonlySet<string>,
): Map<string, ProjectedPage> {
  const projection = new Map<string, ProjectedPage>()
  for (const [path, page] of pages) {
    const held = previous.get(path)
    if (skip.has(path) && held !== undefined) {
      projection.set(path, held)
      continue
    }
    projection.set(path, {
      entityId: page.entityId,
      pageHash: hashText(page.text),
      entityHash: page.entityHash,
      items: Object.fromEntries([...page.items].map(([id, text]) => [id, hashText(text)])),
    })
  }
  return projection
}

/**
 * Write `pages` under `<directory>/vault`: a page whose text changed is written to a temporary
 * sibling and renamed over the old one, mode 0600; a page in `skip` (a conflict the owner has to
 * resolve) is left as it is; a `.md` file in a type directory that is no page any more (after a
 * restore or a merge) is removed. Directories that start with a dot are never touched.
 */
export async function writeKnowledgeVault(
  directory: string,
  pages: ReadonlyMap<string, RenderedPage>,
  skip: ReadonlySet<string> = new Set(),
): Promise<void> {
  const root = join(directory, KNOWLEDGE_VAULT_DIRECTORY)
  await mkdir(root, { recursive: true, mode: DIRECTORY_MODE })
  for (const [relative, page] of pages) {
    if (skip.has(relative)) continue
    const file = join(root, relative)
    if ((await readIfPresent(file)) === page.text) continue
    await mkdir(dirname(file), { recursive: true, mode: DIRECTORY_MODE })
    const temporary = `${file}.${String(process.pid)}.tmp`
    await writeFile(temporary, page.text, { encoding: 'utf8', mode: FILE_MODE })
    await rename(temporary, file)
  }
  for (const relative of await listVaultPages(root)) {
    if (!pages.has(relative) && !skip.has(relative)) await rm(join(root, relative))
  }
}

/** The `.md` files one level down in the vault's type directories, relative to the vault; none when it is absent. */
export async function listVaultPages(root: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await listIfPresent(root)) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue
    for (const page of await listIfPresent(join(root, entry.name))) {
      if (page.isFile() && page.name.endsWith('.md')) found.push(`${entry.name}/${page.name}`)
    }
  }
  return found.sort((a, b) => a.localeCompare(b))
}

function renderEntityPage(state: KnowledgeState, entity: KnowledgeEntity): RenderedPage {
  const owned = (entityId: string): boolean => survivorOf(state, entityId)?.id === entity.id
  const facts = [...state.facts.values()].filter((fact) => owned(fact.entityId))
  const current = facts.filter(isCurrentFact)
  const replaced = facts.filter((f) => f.supersededBy !== undefined && f.withdrawnAt === undefined)
  const withdrawn = facts.filter((f) => f.withdrawnAt !== undefined)
  const commitments = [...state.commitments.values()].filter((c) => owned(c.entityId))
  const edges = [...state.relationships.values()].filter(
    (edge) => edge.withdrawnAt === undefined && (owned(edge.fromId) || owned(edge.toId)),
  )
  const mergedFrom = [...state.entities.values()]
    .filter((other) => other.mergedInto === entity.id)
    .map((other) => other.id)
  const frontmatter = stringify({
    format: KNOWLEDGE_PAGE_FORMAT,
    id: entity.id,
    kind: entity.kind,
    name: entity.name,
    aliases: [...entity.aliases],
    ...(entity.fields === undefined || Object.keys(entity.fields).length === 0
      ? {}
      : { fields: entity.fields }),
    created_at: iso(entity.createdAt),
    updated_at: iso(entity.updatedAt),
    claim_counts: Object.fromEntries(
      KNOWLEDGE_CLAIM_KINDS.map((kind) => [
        kind,
        current.filter((fact) => claimKindOf(fact) === kind).length,
      ]),
    ),
    open_commitments: commitments.filter((c) => c.status === 'open').length,
    ...(mergedFrom.length === 0 ? {} : { merged_from: mergedFrom }),
  })
  const items = new Map<string, string>()
  const header = [`# ${inline(entity.name)}`]
  if (entity.aliases.length > 0)
    header.push('', `Also known as: ${entity.aliases.map(inline).join(', ')}`)
  items.set(PAGE_HEADER_ITEM, header.join('\n'))
  const lines = ['---', frontmatter.trimEnd(), '---', '', ...header, '']
  const section = (title: string, blocks: readonly [string, string][]): void => {
    if (blocks.length === 0) return
    lines.push(`## ${title}`, '')
    for (const [id, block] of blocks) {
      items.set(id, block)
      lines.push(block)
    }
    lines.push('')
  }
  for (const kind of CLAIM_SECTION_ORDER) {
    section(
      CLAIM_SECTION_TITLES[kind],
      current.filter((fact) => claimKindOf(fact) === kind).map((fact) => [fact.id, factItem(fact)]),
    )
  }
  section(
    COMMITMENTS_SECTION,
    commitments.map((c) => [c.id, commitmentItem(c)]),
  )
  section(
    CONNECTIONS_SECTION,
    edges.map((edge) => [edge.id, relationshipItem(state, edge)]),
  )
  section(
    REPLACED_SECTION,
    replaced.map((fact) => [fact.id, factItem(fact)]),
  )
  section(
    WITHDRAWN_SECTION,
    withdrawn.map((fact) => [fact.id, factItem(fact)]),
  )
  return {
    entityId: entity.id,
    text: `${lines.join('\n').trimEnd()}\n`,
    entityHash: entityHashOf(entity),
    items,
  }
}

/** The headline of a claim: its statement, then its id and dates in parentheses. */
function factItem(fact: KnowledgeFact): string {
  const origin = assertionOriginOf(fact)
  const heldBy = fact.heldBy === undefined ? '' : `, held by ${inline(fact.heldBy)}`
  const originNote = origin === 'source' ? '' : `, origin ${origin}`
  const replaced =
    fact.supersededBy === undefined
      ? ''
      : `, replaced by \`${fact.supersededBy}\` on ${iso(fact.supersededAt ?? fact.recordedAt)}`
  const withdrawn =
    fact.withdrawnAt === undefined
      ? ''
      : `, withdrawn ${iso(fact.withdrawnAt)}: ${inline(fact.withdrawReason ?? '')}`
  return [
    `- ${inline(fact.statement)} (\`${fact.id}\`, ${claimKindOf(fact)}${heldBy}${originNote}, recorded ${iso(fact.recordedAt)}${replaced}${withdrawn})`,
    ...evidence(fact.source),
  ].join('\n')
}

function commitmentItem(commitment: KnowledgeCommitment): string {
  const who = commitment.direction === 'owed-by-owner' ? 'owed by the owner' : 'owed to the owner'
  const due = commitment.dueDate === undefined ? '' : `, due ${commitment.dueDate}`
  const done = commitment.completedAt === undefined ? '' : `, done ${iso(commitment.completedAt)}`
  const note =
    commitment.completionNote === undefined ? [] : [`  Note: ${inline(commitment.completionNote)}`]
  return [
    `- ${inline(commitment.description)} (\`${commitment.id}\`, ${commitment.status}, ${who}${due}, recorded ${iso(commitment.recordedAt)}${done})`,
    ...evidence(commitment.source),
    ...note,
  ].join('\n')
}

function relationshipItem(state: KnowledgeState, edge: KnowledgeRelationship): string {
  const name = (id: string): string => inline(survivorOf(state, id)?.name ?? id)
  return [
    `- ${name(edge.fromId)} ${edge.label} ${name(edge.toId)} (\`${edge.id}\`, ${edge.label}, recorded ${iso(edge.recordedAt)})`,
    ...evidence(edge.source),
  ].join('\n')
}

/** The excerpt as a quote under the item, then where it came from. */
function evidence(source: KnowledgeSource): string[] {
  const quote =
    source.excerpt === undefined
      ? []
      : source.excerpt.split(/\r?\n/).map((line) => `  > ${escapeText(line)}`.trimEnd())
  if (source.kind === 'conversation') {
    return [...quote, `  Source: conversation \`${inlineCode(source.conversationId)}\``]
  }
  if (source.kind === 'vault-edit') {
    return [
      ...quote,
      `  Source: hand edit of \`${inlineCode(source.path)}\` read ${iso(source.observedAt)}`,
    ]
  }
  if (source.kind === 'mail') {
    const subject = source.subject === undefined ? '' : ` "${inline(source.subject)}"`
    return [
      ...quote,
      `  Source: mail${subject} from \`${inlineCode(source.from)}\` received ${iso(source.receivedAt)} (\`${inlineCode(source.messageId)}\`)`,
    ]
  }
  if (source.kind === 'chat') {
    return [
      ...quote,
      `  Source: ${inline(source.platform)} message \`${inlineCode(source.messageId)}\` by \`${inlineCode(source.author)}\` in \`${inlineCode(source.channelId)}\` posted ${iso(source.postedAt)}`,
    ]
  }
  if (source.kind === 'meeting-notes') {
    const title = source.title === undefined ? '' : ` "${inline(source.title)}"`
    return [
      ...quote,
      `  Source: meeting notes${title} \`${inlineCode(source.path)}\` modified ${iso(source.modifiedAt)}`,
    ]
  }
  const url = source.url.replace(/[<>\s]/g, (c) => encodeURIComponent(c))
  const title = source.title === undefined ? '' : ' (' + inline(source.title) + ')'
  return [...quote, `  Source: <${url}>${title}`]
}

/** One line of text: line breaks folded, and `&`, `<`, `>` escaped so a Markdown viewer renders no HTML from a record. */
export function inline(text: string): string {
  return escapeText(text.replace(/\s+/g, ' ').trim())
}

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The text {@link inline} escaped, as it was. */
export function unescapeInline(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function inlineCode(text: string): string {
  return text.replace(/[`\r\n]/g, ' ')
}

/** Lowercase letters and digits joined by hyphens; `entity` when the name has none. */
function slug(name: string): string {
  // Split on anything that is not a letter or digit, so no regex has to trim hyphens.
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]/)
    .filter((word) => word.length > 0)
  let folded = ''
  for (const word of words) {
    const next = folded === '' ? word : `${folded}-${word}`
    if (next.length > MAX_SLUG_CHARS) break
    folded = next
  }
  if (folded === '' && words.length > 0) folded = words.join('-').slice(0, MAX_SLUG_CHARS)
  return folded.length === 0 ? 'entity' : folded
}

const iso = (ms: number): string => new Date(ms).toISOString()

export async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function listIfPresent(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
