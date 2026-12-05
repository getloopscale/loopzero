import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  AgentGuidanceError,
  loadAgentGuidance,
  type AgentGuidanceConfig,
} from '../../src/config-entry.js'

let directory: string
const write = (name: string, content: string | Buffer): void =>
  writeFileSync(join(directory, name), content)
const config = (extra: Partial<AgentGuidanceConfig> = {}): AgentGuidanceConfig => ({
  directory,
  agents: ['main'],
  append: ['instructions.md'],
  ...extra,
})

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'agent-guidance-')))
  write('instructions.md', 'V1')
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

describe('loadAgentGuidance', () => {
  it('adds ordered prepend and append text only for the exact agent ids listed', () => {
    mkdirSync(join(directory, 'nested'))
    write('nested/first.md', 'First.')
    write('second.md', 'Second.')
    const guidance = loadAgentGuidance(config({ prepend: ['nested/first.md', 'second.md'] }))
    expect(guidance.contributionFor('main')).toEqual({ prepend: 'First.\n\nSecond.', append: 'V1' })
    expect(guidance.apply('Own prompt.', 'main')).toBe('First.\n\nSecond.\n\nOwn prompt.\n\nV1')
    expect(guidance.contributionFor('MAIN')).toBeUndefined()
    expect(guidance.contributionFor('other')).toBeUndefined()
    expect(guidance.contributionFor(undefined)).toBeUndefined()
    expect(guidance.apply('Own prompt.', 'other')).toBe('Own prompt.')
  })

  it('keeps the snapshot it read until the guidance is loaded again', () => {
    const guidance = loadAgentGuidance(config())
    write('instructions.md', 'V2')
    expect(guidance.contributionFor('main')).toEqual({ append: 'V1' })
    expect(loadAgentGuidance(config()).contributionFor('main')).toEqual({ append: 'V2' })
  })

  it.each([
    ['relative directory', { directory: 'relative' }, 'absolute'],
    ['NUL directory', { directory: '/bad\0' }, 'absolute'],
    ['empty agents', { agents: [] }, 'agents'],
    ['blank agent', { agents: [' '] }, 'agents'],
    ['padded agent', { agents: [' main'] }, 'agents'],
    ['duplicate agent', { agents: ['main', 'main'] }, 'agents'],
    ['long agent', { agents: ['a'.repeat(129)] }, 'agents'],
    [
      'too many agents',
      { agents: Array.from({ length: 65 }, (_, i) => `agent-${String(i)}`) },
      'agents',
    ],
    ['duplicate files', { prepend: ['instructions.md'] }, 'must not repeat'],
    [
      'too many files',
      { append: Array.from({ length: 9 }, (_, i) => `${String(i)}.md`) },
      '1 to 8',
    ],
    ['no files', { prepend: [], append: [] }, '1 to 8'],
  ] as const)('refuses a configuration with %s', (_name, extra, message) => {
    expect(() => loadAgentGuidance(config(extra as Partial<AgentGuidanceConfig>))).toThrow(
      AgentGuidanceError,
    )
    expect(() => loadAgentGuidance(config(extra as Partial<AgentGuidanceConfig>))).toThrow(message)
  })

  it.each([
    'nested/../rules.md',
    '/rules.md',
    'a\\b.md',
    'a//b.md',
    'a/./b.md',
    'a.md:stream',
    'a'.repeat(257),
  ])('refuses the unsafe file name %s', (name) => {
    expect(() => loadAgentGuidance(config({ append: [name] }))).toThrow('relative file names')
  })

  it.each([' \n', 'bad\0text', Buffer.from([0xff]), 'a'.repeat(16385)])(
    'refuses invalid content without naming the path or quoting the text (%#)',
    (content) => {
      write('instructions.md', content)
      expect(() => loadAgentGuidance(config())).toThrow(
        /^agent guidance: instruction file 1 could not be loaded; [\w ,;-]+$/,
      )
    },
  )

  it('counts UTF-8 bytes and the separators against the combined limit', () => {
    const names = ['a.md', 'b.md', 'c.md', 'd.md']
    for (const name of names) write(name, '\u00e9'.repeat(8192))
    expect(() => loadAgentGuidance(config({ append: names }))).toThrow(
      'combined instructions exceed',
    )
    write('d.md', '\u00e9'.repeat(8189))
    expect(loadAgentGuidance(config({ append: names })).contributionFor('main')).toBeDefined()
  })

  it.each([
    ['a directory', () => mkdirSync(join(directory, 'target.md'))],
    [
      'a symbolic link',
      () => symlinkSync(join(directory, 'instructions.md'), join(directory, 'target.md')),
    ],
    [
      'a hard link',
      () => linkSync(join(directory, 'instructions.md'), join(directory, 'target.md')),
    ],
  ] as const)('refuses %s in place of a file', (_kind, prepare) => {
    prepare()
    expect(() => loadAgentGuidance(config({ append: ['target.md'] }))).toThrow(
      'instruction file 1 could not be loaded',
    )
  })

  it('refuses a file under a linked directory and a linked guidance directory', () => {
    mkdirSync(join(directory, 'real'))
    write('real/target.md', 'Synthetic.')
    symlinkSync(join(directory, 'real'), join(directory, 'linked'))
    expect(() => loadAgentGuidance(config({ append: ['linked/target.md'] }))).toThrow(
      'instruction file 1',
    )
    expect(() =>
      loadAgentGuidance(config({ directory: join(directory, 'linked'), append: ['target.md'] })),
    ).toThrow('instruction file 1')
  })

  it('refuses the whole contribution when a later file fails', () => {
    expect(() =>
      loadAgentGuidance(config({ prepend: ['instructions.md'], append: ['missing.md'] })),
    ).toThrow('instruction file 2')
  })
})
