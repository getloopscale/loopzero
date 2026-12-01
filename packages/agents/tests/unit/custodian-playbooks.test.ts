import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  type CustodianPlaybook,
  CustodianPlaybookError,
  createCustodianSkillSet,
  defineCustodianPlaybook,
  loadCustodianPlaybooks,
} from '../../src/custodian/index.js'

const BODY = [
  '## Gather',
  'Read the status.',
  '## Mutate',
  'Change one setting.',
  '## Repair',
  'Run the doctor.',
  '## Prove',
  'Send one message.',
  '## Report',
  'Say what changed.',
].join('\n')

const playbook = (overrides: Partial<CustodianPlaybook> = {}): CustodianPlaybook => ({
  name: 'diagnose-host',
  description: 'Diagnose the host without changing it.',
  version: '1.0.0',
  body: BODY,
  ...overrides,
})

function refusal(run: () => unknown): CustodianPlaybookError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(CustodianPlaybookError)
    return error as CustodianPlaybookError
  }
  throw new Error('expected a CustodianPlaybookError, nothing was thrown')
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function folderWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'custodian-playbooks-'))
  dirs.push(dir)
  for (const [folder, text] of Object.entries(files)) {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, 'SKILL.md'), text)
  }
  return dir
}

const skillFile = (name: string, version = '2.1.0', body = BODY): string =>
  `---\nname: ${name}\ndescription: The ${name} playbook.\nversion: ${version}\n---\n\n${body}\n`

describe('custodian skill set', () => {
  it('shows the playbooks to the system agent only, with the version in the instructions', () => {
    const set = createCustodianSkillSet({ systemAgentId: 'control', playbooks: [playbook()] })
    const skills = set.skillsFor('control')
    expect(skills.map((skill) => skill.name)).toEqual(['diagnose-host'])
    expect(skills[0]?.instructions).toMatch(/^Playbook diagnose-host v1\.0\.0\./)
    expect(skills[0]?.instructions).toContain('## Prove')
    expect(set.skillsFor('chat-agent')).toEqual([])
    expect(set.skillsFor('')).toEqual([])
  })

  it('refuses the same playbook name twice', () => {
    const error = refusal(() =>
      createCustodianSkillSet({ systemAgentId: 'control', playbooks: [playbook(), playbook()] }),
    )
    expect(error.code).toBe('CUSTODIAN_PLAYBOOK_DUPLICATE')
    expect(error.message).toContain('diagnose-host')
  })

  it('refuses an empty system agent id', () => {
    expect(refusal(() => createCustodianSkillSet({ systemAgentId: ' ', playbooks: [] })).code).toBe(
      'CUSTODIAN_PLAYBOOK_INVALID',
    )
  })
})

describe('custodian playbook contract', () => {
  it('accepts a playbook with the five sections in order', () => {
    expect(defineCustodianPlaybook(playbook()).name).toBe('diagnose-host')
  })

  it('refuses a playbook missing a section and names the section', () => {
    const error = refusal(() =>
      defineCustodianPlaybook(playbook({ body: BODY.replace('## Repair', '## Fix') })),
    )
    expect(error.code).toBe('CUSTODIAN_PLAYBOOK_INVALID')
    expect(error.message).toContain('"diagnose-host"')
    expect(error.message).toContain('## Repair')
  })

  it('refuses sections out of order', () => {
    const swapped = BODY.replace('## Gather', '## TEMP')
      .replace('## Mutate', '## Gather')
      .replace('## TEMP', '## Mutate')
    expect(refusal(() => defineCustodianPlaybook(playbook({ body: swapped }))).message).toMatch(
      /order Gather, Mutate, Repair, Prove, Report \(found Mutate, Gather/,
    )
  })

  it('refuses a version that is not semver, a non-kebab name and an empty description', () => {
    expect(refusal(() => defineCustodianPlaybook(playbook({ version: 'v1' }))).message).toContain(
      'semver',
    )
    expect(
      refusal(() => defineCustodianPlaybook(playbook({ name: 'Diagnose Host' }))).message,
    ).toContain('kebab-case')
    expect(
      refusal(() => defineCustodianPlaybook(playbook({ description: ' ' }))).message,
    ).toContain('description')
  })
})

describe('loadCustodianPlaybooks', () => {
  it('reads SKILL.md folders, sorted by name, and serves them to the system agent', () => {
    const dir = folderWith({
      'restore-backup': skillFile('restore-backup'),
      'add-provider': skillFile('add-provider', '0.3.1'),
    })
    const playbooks = loadCustodianPlaybooks(dir)
    expect(playbooks.map(({ name, version }) => `${name}@${version}`)).toEqual([
      'add-provider@0.3.1',
      'restore-backup@2.1.0',
    ])
    expect(playbooks[0]?.body.startsWith('## Gather')).toBe(true)
    const set = createCustodianSkillSet({ systemAgentId: 'ops', playbooks })
    expect(set.skillsFor('ops').map((skill) => skill.name)).toEqual([
      'add-provider',
      'restore-backup',
    ])
  })

  it('refuses a folder whose name differs from its playbook', () => {
    const error = refusal(() =>
      loadCustodianPlaybooks(folderWith({ 'restore-backups': skillFile('restore-backup') })),
    )
    expect(error.code).toBe('CUSTODIAN_PLAYBOOK_INVALID')
    expect(error.message).toContain('restore-backups')
  })

  it('refuses a file without frontmatter or with a non-semver version, naming the file', () => {
    const plain = folderWith({ plain: BODY })
    expect(refusal(() => loadCustodianPlaybooks(plain)).message).toContain(
      join(plain, 'plain', 'SKILL.md'),
    )
    const numeric = folderWith({ numeric: skillFile('numeric', '1.0') })
    expect(refusal(() => loadCustodianPlaybooks(numeric)).message).toContain('semver')
  })

  it('refuses a folder with no SKILL.md and a playbook folder that does not exist', () => {
    const dir = folderWith({})
    mkdirSync(join(dir, 'empty'))
    expect(refusal(() => loadCustodianPlaybooks(dir)).code).toBe('CUSTODIAN_PLAYBOOKS_UNREADABLE')
    expect(refusal(() => loadCustodianPlaybooks(join(dir, 'missing'))).code).toBe(
      'CUSTODIAN_PLAYBOOKS_UNREADABLE',
    )
  })
})
