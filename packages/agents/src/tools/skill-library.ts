/* eslint-disable security/detect-non-literal-fs-filename --
   every path is under the library root the host chose, below a hashed person key, a generated skill
   id or revision, a slug that passed `SLUG`, or a support path that passed `assertSupportPath` */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

import { type CustomTool, Skill } from 'loopzero-sdk'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import { frontmatterValue, splitFrontmatter } from '../config/frontmatter.js'

/**
 * A personal skill library: each person's own published skills, kept apart from every other
 * person's. A host grants a run the library of the person the run serves, and the agent authors
 * skills there with the `skill_library` tool. Each create or update publishes a complete revision
 * (identified by the SHA-256 of its contents); earlier revisions are kept, so one can be restored.
 *
 * The published copy of each skill is a `<slug>/SKILL.md` folder under `skillsDir`, which is what
 * the host adds to that person's skill roots. A skill published in a turn is offered from the
 * session's next turn on when the host rebuilds the skill list every turn.
 */
export interface SkillLibraryFile {
  /** Relative path inside the skill folder; never `SKILL.md`. */
  readonly path: string
  readonly content: string
  /** `base64` for binary bytes; default `utf8`. */
  readonly encoding?: 'utf8' | 'base64'
  /** Whether the file is a script to run. Omitted on an update keeps the previous flag. */
  readonly executable?: boolean
}

export interface SkillLibraryEntry {
  readonly skillId: string
  /** The human-facing slug, which is also the skill's name. */
  readonly slug: string
  readonly description: string
  /** SHA-256 hex of the published revision. */
  readonly revision: string
  readonly createdAt: number
  readonly updatedAt: number
  /** Every revision this skill had, oldest first. */
  readonly revisions: readonly string[]
}

export interface SkillLibraryReadResult {
  readonly entry: SkillLibraryEntry
  /** The whole `SKILL.md`. */
  readonly content: string
  readonly files: readonly SkillLibraryFile[]
}

export interface SkillLibraryReceipt {
  readonly action: 'create' | 'update' | 'remove' | 'rollback'
  readonly skillId: string
  readonly slug: string
  /** The revision now published; absent after a removal. */
  readonly revision?: string
}

/** One person's library. */
export interface PersonalSkillLibrary {
  /** The published skill folders, one `<slug>/SKILL.md` each: add it to this person's skill roots. */
  readonly skillsDir: string
  list(): Promise<SkillLibraryEntry[]>
  read(skillId: string): Promise<SkillLibraryReadResult>
  create(input: {
    slug: string
    content: string
    files?: readonly SkillLibraryFile[]
  }): Promise<SkillLibraryReceipt>
  /** `expectedRevision` must be the revision last read; omitted `slug` and `content` keep theirs. */
  update(input: {
    skillId: string
    expectedRevision: string
    slug?: string
    content?: string
    files?: readonly SkillLibraryFile[]
    deleteFiles?: readonly string[]
  }): Promise<SkillLibraryReceipt>
  remove(input: { skillId: string; expectedRevision?: string }): Promise<SkillLibraryReceipt>
  /** Publishes an earlier revision of the skill again. */
  rollback(input: { skillId: string; revision: string }): Promise<SkillLibraryReceipt>
}

export interface SkillLibrary {
  /** The library of `personId`, an identity the host authenticated (never one a prompt supplied). */
  forPerson(personId: string): PersonalSkillLibrary
}

export type SkillLibraryErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_BUNDLE'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'STORE'

/** A request the library refuses, or a store it cannot read. The code says which. */
export class SkillLibraryError extends LoopZeroAgentError {
  override readonly name = 'SkillLibraryError'
  readonly reason: SkillLibraryErrorCode

  constructor(reason: SkillLibraryErrorCode, detail: string, options: { cause?: unknown } = {}) {
    super(`skill library: ${detail}`, {
      code: `SKILL_LIBRARY_${reason}`,
      isRetryable: false,
      ...options,
    })
    this.reason = reason
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/
/** One segment of a support file path: a word character first, then word characters, dots and hyphens. */
const SUPPORT_PATH_SEGMENT = /^\w[\w.-]*$/
const REVISION = /^[a-f0-9]{64}$/
const FILE_ENCODINGS: ReadonlySet<unknown> = new Set([undefined, 'utf8', 'base64'])
const MAX_CONTENT_CHARS = 32_768
const MAX_FILES_PER_CALL = 32
const MAX_FILES_PER_SKILL = 64
const MAX_SKILLS = 500
const INDEX_VERSION = 1
const MAX_PERSON_ID = 128

type StoredSkill = SkillLibraryEntry

interface StoredIndex {
  readonly version: number
  readonly skills: StoredSkill[]
}

interface Bundle {
  readonly slug: string
  readonly content: string
  readonly files: readonly SkillLibraryFile[]
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function assertSupportPath(path: string): void {
  if (
    typeof path !== 'string' ||
    path.length > 512 ||
    !path
      .split('/')
      .every((part) => SUPPORT_PATH_SEGMENT.test(part) && part !== '.' && part !== '..')
  ) {
    throw new SkillLibraryError(
      'INVALID_BUNDLE',
      `support file path ${JSON.stringify(path)} must be a relative path without traversal`,
    )
  }
}

function decodeFile(file: SkillLibraryFile): Buffer {
  return file.encoding === 'base64'
    ? Buffer.from(file.content, 'base64')
    : Buffer.from(file.content, 'utf8')
}

function checkFiles(files: readonly SkillLibraryFile[] | undefined): SkillLibraryFile[] {
  const list: readonly SkillLibraryFile[] = files ?? []
  if (list.length > MAX_FILES_PER_CALL) {
    throw new SkillLibraryError(
      'INVALID_BUNDLE',
      `files must be a list of at most ${String(MAX_FILES_PER_CALL)} entries`,
    )
  }
  return list.map((file) => {
    assertSupportPath(file.path)
    if (typeof file.content !== 'string' || file.content.length > MAX_CONTENT_CHARS) {
      throw new SkillLibraryError(
        'INVALID_BUNDLE',
        `support file ${file.path} must have a content of at most ${String(MAX_CONTENT_CHARS)} characters`,
      )
    }
    // A JavaScript caller can pass any value here; the type alone does not stop it.
    if (!FILE_ENCODINGS.has(file.encoding)) {
      throw new SkillLibraryError(
        'INVALID_BUNDLE',
        `support file ${file.path} has an unknown encoding`,
      )
    }
    return { ...file }
  })
}

/**
 * Named support-file edits: upserts replace or add a path, deletes remove an existing one, and every
 * other file (and an omitted `executable` flag) is kept. `SKILL.md`, a repeated path and a path both
 * upserted and deleted are refused.
 */
export function mergeSkillLibraryFiles(
  current: readonly SkillLibraryFile[],
  upserts: readonly SkillLibraryFile[] = [],
  deletes: readonly string[] = [],
): SkillLibraryFile[] {
  const changed = new Set<string>()
  for (const path of [...upserts.map((file) => file.path), ...deletes]) {
    assertSupportPath(path)
    const folded = path.toLowerCase()
    if (folded === 'skill.md' || changed.has(folded)) {
      throw new SkillLibraryError(
        'INVALID_BUNDLE',
        'support edits cannot include SKILL.md, repeat a path, or upsert and delete the same path; change SKILL.md with proposal_content',
      )
    }
    changed.add(folded)
  }
  const files = new Map(current.map((file) => [file.path, file]))
  for (const path of deletes) {
    if (!files.delete(path))
      throw new SkillLibraryError('INVALID_BUNDLE', `support file not found: ${path}`)
  }
  for (const file of upserts) {
    const executable = file.executable ?? files.get(file.path)?.executable
    files.set(file.path, { ...file, ...(executable === undefined ? {} : { executable }) })
  }
  const merged = [...files.values()]
  if (merged.length > MAX_FILES_PER_SKILL) {
    throw new SkillLibraryError(
      'INVALID_BUNDLE',
      `a skill holds at most ${String(MAX_FILES_PER_SKILL)} support files`,
    )
  }
  return merged
}

/** `content` as the SKILL.md the library publishes: its frontmatter `name` set to the slug. */
function normalizeSkillContent(
  content: string,
  slug: string,
): { content: string; description: string } {
  if (typeof content !== 'string' || content.trim() === '' || content.length > MAX_CONTENT_CHARS) {
    throw new SkillLibraryError(
      'INVALID_BUNDLE',
      `proposal_content must be a SKILL.md of 1 to ${String(MAX_CONTENT_CHARS)} characters`,
    )
  }
  const parsed = splitFrontmatter(content)
  if (parsed === undefined)
    throw new SkillLibraryError('INVALID_BUNDLE', 'the SKILL.md frontmatter opens and never closes')
  const description = frontmatterValue(parsed.frontmatter, 'description')?.trim() ?? ''
  if (description === '') {
    throw new SkillLibraryError(
      'INVALID_BUNDLE',
      'the SKILL.md needs a frontmatter with a description: one sentence saying when to use the skill',
    )
  }
  try {
    Skill.create({ name: slug, description, instructions: parsed.body })
  } catch (error) {
    throw new SkillLibraryError(
      'INVALID_BUNDLE',
      `the skill is not valid: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  if (parsed.body.trim() === '')
    throw new SkillLibraryError(
      'INVALID_BUNDLE',
      'the SKILL.md has no instructions after its frontmatter',
    )
  const others = parsed.frontmatter.filter((line) => !line.startsWith('name:'))
  return {
    content: `---\nname: ${slug}\n${others.join('\n')}\n---\n${parsed.body.replace(/^\n+/, '')}`,
    description,
  }
}

function checkSlug(slug: unknown): string {
  if (typeof slug !== 'string' || !SLUG.test(slug)) {
    throw new SkillLibraryError(
      'INVALID_INPUT',
      'name must be lowercase letters, digits and hyphens, at most 63 characters (it is the skill slug)',
    )
  }
  return slug
}

class PersonalLibrary implements PersonalSkillLibrary {
  readonly skillsDir: string
  private readonly indexFile: string
  private readonly revisionsDir: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly dir: string) {
    this.skillsDir = join(dir, 'skills')
    this.indexFile = join(dir, 'index.json')
    this.revisionsDir = join(dir, 'revisions')
  }

  /** Runs `work` after every earlier mutation of this library has finished. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }

  private readIndex(): StoredIndex {
    if (!existsSync(this.indexFile)) return { version: INDEX_VERSION, skills: [] }
    let value: unknown
    try {
      value = JSON.parse(readFileSync(this.indexFile, 'utf8'))
    } catch (error) {
      throw new SkillLibraryError('STORE', `${this.indexFile} cannot be read as a library index`, {
        cause: error,
      })
    }
    const index = value as Partial<StoredIndex>
    if (index.version !== INDEX_VERSION || !Array.isArray(index.skills)) {
      throw new SkillLibraryError(
        'STORE',
        `${this.indexFile} is not a version ${String(INDEX_VERSION)} library index`,
      )
    }
    return index as StoredIndex
  }

  private writeIndex(index: StoredIndex): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const temporary = `${this.indexFile}.${globalThis.crypto.randomUUID()}.tmp`
    writeFileSync(temporary, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, this.indexFile)
  }

  private revisionFile(skillId: string, revision: string): string {
    return join(this.revisionsDir, skillId, `${revision}.json`)
  }

  private readBundle(skillId: string, revision: string): Bundle {
    const file = this.revisionFile(skillId, revision)
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Bundle
    } catch (error) {
      throw new SkillLibraryError(
        'STORE',
        `revision ${revision} of skill ${skillId} cannot be read`,
        { cause: error },
      )
    }
  }

  private find(index: StoredIndex, skillId: unknown): StoredSkill {
    const found = index.skills.find((skill) => skill.skillId === skillId)
    if (found === undefined)
      throw new SkillLibraryError(
        'NOT_FOUND',
        `no skill with skill_id ${JSON.stringify(skillId)} in this library; list it first`,
      )
    return found
  }

  /** Stores the bundle as a revision and publishes it as the skill's folder. */
  private async publish(skillId: string, bundle: Bundle, previousSlug?: string): Promise<string> {
    const files = [...bundle.files].sort((a, b) => a.path.localeCompare(b.path))
    const canonical: Bundle = { slug: bundle.slug, content: bundle.content, files }
    const revision = await sha256Hex(JSON.stringify(canonical))
    const revisionFile = this.revisionFile(skillId, revision)
    mkdirSync(dirname(revisionFile), { recursive: true, mode: 0o700 })
    writeFileSync(revisionFile, `${JSON.stringify(canonical)}\n`, { mode: 0o600 })
    // Written beside the live folder and swapped in, so a reader never sees half a skill.
    mkdirSync(this.skillsDir, { recursive: true, mode: 0o700 })
    const staging = join(this.skillsDir, `.${bundle.slug}.${globalThis.crypto.randomUUID()}.tmp`)
    mkdirSync(staging, { mode: 0o700 })
    writeFileSync(join(staging, 'SKILL.md'), bundle.content)
    for (const file of files) {
      const target = join(staging, file.path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, decodeFile(file))
      if (file.executable === true) chmodSync(target, 0o755)
    }
    const live = join(this.skillsDir, bundle.slug)
    rmSync(live, { recursive: true, force: true })
    renameSync(staging, live)
    if (previousSlug !== undefined && previousSlug !== bundle.slug) {
      rmSync(join(this.skillsDir, previousSlug), { recursive: true, force: true })
    }
    return revision
  }

  list(): Promise<SkillLibraryEntry[]> {
    return Promise.resolve(this.readIndex().skills.map((skill) => ({ ...skill })))
  }

  read(skillId: string): Promise<SkillLibraryReadResult> {
    const entry = this.find(this.readIndex(), skillId)
    const bundle = this.readBundle(entry.skillId, entry.revision)
    return Promise.resolve({ entry: { ...entry }, content: bundle.content, files: bundle.files })
  }

  create(input: {
    slug: string
    content: string
    files?: readonly SkillLibraryFile[]
  }): Promise<SkillLibraryReceipt> {
    return this.serial(async () => {
      const slug = checkSlug(input.slug)
      const { content, description } = normalizeSkillContent(input.content, slug)
      const files = mergeSkillLibraryFiles([], checkFiles(input.files))
      const index = this.readIndex()
      if (index.skills.some((skill) => skill.slug === slug)) {
        throw new SkillLibraryError(
          'CONFLICT',
          `this library already has a skill named ${slug}; read it and update it instead`,
        )
      }
      if (index.skills.length >= MAX_SKILLS)
        throw new SkillLibraryError(
          'CONFLICT',
          `a library holds at most ${String(MAX_SKILLS)} skills`,
        )
      const skillId = globalThis.crypto.randomUUID()
      const revision = await this.publish(skillId, { slug, content, files })
      const now = Date.now()
      this.writeIndex({
        ...index,
        skills: [
          ...index.skills,
          {
            skillId,
            slug,
            description,
            revision,
            createdAt: now,
            updatedAt: now,
            revisions: [revision],
          },
        ],
      })
      return { action: 'create', skillId, slug, revision }
    })
  }

  update(input: {
    skillId: string
    expectedRevision: string
    slug?: string
    content?: string
    files?: readonly SkillLibraryFile[]
    deleteFiles?: readonly string[]
  }): Promise<SkillLibraryReceipt> {
    return this.serial(async () => {
      if (typeof input.expectedRevision !== 'string' || !REVISION.test(input.expectedRevision)) {
        throw new SkillLibraryError(
          'INVALID_INPUT',
          'update needs expected_revision: the revision read returned',
        )
      }
      const index = this.readIndex()
      const entry = this.find(index, input.skillId)
      if (entry.revision !== input.expectedRevision) {
        throw new SkillLibraryError(
          'CONFLICT',
          `skill ${entry.slug} changed since it was read (now at revision ${entry.revision}); read it again before updating`,
        )
      }
      const current = this.readBundle(entry.skillId, entry.revision)
      const slug = input.slug === undefined ? entry.slug : checkSlug(input.slug)
      if (slug !== entry.slug && index.skills.some((skill) => skill.slug === slug)) {
        throw new SkillLibraryError('CONFLICT', `this library already has a skill named ${slug}`)
      }
      const normalized = normalizeSkillContent(input.content ?? current.content, slug)
      const files = mergeSkillLibraryFiles(
        current.files,
        checkFiles(input.files),
        input.deleteFiles ?? [],
      )
      const revision = await this.publish(
        entry.skillId,
        { slug, content: normalized.content, files },
        entry.slug,
      )
      const updated: StoredSkill = {
        ...entry,
        slug,
        description: normalized.description,
        revision,
        updatedAt: Date.now(),
        revisions: entry.revisions.includes(revision)
          ? entry.revisions
          : [...entry.revisions, revision],
      }
      this.writeIndex({
        ...index,
        skills: index.skills.map((skill) => (skill.skillId === entry.skillId ? updated : skill)),
      })
      return { action: 'update', skillId: entry.skillId, slug, revision }
    })
  }

  remove(input: { skillId: string; expectedRevision?: string }): Promise<SkillLibraryReceipt> {
    return this.serial(() => {
      const index = this.readIndex()
      const entry = this.find(index, input.skillId)
      if (input.expectedRevision !== undefined && input.expectedRevision !== entry.revision) {
        throw new SkillLibraryError(
          'CONFLICT',
          `skill ${entry.slug} changed since it was read; read it again before removing it`,
        )
      }
      rmSync(join(this.skillsDir, entry.slug), { recursive: true, force: true })
      rmSync(join(this.revisionsDir, entry.skillId), { recursive: true, force: true })
      this.writeIndex({
        ...index,
        skills: index.skills.filter((skill) => skill.skillId !== entry.skillId),
      })
      return Promise.resolve({
        action: 'remove' as const,
        skillId: entry.skillId,
        slug: entry.slug,
      })
    })
  }

  rollback(input: { skillId: string; revision: string }): Promise<SkillLibraryReceipt> {
    return this.serial(async () => {
      const index = this.readIndex()
      const entry = this.find(index, input.skillId)
      if (typeof input.revision !== 'string' || !entry.revisions.includes(input.revision)) {
        throw new SkillLibraryError(
          'NOT_FOUND',
          `skill ${entry.slug} has no revision ${JSON.stringify(input.revision)}; read it to see its revisions`,
        )
      }
      const bundle = this.readBundle(entry.skillId, input.revision)
      if (bundle.slug !== entry.slug && index.skills.some((skill) => skill.slug === bundle.slug)) {
        throw new SkillLibraryError('CONFLICT', `another skill is named ${bundle.slug} now`)
      }
      const revision = await this.publish(entry.skillId, bundle, entry.slug)
      const description =
        frontmatterValue(splitFrontmatter(bundle.content)?.frontmatter ?? [], 'description') ??
        entry.description
      const restored: StoredSkill = {
        ...entry,
        slug: bundle.slug,
        description,
        revision,
        updatedAt: Date.now(),
      }
      this.writeIndex({
        ...index,
        skills: index.skills.map((skill) => (skill.skillId === entry.skillId ? restored : skill)),
      })
      return { action: 'rollback', skillId: entry.skillId, slug: bundle.slug, revision }
    })
  }
}

/**
 * The libraries under `root`, one directory per person, named by the base64url form of the person's
 * id, so no character of an id can reach the path as a separator or a dot. The same
 * `PersonalSkillLibrary` object is returned for the same person, so its mutations are applied one at
 * a time.
 *
 * @example
 * ```ts
 * const library = createSkillLibrary({ root: '/var/lib/app/skill-libraries' }).forPerson('telegram:42')
 * const tool = createSkillLibraryTool(library)
 * ```
 */
export function createSkillLibrary(options: { readonly root: string }): SkillLibrary {
  const libraries = new Map<string, PersonalLibrary>()
  return {
    forPerson(personId) {
      if (
        typeof personId !== 'string' ||
        personId.trim() === '' ||
        personId.length > MAX_PERSON_ID
      ) {
        throw new SkillLibraryError(
          'INVALID_INPUT',
          `a personal library needs the id of an authenticated person, at most ${String(MAX_PERSON_ID)} characters`,
        )
      }
      const key = Buffer.from(personId, 'utf8').toString('base64url')
      let library = libraries.get(key)
      if (library === undefined) {
        library = new PersonalLibrary(join(options.root, key))
        libraries.set(key, library)
      }
      return library
    },
  }
}

export const SKILL_LIBRARY_TOOL = 'skill_library'
const LIBRARY_ACTIONS = ['list', 'read', 'create', 'update', 'remove', 'rollback'] as const
const READ_LIMIT = 16_000
const LIST_LIMIT = 20
const SUPPORT_LIST_LIMIT = 32

function stringField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string')
    throw new SkillLibraryError('INVALID_INPUT', `${key} must be a string`)
  return value
}

function filesField(input: Record<string, unknown>): SkillLibraryFile[] | undefined {
  const value = input.files
  if (value === undefined) return undefined
  if (!Array.isArray(value))
    throw new SkillLibraryError(
      'INVALID_INPUT',
      'files must be a list of { path, content, executable? }',
    )
  return value.map((entry) => {
    const file = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<
      string,
      unknown
    >
    if (typeof file.path !== 'string' || typeof file.content !== 'string') {
      throw new SkillLibraryError('INVALID_INPUT', 'each file needs a string path and content')
    }
    return {
      path: file.path,
      content: file.content,
      ...(typeof file.executable === 'boolean' ? { executable: file.executable } : {}),
    }
  })
}

/** Reads one artifact of a skill whole, or says why it is left out: never a partial or base64 dump. */
function readArtifact(
  result: SkillLibraryReadResult,
  artifactPath: string,
): Record<string, unknown> {
  if (artifactPath !== 'SKILL.md') assertSupportPath(artifactPath)
  const artifact =
    artifactPath === 'SKILL.md'
      ? { path: 'SKILL.md', content: result.content }
      : result.files.find((file) => file.path === artifactPath)
  if (artifact === undefined) {
    throw new SkillLibraryError(
      'NOT_FOUND',
      'artifact not found; choose an exact supportFiles path from read',
    )
  }
  const raw = decodeFile(artifact)
  const text = raw.toString('utf8')
  const binary = raw.includes(0) || !Buffer.from(text, 'utf8').equals(raw)
  const included = !binary && text.length <= READ_LIMIT
  const { entry } = result
  return {
    skillId: entry.skillId,
    slug: entry.slug,
    description: entry.description,
    artifactPath,
    revision: entry.revision,
    revisions: entry.revisions,
    contentIncluded: included,
    ...(included ? { content: text } : { omissionReason: binary ? 'binary' : 'too-large' }),
    supportFiles: result.files
      .slice(0, SUPPORT_LIST_LIMIT)
      .map(({ path, executable }) => ({ path, executable: executable === true })),
    omittedFiles: Math.max(0, result.files.length - SUPPORT_LIST_LIMIT),
    nextAction: included
      ? 'Supply expected_revision when updating. Use files for named upserts and delete_files for intentional removals; unmentioned files are kept.'
      : 'This artifact cannot be shown here. Do not overwrite content you have not seen.',
  }
}

/**
 * `skill_library` over one person's library. Give it only to a run that serves that person, on a
 * turn that person sent: the tool has no identity argument, so the library it was built with is
 * the only one it can touch.
 */
export function createSkillLibraryTool(library: PersonalSkillLibrary): CustomTool {
  return {
    name: SKILL_LIBRARY_TOOL,
    description:
      `Author skills in the requesting person's own skill library. Actions: ${LIBRARY_ACTIONS.join(' | ')}. ` +
      'list takes only action; read takes skill_id from list (artifact_path reads one support file, default SKILL.md); create takes name (the slug) and proposal_content (a whole SKILL.md with a description in its frontmatter) and optional files; ' +
      'update takes skill_id and expected_revision from read, and omitted name or proposal_content keep theirs; files upserts named support files and delete_files removes named ones, other files are kept; remove takes skill_id; rollback takes skill_id and an earlier revision. ' +
      'Publish (create, update, remove, rollback) only when the person asked for that change; describe unrequested improvements instead. A published skill is offered from the next turn on.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: [...LIBRARY_ACTIONS] },
        skill_id: { type: 'string', maxLength: 36 },
        expected_revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        name: {
          type: 'string',
          maxLength: 63,
          description:
            'The skill slug: lowercase words joined by hyphens. Omit on update to keep it.',
        },
        proposal_content: {
          type: 'string',
          maxLength: MAX_CONTENT_CHARS,
          description:
            'The whole SKILL.md: a frontmatter with a description, then the instructions.',
        },
        artifact_path: {
          type: 'string',
          maxLength: 512,
          description: 'One whole UTF-8 file to read; default SKILL.md.',
        },
        files: {
          type: 'array',
          maxItems: MAX_FILES_PER_CALL,
          items: {
            type: 'object',
            required: ['path', 'content'],
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              executable: { type: 'boolean' },
            },
          },
        },
        delete_files: { type: 'array', maxItems: MAX_FILES_PER_CALL, items: { type: 'string' } },
      },
    },
    handler: async (input) => {
      const action = input.action
      if (!LIBRARY_ACTIONS.includes(action as (typeof LIBRARY_ACTIONS)[number])) {
        throw new SkillLibraryError(
          'INVALID_INPUT',
          `action must be one of ${LIBRARY_ACTIONS.join(', ')}`,
        )
      }
      const skillId = stringField(input, 'skill_id')
      const need = (value: string | undefined, field: string): string => {
        if (value === undefined || value === '')
          throw new SkillLibraryError('INVALID_INPUT', `${String(action)} needs ${field}`)
        return value
      }
      switch (action as (typeof LIBRARY_ACTIONS)[number]) {
        case 'list': {
          const entries = await library.list()
          return JSON.stringify({
            entries: entries
              .slice(0, LIST_LIMIT)
              .map(({ skillId: id, slug, description, revision }) => ({
                skillId: id,
                slug,
                description,
                revision,
              })),
            omitted: Math.max(0, entries.length - LIST_LIMIT),
            nextAction: 'Read a skill before updating it.',
          })
        }
        case 'read':
          return JSON.stringify(
            readArtifact(
              await library.read(need(skillId, 'skill_id')),
              stringField(input, 'artifact_path') ?? 'SKILL.md',
            ),
          )
        case 'create': {
          const files = filesField(input)
          return JSON.stringify(
            await library.create({
              slug: need(stringField(input, 'name'), 'name'),
              content: need(stringField(input, 'proposal_content'), 'proposal_content'),
              ...(files === undefined ? {} : { files }),
            }),
          )
        }
        case 'update': {
          const slug = stringField(input, 'name')
          const content = stringField(input, 'proposal_content')
          const files = filesField(input)
          const deletes = input.delete_files
          if (
            deletes !== undefined &&
            (!Array.isArray(deletes) || !deletes.every((path) => typeof path === 'string'))
          ) {
            throw new SkillLibraryError('INVALID_INPUT', 'delete_files must be a list of paths')
          }
          return JSON.stringify(
            await library.update({
              skillId: need(skillId, 'skill_id'),
              expectedRevision: need(stringField(input, 'expected_revision'), 'expected_revision'),
              ...(slug === undefined ? {} : { slug }),
              ...(content === undefined ? {} : { content }),
              ...(files === undefined ? {} : { files }),
              ...(deletes === undefined ? {} : { deleteFiles: deletes }),
            }),
          )
        }
        case 'remove': {
          const expected = stringField(input, 'expected_revision')
          return JSON.stringify(
            await library.remove({
              skillId: need(skillId, 'skill_id'),
              ...(expected === undefined ? {} : { expectedRevision: expected }),
            }),
          )
        }
        case 'rollback':
          return JSON.stringify(
            await library.rollback({
              skillId: need(skillId, 'skill_id'),
              revision: need(stringField(input, 'revision'), 'revision'),
            }),
          )
      }
    },
  }
}
