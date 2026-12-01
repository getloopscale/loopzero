/* eslint-disable security/detect-non-literal-fs-filename --
   the only paths read are the folder the caller passed and the `SKILL.md` of each of its entries */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { type InlineSkill, Skill } from 'loopzero-sdk'
import { parse as parseYaml } from 'yaml'

import { splitFrontmatter } from '../config/frontmatter.js'

import { CustodianPlaybookError } from './errors.js'

/**
 * One operational playbook for the system agent: what to read, change, repair and prove, and what to
 * report, for one operation on the app's own installation.
 */
export interface CustodianPlaybook {
  /** Kebab-case, e.g. `diagnose-gateway`. The skill name the model sees. */
  readonly name: string
  /** One line: when to use it. */
  readonly description: string
  /** Semver, e.g. `1.2.0`. Bumped with each change to the body, so a run can say which one it followed. */
  readonly version: string
  /** Markdown holding the five sections of {@link CUSTODIAN_SECTIONS}, in that order. */
  readonly body: string
}

/**
 * The workflow every custodian playbook follows, as its level-2 headings in this order: read the
 * current state, change it through validated commands, repair what the checks find, prove one live
 * outcome, and report what changed and what remains.
 */
export const CUSTODIAN_SECTIONS = ['Gather', 'Mutate', 'Repair', 'Prove', 'Report'] as const

const KEBAB_CHARS = /^[a-z0-9-]+$/
const SEMVER_NUMBER = /^(?:0|[1-9]\d*)$/
const SEMVER_LABEL = /^[0-9A-Za-z.-]+$/
const OPENING_FENCE = /^---\r?\n/

/** Lowercase words joined by single hyphens, e.g. `diagnose-gateway`. */
function isKebabName(value: string): boolean {
  return (
    KEBAB_CHARS.test(value) &&
    !value.startsWith('-') &&
    !value.endsWith('-') &&
    !value.includes('--')
  )
}

/** `MAJOR.MINOR.PATCH`, optionally followed by `-prerelease` and then `+build`. */
function isSemver(value: string): boolean {
  const plus = value.indexOf('+')
  const withoutBuild = plus === -1 ? value : value.slice(0, plus)
  if (plus !== -1 && !SEMVER_LABEL.test(value.slice(plus + 1))) return false
  const dash = withoutBuild.indexOf('-')
  const core = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)
  if (dash !== -1 && !SEMVER_LABEL.test(withoutBuild.slice(dash + 1))) return false
  const numbers = core.split('.')
  return numbers.length === 3 && numbers.every((part) => SEMVER_NUMBER.test(part))
}

const invalid = (where: string, why: string): CustodianPlaybookError =>
  new CustodianPlaybookError('CUSTODIAN_PLAYBOOK_INVALID', `custodian playbook ${where}: ${why}`)

/** The level-2 headings of `body` that name a contract section, in the order they appear. */
function sectionOrder(body: string): string[] {
  const known = new Set<string>(CUSTODIAN_SECTIONS)
  return body
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim())
    .filter((heading) => known.has(heading))
}

function checkPlaybook(spec: CustodianPlaybook, where: string): CustodianPlaybook {
  const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
  if (!text(spec.name) || !isKebabName(spec.name))
    throw invalid(where, `name must be kebab-case (got ${JSON.stringify(spec.name)})`)
  if (!text(spec.description)) throw invalid(where, 'description is missing')
  if (!text(spec.version) || !isSemver(spec.version))
    throw invalid(
      where,
      `version must be semver such as 1.0.0 (got ${JSON.stringify(spec.version)})`,
    )
  if (!text(spec.body)) throw invalid(where, 'body is empty')
  const found = sectionOrder(spec.body)
  for (const section of CUSTODIAN_SECTIONS) {
    const count = found.filter((heading) => heading === section).length
    if (count === 0) throw invalid(where, `section "## ${section}" is missing`)
    if (count > 1) throw invalid(where, `section "## ${section}" appears ${count} times`)
  }
  if (found.join() !== CUSTODIAN_SECTIONS.join())
    throw invalid(
      where,
      `sections must be in the order ${CUSTODIAN_SECTIONS.join(', ')} (found ${found.join(', ')})`,
    )
  return {
    name: spec.name,
    description: spec.description.trim(),
    version: spec.version,
    body: spec.body.trim(),
  }
}

/**
 * Check an inline playbook against the workflow contract and return it. Throws
 * `CustodianPlaybookError` (`CUSTODIAN_PLAYBOOK_INVALID`) naming the playbook and what is wrong:
 * a name that is not kebab-case, a missing description, a version that is not semver, or a section
 * of {@link CUSTODIAN_SECTIONS} missing, repeated or out of order.
 *
 * Inline playbooks travel inside a bundle or a single executable, where a folder of files does not.
 */
export function defineCustodianPlaybook(spec: CustodianPlaybook): CustodianPlaybook {
  return checkPlaybook(spec, `"${spec.name}"`)
}

function readFolder(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    throw new CustodianPlaybookError(
      'CUSTODIAN_PLAYBOOKS_UNREADABLE',
      `custodian playbook folder ${dir} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
      { cause: error },
    )
  }
}

function readPlaybookFile(file: string, folder: string): CustodianPlaybook {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    throw new CustodianPlaybookError(
      'CUSTODIAN_PLAYBOOKS_UNREADABLE',
      `custodian playbook file ${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
      { cause: error },
    )
  }
  const parsed = OPENING_FENCE.test(raw) ? splitFrontmatter(raw) : undefined
  if (parsed === undefined) throw invalid(file, 'has no YAML frontmatter between "---" lines')
  let meta: unknown
  try {
    meta = parseYaml(parsed.frontmatter.join('\n'))
  } catch (error) {
    throw new CustodianPlaybookError(
      'CUSTODIAN_PLAYBOOK_INVALID',
      `custodian playbook ${file}: the frontmatter is not YAML (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    )
  }
  const fields = (typeof meta === 'object' && meta !== null ? meta : {}) as Record<string, unknown>
  // YAML reads `version: 1.0` as a number; the contract wants the text the author wrote.
  const playbook = checkPlaybook(
    {
      name: fields.name as string,
      description: fields.description as string,
      version: fields.version as string,
      body: parsed.body,
    },
    file,
  )
  if (playbook.name !== folder)
    throw invalid(file, `the folder is named "${folder}" but the playbook is "${playbook.name}"`)
  return playbook
}

/**
 * Read the playbooks in `dir`: each `<dir>/<name>/SKILL.md`, with YAML frontmatter holding `name`,
 * `description` and `version`, and a body holding the five contract sections. Folders without a
 * `SKILL.md` are refused, so a misspelt file never silently drops a playbook. Sorted by name.
 *
 * Throws `CustodianPlaybookError`: `CUSTODIAN_PLAYBOOKS_UNREADABLE` for a folder or file that cannot
 * be read, `CUSTODIAN_PLAYBOOK_INVALID` for one that breaks the contract or whose folder name differs
 * from its `name`.
 */
export function loadCustodianPlaybooks(dir: string): CustodianPlaybook[] {
  return readFolder(dir)
    .map((folder) => readPlaybookFile(join(dir, folder, 'SKILL.md'), folder))
    .sort((left, right) => left.name.localeCompare(right.name))
}

export interface CustodianSkillSetOptions {
  /** The one agent that sees the playbooks, e.g. the operator's control agent. */
  readonly systemAgentId: string
  /** Inline or loaded playbooks; each is checked again and names must be unique. */
  readonly playbooks: readonly CustodianPlaybook[]
}

export interface CustodianSkillSet {
  readonly systemAgentId: string
  readonly playbooks: readonly CustodianPlaybook[]
  /**
   * The playbooks as SDK inline skills for `agentId`: all of them for the system agent, none for any
   * other, so an agent a chat sender reaches never sees them in its prompt or reads one by name.
   */
  skillsFor(agentId: string): InlineSkill[]
}

/** The instructions the model reads: the version first, so an answer can name what it followed. */
const instructionsOf = (playbook: CustodianPlaybook): string =>
  `Playbook ${playbook.name} v${playbook.version}. Follow its sections in order and name the playbook and version in the report.\n\n${playbook.body}`

/**
 * Custodian skills: versioned operational playbooks visible to one designated system agent only.
 * Pass `skillsFor(agentId)` as (part of) `skills.inline` when creating each agent; every agent other
 * than `systemAgentId` gets an empty list.
 *
 * Throws `CustodianPlaybookError` for a playbook that breaks the contract
 * (`CUSTODIAN_PLAYBOOK_INVALID`), a name given twice (`CUSTODIAN_PLAYBOOK_DUPLICATE`), or an empty
 * `systemAgentId` (`CUSTODIAN_PLAYBOOK_INVALID`).
 *
 * @example
 * ```ts
 * const custodian = createCustodianSkillSet({
 *   systemAgentId: 'control',
 *   playbooks: loadCustodianPlaybooks(new URL('../custodian-skills', import.meta.url).pathname),
 * })
 * const agent = await Agent.create({ model, skills: { inline: custodian.skillsFor(agentId) } })
 * ```
 */
export function createCustodianSkillSet(options: CustodianSkillSetOptions): CustodianSkillSet {
  if (typeof options.systemAgentId !== 'string' || options.systemAgentId.trim() === '')
    throw new CustodianPlaybookError(
      'CUSTODIAN_PLAYBOOK_INVALID',
      'custodian skill set: systemAgentId must be a non-empty string',
    )
  const playbooks = options.playbooks.map((playbook) => defineCustodianPlaybook(playbook))
  const seen = new Set<string>()
  for (const { name } of playbooks) {
    if (seen.has(name))
      throw new CustodianPlaybookError(
        'CUSTODIAN_PLAYBOOK_DUPLICATE',
        `custodian playbook "${name}" is given more than once`,
      )
    seen.add(name)
  }
  const { systemAgentId } = options
  return {
    systemAgentId,
    playbooks,
    skillsFor: (agentId) =>
      agentId === systemAgentId
        ? playbooks.map((playbook) =>
            Skill.create({
              name: playbook.name,
              description: playbook.description,
              instructions: instructionsOf(playbook),
            }),
          )
        : [],
  }
}
