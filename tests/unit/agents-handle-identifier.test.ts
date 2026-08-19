import { describe, it, expect } from 'vitest'
import {
  generateAgentsDts,
  generateAgentsRuntimeModule,
  handleIdentifier,
} from '../../packages/loopzero/src/vite-plugin/agents-typed-client.js'

/**
 * An agent's name comes from its file path, so kebab-case is normal and correct — the name is also
 * the URL segment (`agents/ask-loopzero.ts` → `POST /api/agents/ask-loopzero`).
 *
 * Emitting it verbatim as an exported binding produced `export const ask-loopzero`, which does not
 * parse. The generated `.loopzero/agents.d.ts` broke every tool reading it, and the runtime module
 * emitted the same syntax error as executable code (getloopscale/loopzero#318). The bug survived
 * because the fixtures only ever used single-word names.
 */

describe('handleIdentifier', () => {
  it('leaves a single-word name alone', () => {
    // Every name that already worked must keep working — this is not a rename.
    expect(handleIdentifier('chat')).toBe('chat')
    expect(handleIdentifier('support')).toBe('support')
  })

  it('camelCases a hyphenated name', () => {
    expect(handleIdentifier('ask-loopzero')).toBe('askLoopZero')
    expect(handleIdentifier('code-review-bot')).toBe('codeReviewBot')
  })

  it('camelCases a nested path', () => {
    expect(handleIdentifier('internal/triage')).toBe('internalTriage')
  })

  it('handles dots and underscores', () => {
    expect(handleIdentifier('v1.chat')).toBe('v1Chat')
    expect(handleIdentifier('my_agent')).toBe('my_agent')
  })

  it('prefixes a leading digit, which is not a valid identifier start', () => {
    expect(handleIdentifier('2fa')).toBe('_2fa')
  })

  it('always produces something a JS parser accepts', () => {
    const names = ['ask-loopzero', 'internal/triage', '2fa', 'a-b-c-d', 'chat', 'v1.chat']

    for (const name of names) {
      const identifier = handleIdentifier(name)
      expect(identifier, `"${name}" → "${identifier}"`).toMatch(/^[A-Za-z_$][\w$]*$/)
    }
  })
})

describe('generated output for a hyphenated agent', () => {
  const manifest = {
    agents: [{ name: 'ask-loopzero', filePath: 'agents/ask-loopzero.ts' }],
  } as Parameters<typeof generateAgentsDts>[0]['manifest']

  it('emits a parseable declaration', () => {
    const dts = generateAgentsDts({
      manifest,
      dtsOutPath: '/project/.loopzero/agents.d.ts',
      projectRoot: '/project',
    })

    expect(dts).toContain('export const askLoopZero: AgentHandle<')
    expect(dts).not.toContain('export const ask-loopzero')
    // The URL keeps the kebab form — the identifier changes, the route must not.
    expect(dts).toContain("'ask-loopzero': {")
  })

  it('emits a parseable runtime module, and keeps the route kebab-cased', () => {
    const js = generateAgentsRuntimeModule(['ask-loopzero'])

    expect(js).toContain("export const askLoopZero = agentHandle('/api/agents/ask-loopzero')")
    expect(js).not.toContain('export const ask-loopzero')
  })

  it('declares only valid identifiers, whatever the agent names are', () => {
    const js = generateAgentsRuntimeModule(['ask-loopzero', 'chat', 'internal/triage', '2fa'])
    const declared = [...js.matchAll(/^export const (\S+) =/gm)].map((match) => match[1])

    expect(declared).toHaveLength(4)
    for (const identifier of declared) {
      // The exact check the JS grammar applies to a binding name. `ask-loopzero` fails it, which is
      // why the generated module used to be a syntax error rather than code.
      expect(identifier, `"${identifier}" is not a valid binding name`).toMatch(
        /^[A-Za-z_$][\w$]*$/,
      )
    }
  })
})
