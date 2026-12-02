/**
 * Reading hand edits of the vault back into the store (OC-121). The JSON file stays the source of
 * truth: an edit of a page becomes operations on the store, never a replacement of its state.
 *
 * For each page the store wrote, the projection holds the hash of every item as written (the base).
 * An item is compared three ways, base, the page now (theirs) and what the store would write now
 * (ours):
 *
 * - unchanged on the page: nothing to read;
 * - changed on the page only: read as an operation. A current claim whose statement was edited is
 *   corrected (the old claim stays, replaced by the new one); a current claim or connection removed
 *   from the page is withdrawn; a new `- ` line under Decisions, Facts, Preferences, Beliefs or
 *   Events is a new claim of that kind; a changed name, aliases or fields in the frontmatter update
 *   the entity. Each such record is the owner's own statement (`user_belief`), sourced from the
 *   hand edit;
 * - changed on the page and in the store since the page was written, to different things: a
 *   conflict;
 * - anything else the store cannot read (an edited excerpt, a commitment, a replaced claim, an
 *   unknown section, a line outside any item, a broken frontmatter): a conflict.
 *
 * A page with any conflict contributes no operation at all. Removing a whole page is not read as
 * withdrawing its records: the page is written again.
 */
import { join } from 'node:path'

import { parse as parseYaml } from 'yaml'

import type { KnowledgeState, ProjectedPage } from './knowledge-file.js'
import {
  KNOWLEDGE_CLAIM_KINDS,
  type KnowledgeClaimKind,
  type KnowledgeFieldValue,
  type KnowledgeVaultConflictItem,
} from './knowledge-types.js'
import {
  CLAIM_SECTION_TITLES,
  COMMITMENTS_SECTION,
  CONNECTIONS_SECTION,
  entityHashOf,
  hashText,
  inline,
  isCurrentFact,
  KNOWLEDGE_VAULT_DIRECTORY,
  listVaultPages,
  PAGE_HEADER_ITEM,
  readIfPresent,
  REPLACED_SECTION,
  survivorOf,
  unescapeInline,
  WITHDRAWN_SECTION,
  type RenderedPage,
} from './knowledge-vault.js'

/** One change a hand edit asks of the store. */
export type VaultOperation =
  | { readonly op: 'correct'; readonly factId: string; readonly statement: string }
  | { readonly op: 'withdraw'; readonly id: string }
  | {
      readonly op: 'add'
      readonly entityId: string
      readonly claimKind: KnowledgeClaimKind
      readonly statement: string
    }
  | {
      readonly op: 'update-entity'
      readonly entityId: string
      readonly name: string
      readonly aliases: readonly string[]
      readonly fields: Readonly<Record<string, KnowledgeFieldValue>>
    }

/** What a page's hand edit asks: its operations, or why none of them can be applied. */
export type PageReading =
  | {
      readonly path: string
      readonly status: 'edited'
      readonly operations: readonly VaultOperation[]
    }
  | {
      readonly path: string
      readonly status: 'conflict'
      readonly items: readonly KnowledgeVaultConflictItem[]
      readonly text: string
      /** The same conflicting page was already reported; nothing new to say about it. */
      readonly known: boolean
    }
  /** The page is gone or back to what the store wrote: a conflict it had is over. */
  | { readonly path: string; readonly status: 'resolved' }

export interface VaultReading {
  readonly pages: readonly PageReading[]
  /** `.md` files in the vault no entity of the store owns, with their text. */
  readonly strays: readonly { readonly path: string; readonly text: string }[]
}

const SECTION_KINDS = new Map<string, KnowledgeClaimKind>(
  KNOWLEDGE_CLAIM_KINDS.map((kind) => [CLAIM_SECTION_TITLES[kind], kind]),
)
const OTHER_SECTIONS = new Set([
  COMMITMENTS_SECTION,
  CONNECTIONS_SECTION,
  REPLACED_SECTION,
  WITHDRAWN_SECTION,
])
const ITEM_HEADLINE = /^- (.*) \(`([a-z]+-[A-Za-z0-9-]+)`(, .*)\)$/

/**
 * Compare the pages under `<directory>/vault` with `projection` and `rendered` (the pages the store
 * would write now) and say what each hand edit asks. Reads only; nothing is written.
 */
export async function readVaultEdits(
  directory: string,
  state: KnowledgeState,
  rendered: ReadonlyMap<string, RenderedPage>,
): Promise<VaultReading> {
  const root = join(directory, KNOWLEDGE_VAULT_DIRECTORY)
  const renderedByEntity = new Map([...rendered.values()].map((page) => [page.entityId, page]))
  const pages: PageReading[] = []
  for (const [path, base] of state.projection) {
    const text = await readIfPresent(join(root, path))
    const reading = readPage(path, text, base, state, renderedByEntity)
    if (reading !== undefined) pages.push(reading)
  }
  const strays: { path: string; text: string }[] = []
  for (const path of await listVaultPages(root)) {
    if (state.projection.has(path) || rendered.has(path)) continue
    const text = await readIfPresent(join(root, path))
    if (text !== undefined) strays.push({ path, text })
  }
  return { pages, strays }
}

function readPage(
  path: string,
  text: string | undefined,
  base: ProjectedPage,
  state: KnowledgeState,
  renderedByEntity: ReadonlyMap<string, RenderedPage>,
): PageReading | undefined {
  if (text === undefined)
    return base.conflict === undefined ? undefined : { path, status: 'resolved' }
  const pageHash = hashText(text)
  if (pageHash === base.pageHash) {
    return base.conflict === undefined ? undefined : { path, status: 'resolved' }
  }
  const known = base.conflict?.pageHash === pageHash
  const conflict = (items: KnowledgeVaultConflictItem[]): PageReading => ({
    path,
    status: 'conflict',
    items,
    text,
    known,
  })
  const survivor = survivorOf(state, base.entityId)
  const ours = survivor === undefined ? undefined : renderedByEntity.get(survivor.id)
  if (survivor === undefined || ours === undefined) {
    return conflict([{ id: 'page', reason: 'the entity of this page is no longer in the store' }])
  }
  const parsed = parsePage(text)
  if ('problem' in parsed) return conflict([{ id: 'page', reason: parsed.problem }])
  const items: KnowledgeVaultConflictItem[] = []
  const operations: VaultOperation[] = []
  readFrontmatter(parsed, base, survivor.id, state, items, operations)
  readHeader(parsed, survivor, items)
  readItems(parsed, base, ours, state, survivor.id, items, operations)
  if (items.length > 0) return conflict(items)
  return operations.length === 0 && base.conflict !== undefined
    ? { path, status: 'resolved' }
    : { path, status: 'edited', operations }
}

interface ParsedItem {
  readonly section: string
  readonly id: string | undefined
  readonly text: string
}

interface ParsedPage {
  readonly frontmatter: Record<string, unknown>
  readonly header: string
  readonly items: readonly ParsedItem[]
}

/** The frontmatter, title lines and items of a page, or the first thing that keeps it from being read. */
function parsePage(text: string): ParsedPage | { problem: string } {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'))
  if (match === null) return { problem: 'the page has no frontmatter between --- lines' }
  let frontmatter: unknown
  try {
    frontmatter = parseYaml(match[1])
  } catch (error) {
    return { problem: `the frontmatter is not YAML: ${(error as Error).message}` }
  }
  if (typeof frontmatter !== 'object' || frontmatter === null || Array.isArray(frontmatter)) {
    return { problem: 'the frontmatter is not a mapping' }
  }
  const lines = match[2].split('\n').map((line) => line.trimEnd())
  const header: string[] = []
  const items: ParsedItem[] = []
  let section: string | undefined
  let current: { section: string; lines: string[] } | undefined
  const close = (): void => {
    if (current === undefined) return
    const first = current.lines[0] ?? ''
    items.push({
      section: current.section,
      id: ITEM_HEADLINE.exec(first)?.[2],
      text: current.lines.join('\n'),
    })
    current = undefined
  }
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('## ')) {
      close()
      section = line.slice(3).trim()
      continue
    }
    if (section === undefined) {
      header.push(line)
      continue
    }
    if (line === '') {
      close()
    } else if (line.startsWith('- ')) {
      close()
      current = { section, lines: [line] }
    } else if (line.startsWith('  ') && current !== undefined) {
      current.lines.push(line)
    } else {
      return {
        problem: `line ${String(index + 1)} of the body is outside any item: ${JSON.stringify(line.slice(0, 80))}`,
      }
    }
  }
  close()
  return {
    frontmatter: frontmatter as Record<string, unknown>,
    header: trimBlankLines(header).join('\n'),
    items,
  }
}

function readFrontmatter(
  parsed: ParsedPage,
  base: ProjectedPage,
  entityId: string,
  state: KnowledgeState,
  items: KnowledgeVaultConflictItem[],
  operations: VaultOperation[],
): void {
  const fm = parsed.frontmatter
  if (fm.id !== base.entityId) {
    items.push({
      id: 'page',
      reason: `the frontmatter id is ${JSON.stringify(fm.id)}, not ${base.entityId}`,
    })
    return
  }
  const entity = state.entities.get(entityId)
  if (entity === undefined) return
  const name = typeof fm.name === 'string' ? fm.name.trim() : ''
  const aliases =
    Array.isArray(fm.aliases) && fm.aliases.every((a) => typeof a === 'string')
      ? fm.aliases
      : undefined
  const fields = fm.fields === undefined ? {} : fm.fields
  if (
    name === '' ||
    aliases === undefined ||
    typeof fields !== 'object' ||
    fields === null ||
    Array.isArray(fields)
  ) {
    items.push({
      id: 'page',
      reason:
        'the frontmatter needs a name, a list of aliases and, when present, a mapping of fields',
    })
    return
  }
  const theirs = {
    kind: String(fm.kind),
    name,
    aliases,
    fields: fields as Record<string, KnowledgeFieldValue>,
  }
  const theirsHash = entityHashOf(theirs)
  if (theirsHash === base.entityHash) return
  const oursHash = entityHashOf(entity)
  if (theirsHash === oursHash) return
  if (oursHash !== base.entityHash) {
    items.push({
      id: entity.id,
      reason: 'the name, aliases or fields changed both on the page and in the store',
      stored: JSON.stringify({
        name: entity.name,
        aliases: entity.aliases,
        fields: entity.fields ?? {},
      }),
    })
    return
  }
  if (theirs.kind !== entity.kind) {
    items.push({
      id: entity.id,
      reason: `the type cannot be changed by hand (it is ${entity.kind})`,
    })
    return
  }
  operations.push({
    op: 'update-entity',
    entityId: entity.id,
    name,
    aliases,
    fields: theirs.fields,
  })
}

/**
 * The title lines are written from the frontmatter: they may say what the page's frontmatter says,
 * or what the store holds (a name changed in the frontmatter only is still read).
 */
function readHeader(
  parsed: ParsedPage,
  entity: { readonly name: string; readonly aliases: readonly string[] },
  items: KnowledgeVaultConflictItem[],
): void {
  const fm = parsed.frontmatter
  const titled = (name: string, aliases: readonly string[]): string => {
    const lines = [`# ${inline(name)}`]
    if (aliases.length > 0) lines.push('', `Also known as: ${aliases.map(inline).join(', ')}`)
    return lines.join('\n')
  }
  const pageAliases = Array.isArray(fm.aliases) ? (fm.aliases as unknown[]).map(String) : []
  if (
    parsed.header !== titled(typeof fm.name === 'string' ? fm.name : '', pageAliases) &&
    parsed.header !== titled(entity.name, entity.aliases)
  ) {
    items.push({
      id: PAGE_HEADER_ITEM,
      reason:
        'the lines above the first section are written from the frontmatter; change the name or aliases there, and put new claims under a section',
    })
  }
}

function readItems(
  parsed: ParsedPage,
  base: ProjectedPage,
  ours: RenderedPage,
  state: KnowledgeState,
  entityId: string,
  items: KnowledgeVaultConflictItem[],
  operations: VaultOperation[],
): void {
  const theirs = new Map<string, ParsedItem>()
  for (const item of parsed.items) {
    if (!SECTION_KINDS.has(item.section) && !OTHER_SECTIONS.has(item.section)) {
      items.push({
        id: item.id ?? 'new',
        reason: `unknown section ${JSON.stringify(item.section)}`,
      })
      continue
    }
    if (item.id === undefined) {
      readNewLine(item, entityId, items, operations)
      continue
    }
    if (theirs.has(item.id)) {
      items.push({ id: item.id, reason: 'the record appears twice on the page' })
      continue
    }
    theirs.set(item.id, item)
  }
  for (const [id, baseHash] of Object.entries(base.items)) {
    if (id === PAGE_HEADER_ITEM) continue
    const page = theirs.get(id)
    theirs.delete(id)
    const pageText = page?.text
    if (pageText !== undefined && hashText(pageText) === baseHash) continue
    const stored = ours.items.get(id)
    if (pageText !== undefined && pageText === stored) continue
    if (stored === undefined || hashText(stored) !== baseHash) {
      items.push({
        id,
        reason: 'changed both on the page and in the store since the page was written',
        ...(stored === undefined ? {} : { stored }),
      })
      continue
    }
    const reading = pageText === undefined ? removal(id, state) : edit(id, page, stored, state)
    if (reading.refusal !== undefined) items.push({ id, reason: reading.refusal, stored })
    else if (reading.operation !== undefined) operations.push(reading.operation)
  }
  for (const [id, item] of theirs) {
    if (ours.items.get(id) !== item.text) {
      items.push({
        id,
        reason:
          'this record is not on this page in the store; new claims are written without an id',
      })
    }
  }
}

/** A new `- ` line: a new claim of its section's kind, or a conflict elsewhere. */
function readNewLine(
  item: ParsedItem,
  entityId: string,
  items: KnowledgeVaultConflictItem[],
  operations: VaultOperation[],
): void {
  const claimKind = SECTION_KINDS.get(item.section)
  if (claimKind === undefined) {
    items.push({
      id: 'new',
      reason: `a new line under ${item.section} cannot be read; add claims under ${[...SECTION_KINDS.keys()].join(', ')}`,
    })
    return
  }
  const statement = unescapeInline(
    item.text
      .split('\n')
      .map((line, index) => (index === 0 ? line.slice(2) : line).trim())
      .join(' ')
      .trim(),
  )
  if (statement !== '') operations.push({ op: 'add', entityId, claimKind, statement })
}

/** What one changed item asks: an operation, why it cannot be read, or nothing. */
interface ItemReading {
  readonly operation?: VaultOperation
  readonly refusal?: string
}

/** What removing record `id` from the page asks: a withdrawal, or why it cannot be read. */
function removal(id: string, state: KnowledgeState): ItemReading {
  const fact = state.facts.get(id)
  if (fact !== undefined) {
    return isCurrentFact(fact)
      ? { operation: { op: 'withdraw', id } }
      : { refusal: 'a replaced or withdrawn claim stays on the page as history' }
  }
  const edge = state.relationships.get(id)
  if (edge !== undefined && edge.withdrawnAt === undefined) {
    return { operation: { op: 'withdraw', id } }
  }
  return { refusal: 'commitments are changed through the assistant, not by removing their line' }
}

/** What editing record `id` on the page asks: a correction of its statement, or why it cannot be read. */
function edit(
  id: string,
  page: ParsedItem | undefined,
  stored: string,
  state: KnowledgeState,
): ItemReading {
  const fact = state.facts.get(id)
  if (fact === undefined || !isCurrentFact(fact) || page === undefined) {
    return { refusal: 'only the statement of a current claim can be edited' }
  }
  const theirs = page.text.split('\n')
  const mine = stored.split('\n')
  const theirsHeadline = ITEM_HEADLINE.exec(theirs[0] ?? '')
  const mineHeadline = ITEM_HEADLINE.exec(mine[0] ?? '')
  const detailsKept =
    theirsHeadline !== null &&
    mineHeadline !== null &&
    theirsHeadline[3] === mineHeadline[3] &&
    theirs.slice(1).join('\n') === mine.slice(1).join('\n')
  if (!detailsKept) {
    return {
      refusal:
        'only the statement of a current claim can be edited, not its id, details or excerpt',
    }
  }
  const statement = unescapeInline(theirsHeadline[1].trim())
  if (statement === '') {
    return { refusal: 'the statement is empty; remove the line to withdraw the claim' }
  }
  if (statement === fact.statement) return {}
  return { operation: { op: 'correct', factId: id, statement } }
}

function trimBlankLines(lines: readonly string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start] === '') start++
  while (end > start && lines[end - 1] === '') end--
  return lines.slice(start, end)
}
