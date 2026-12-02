/**
 * The knowledge vault: the store rendered as typed Markdown pages, one file per entity, in a
 * directory beside the store file (OC-121). A page opens with YAML frontmatter that types it (its
 * id, kind, name and aliases) and lists every claim about the entity under its kind (decisions,
 * facts, preferences, events), then the commitments and the claims later replaced, each with the
 * excerpt it was taken from and its source.
 *
 * The JSON file stays the record the store reads; the vault is written from it after every change,
 * so a person can read, grep or open the knowledge in a Markdown editor, and the checkpoints commit
 * both together. A page is never read back: a hand edit is overwritten by the next change.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   every path is under the vault directory the store chose; a file name is built from an entity's
   kind directory, a slug of letters, digits and hyphens, and the entity id, never from a raw name */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { stringify } from 'yaml'

import type { KnowledgeState } from './knowledge-file.js'
import {
  KNOWLEDGE_CLAIM_KINDS,
  claimKindOf,
  type KnowledgeClaimKind,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeEntityKind,
  type KnowledgeFact,
  type KnowledgeSource,
} from './knowledge-types.js'

/** The vault's directory, beside the store file: `<directory of the file>/vault`. */
export const KNOWLEDGE_VAULT_DIRECTORY = 'vault'

/** The `format` of a vault page's frontmatter. */
export const KNOWLEDGE_PAGE_FORMAT = 'loopzero-knowledge-page-v1'

/** The directory of the vault each kind of entity is filed under. */
export const KNOWLEDGE_VAULT_KIND_DIRECTORIES: Readonly<Record<KnowledgeEntityKind, string>> = {
  person: 'people',
  organization: 'organizations',
  project: 'projects',
  place: 'places',
  other: 'other',
}

const CLAIM_SECTION_TITLES: Readonly<Record<KnowledgeClaimKind, string>> = {
  decision: 'Decisions',
  fact: 'Facts',
  preference: 'Preferences',
  event: 'Events',
}
/** The order the claim sections appear in on a page: decisions first, as the owner asks for them most. */
const CLAIM_SECTION_ORDER: readonly KnowledgeClaimKind[] = [
  'decision',
  'fact',
  'preference',
  'event',
]

const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700
const MAX_SLUG_CHARS = 60

/**
 * The page of `entity`, relative to the vault directory: `<kind directory>/<slug of the name>-<id>.md`,
 * for example `people/teodora-quillan-1a2b3c4d.md`. The id keeps two entities of the same name apart,
 * and the path never changes because neither the name nor the id does.
 */
export function knowledgeVaultPath(entity: Pick<KnowledgeEntity, 'id' | 'kind' | 'name'>): string {
  const suffix = entity.id.replace(/^ent-/, '').replace(/[^a-z0-9-]/gi, '')
  return `${KNOWLEDGE_VAULT_KIND_DIRECTORIES[entity.kind]}/${slug(entity.name)}-${suffix}.md`
}

/** Every page of the vault for `state`, by path relative to the vault directory. */
function renderKnowledgeVault(state: KnowledgeState): Map<string, string> {
  const pages = new Map<string, string>()
  for (const entity of state.entities.values()) {
    pages.set(knowledgeVaultPath(entity), renderEntityPage(state, entity))
  }
  return pages
}

/**
 * Write the vault of `state` under `<directory>/vault`: a page whose text changed is written to a
 * temporary sibling and renamed over the old one, mode 0600; a page of an entity `state` no longer
 * holds (after a restore) is removed. Only `.md` files in the kind directories are ever removed.
 */
export async function writeKnowledgeVault(directory: string, state: KnowledgeState): Promise<void> {
  const root = join(directory, KNOWLEDGE_VAULT_DIRECTORY)
  const pages = renderKnowledgeVault(state)
  await mkdir(root, { recursive: true, mode: DIRECTORY_MODE })
  for (const [relative, text] of pages) {
    const file = join(root, relative)
    if ((await readIfPresent(file)) === text) continue
    await mkdir(dirname(file), { recursive: true, mode: DIRECTORY_MODE })
    const temporary = `${file}.${String(process.pid)}.tmp`
    await writeFile(temporary, text, { encoding: 'utf8', mode: FILE_MODE })
    await rename(temporary, file)
  }
  for (const kindDirectory of Object.values(KNOWLEDGE_VAULT_KIND_DIRECTORIES)) {
    const held = await listIfPresent(join(root, kindDirectory))
    for (const name of held) {
      if (name.endsWith('.md') && !pages.has(`${kindDirectory}/${name}`)) {
        await rm(join(root, kindDirectory, name))
      }
    }
  }
}

function renderEntityPage(state: KnowledgeState, entity: KnowledgeEntity): string {
  const facts = [...state.facts.values()].filter((fact) => fact.entityId === entity.id)
  const current = facts.filter((fact) => fact.supersededBy === undefined)
  const replaced = facts.filter((fact) => fact.supersededBy !== undefined)
  const commitments = [...state.commitments.values()].filter((c) => c.entityId === entity.id)
  const frontmatter = stringify({
    format: KNOWLEDGE_PAGE_FORMAT,
    id: entity.id,
    kind: entity.kind,
    name: entity.name,
    aliases: [...entity.aliases],
    created_at: iso(entity.createdAt),
    updated_at: iso(entity.updatedAt),
    claim_counts: Object.fromEntries(
      KNOWLEDGE_CLAIM_KINDS.map((kind) => [
        kind,
        current.filter((fact) => claimKindOf(fact) === kind).length,
      ]),
    ),
    open_commitments: commitments.filter((c) => c.status === 'open').length,
  })
  const lines = ['---', frontmatter.trimEnd(), '---', '', `# ${inline(entity.name)}`, '']
  if (entity.aliases.length > 0) {
    lines.push(`Also known as: ${entity.aliases.map(inline).join(', ')}`, '')
  }
  for (const kind of CLAIM_SECTION_ORDER) {
    const claims = current.filter((fact) => claimKindOf(fact) === kind)
    if (claims.length === 0) continue
    lines.push(`## ${CLAIM_SECTION_TITLES[kind]}`, '')
    for (const fact of claims) lines.push(...factItem(fact))
    lines.push('')
  }
  if (commitments.length > 0) {
    lines.push('## Commitments', '')
    for (const commitment of commitments) lines.push(...commitmentItem(commitment))
    lines.push('')
  }
  if (replaced.length > 0) {
    lines.push('## Replaced claims', '')
    for (const fact of replaced) lines.push(...factItem(fact))
    lines.push('')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

function factItem(fact: KnowledgeFact): string[] {
  const replaced =
    fact.supersededBy === undefined
      ? ''
      : `, replaced by \`${fact.supersededBy}\` on ${iso(fact.supersededAt ?? fact.recordedAt)}`
  return [
    `- ${inline(fact.statement)} (\`${fact.id}\`, ${claimKindOf(fact)}, recorded ${iso(fact.recordedAt)}${replaced})`,
    ...evidence(fact.source),
  ]
}

function commitmentItem(commitment: KnowledgeCommitment): string[] {
  const who = commitment.direction === 'owed-by-owner' ? 'owed by the owner' : 'owed to the owner'
  const due = commitment.dueDate === undefined ? '' : `, due ${commitment.dueDate}`
  const done = commitment.completedAt === undefined ? '' : `, done ${iso(commitment.completedAt)}`
  const note =
    commitment.completionNote === undefined ? [] : [`  Note: ${inline(commitment.completionNote)}`]
  return [
    `- ${inline(commitment.description)} (\`${commitment.id}\`, ${commitment.status}, ${who}${due}, recorded ${iso(commitment.recordedAt)}${done})`,
    ...evidence(commitment.source),
    ...note,
  ]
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
  const url = source.url.replace(/[<>\s]/g, (c) => encodeURIComponent(c))
  const title = source.title === undefined ? '' : ' (' + inline(source.title) + ')'
  return [...quote, `  Source: <${url}>${title}`]
}

/** One line of text: line breaks folded, and `&`, `<`, `>` escaped so a Markdown viewer renders no HTML from a record. */
function inline(text: string): string {
  return escapeText(text.replace(/\s+/g, ' ').trim())
}

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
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

async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function listIfPresent(directory: string): Promise<string[]> {
  try {
    return await readdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
