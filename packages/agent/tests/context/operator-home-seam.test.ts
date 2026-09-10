/**
 * B-167 — the operator's root is reachable as a parameter, not only as a process-wide env var.
 *
 * `buildChatAgent` takes `cwd` and had no `home`, so `homedir()` was called at three independent
 * sites in one build (`chat.ts`, twice, and `composition-record.ts`). The first pass migrated two of
 * the three. Every test that wanted a
 * controlled operator root had to reach for `process.env.HOME`, which is process-wide: it leaks
 * across whatever else shares the worker, and it cannot express "this build reads that root" while a
 * sibling build reads another.
 *
 * Measured before the seam existed: the same commit, in the same checkout, reported 2646/4488 with
 * an empty home and 2648/4488 with a home holding a 163,836-char `~/.loopzero/rules` — so total
 * coverage was a property of the machine, on the axis B-161 did not close.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const realHome = process.env.HOME

const realStateDir = process.env.LOOPZERO_HOME

beforeEach(() => {
  // B-172 — `$LOOPZERO_HOME` outranks the `home` argument by design: `homeStateDir` reads the env
  // first, and config, the trust store and MCP scopes all resolve through it. An operator who
  // exports it therefore sends this file's builds to their own state dir, and the seam these tests
  // pin has nothing to do with that. Isolating it is what makes the assertions about the SEAM.
  delete process.env.LOOPZERO_HOME
})

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
  if (realStateDir === undefined) delete process.env.LOOPZERO_HOME
  else process.env.LOOPZERO_HOME = realStateDir
})

function operatorRootWithAgentsMd(marker: string): string {
  const home = mkdtempSync(join(tmpdir(), 'b167-agentsmd-'))
  // `.loopzero/`, not the home root: #72 put the operator's instructions in the same directory as the
  // rest of their state. Writing it at the root made this test fail for a reason that had nothing to
  // do with the seam — worth the comment, because the wrong-fixture failure reads exactly like a
  // broken fix.
  mkdirSync(join(home, '.loopzero'), { recursive: true })
  writeFileSync(join(home, '.loopzero', 'AGENTS.md'), `# Operator\n\n${marker}\n`)
  return home
}

function operatorRoot(skill: string): string {
  const home = mkdtempSync(join(tmpdir(), 'b167-home-'))
  const dir = join(home, '.loopzero', 'skills', skill)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${skill}\ndescription: operator skill\n---\n\nBody.\n`)
  return home
}

describe('the operator root is a parameter of the build', () => {
  it('test_an_injected_home_is_read_instead_of_the_process_environment', async () => {
    // The assertion that makes the seam real: HOME points at a root with NOTHING in it, the
    // parameter points at one with a skill, and the record must follow the parameter.
    const injected = operatorRoot('from-the-parameter')
    process.env.HOME = mkdtempSync(join(tmpdir(), 'b167-env-empty-'))

    const { buildChatAgent } = await import('../../src/chat.js')
    let wired: { skills: { active: readonly string[] } } | undefined
    await buildChatAgent({
      cwd: mkdtempSync(join(tmpdir(), 'b167-project-')),
      home: injected,
      onWired: (w: { skills: { active: readonly string[] } }) => {
        wired = w
      },
    } as never)

    expect(wired?.skills.active, 'the build read the environment instead of its argument').toContain(
      'from-the-parameter',
    )
  })

  it('test_the_operators_agents_md_follows_the_parameter_too', async () => {
    // The THIRD site — the one the first pass skipped. An earlier version of this comment called it
    // the fourth, which was wrong: the item named three before any code was written, and two were
    // migrated. Nothing was missing from the list; an item on it was not ticked off. `projectDocument` read `homedir()` itself,
    // so rules followed the parameter while the operator's AGENTS.md followed the machine — measured
    // by a reviewer with a marker in each root, not inferred.
    //
    // The site survived because the list of three came from B-161's review and was treated as a
    // census. This test is what makes a fifth site fail loudly instead of being counted again.
    const injected = operatorRootWithAgentsMd('MARKER-FROM-THE-PARAMETER')
    process.env.HOME = operatorRootWithAgentsMd('MARKER-FROM-THE-ENVIRONMENT')

    const { buildChatAgent } = await import('../../src/chat.js')
    const agent = await buildChatAgent({
      cwd: mkdtempSync(join(tmpdir(), 'b167-project-')),
      home: injected,
    } as never)
    // Serialised rather than reaching for a field: the composed persona lands in `system`, whose
    // SHAPE is the SDK's business and has changed before. What this test is about is which root the
    // text came from, and that survives any shape.
    const text = JSON.stringify(agent)

    expect(text, 'the operator AGENTS.md came from the machine, not the argument').toContain(
      'MARKER-FROM-THE-PARAMETER',
    )
    expect(text, 'the ambient root still reached the prompt').not.toContain('MARKER-FROM-THE-ENVIRONMENT')
  })

  it('test_the_operators_rules_follow_the_parameter_too', async () => {
    // The surface the item was OPENED about, and the one with no regression test until a reviewer
    // measured it: two mutants stayed green — dropping `operatorHome` from `bothRuleRoots`, and
    // pointing `loadUserRules` back at `homedir()`. The 163,836-char corpus in B-167's own evidence
    // is this surface, so the gap was exactly where the attention had been.
    const injected = mkdtempSync(join(tmpdir(), 'b167-rules-param-'))
    mkdirSync(join(injected, '.loopzero', 'rules'), { recursive: true })
    writeFileSync(join(injected, '.loopzero', 'rules', 'r.md'), '# R\n\nMARKER-RULES-FROM-PARAMETER\n')

    const ambient = mkdtempSync(join(tmpdir(), 'b167-rules-env-'))
    mkdirSync(join(ambient, '.loopzero', 'rules'), { recursive: true })
    writeFileSync(join(ambient, '.loopzero', 'rules', 'r.md'), '# R\n\nMARKER-RULES-FROM-ENVIRONMENT\n')
    process.env.HOME = ambient

    const { buildChatAgent } = await import('../../src/chat.js')
    const agent = await buildChatAgent({
      cwd: mkdtempSync(join(tmpdir(), 'b167-project-')),
      home: injected,
    } as never)
    const text = JSON.stringify(agent)

    expect(text, 'the operator rules came from the machine, not the argument').toContain(
      'MARKER-RULES-FROM-PARAMETER',
    )
    expect(text, 'the ambient root still reached the prompt').not.toContain('MARKER-RULES-FROM-ENVIRONMENT')
  })

  it('test_without_the_parameter_the_environment_still_decides', async () => {
    // Anti-vacuity, and a compatibility guarantee: every existing caller passes no `home`, so the
    // default must remain the operator's actual root. A seam that changed the default would move
    // behaviour for every surface while claiming to be a test affordance.
    process.env.HOME = operatorRoot('from-the-environment')

    const { buildChatAgent } = await import('../../src/chat.js')
    let wired: { skills: { active: readonly string[] } } | undefined
    await buildChatAgent({
      cwd: mkdtempSync(join(tmpdir(), 'b167-project-')),
      onWired: (w: { skills: { active: readonly string[] } }) => {
        wired = w
      },
    } as never)

    expect(wired?.skills.active, 'the default stopped being the operator root').toContain(
      'from-the-environment',
    )
  })
})
