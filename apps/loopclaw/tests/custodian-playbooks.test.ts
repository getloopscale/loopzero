/** OC-155: LoopClaw's operational playbooks follow the framework's contract and reach the system agent only. */
import { createCustodianSkillSet, CUSTODIAN_SECTIONS, defineCustodianPlaybook } from 'loopzero-agents/custodian'
import { describe, expect, it } from 'vitest'

import { COMMAND_NAMES } from '../src/cli.js'
import { CONTROL_AGENT_ID, custodianPlaybooks, custodianSkills } from '../src/skills/custodian.js'

describe('LoopClaw custodian playbooks', () => {
  it('each passes the five-section contract with a semver version', () => {
    for (const playbook of custodianPlaybooks()) {
      expect(defineCustodianPlaybook(playbook), playbook.name).toEqual(playbook)
      const headings = [...playbook.body.matchAll(/^## (\w+)$/gm)].map((match) => match[1])
      expect(headings, playbook.name).toEqual([...CUSTODIAN_SECTIONS])
    }
  })

  it('cover the operations LoopClaw has commands for', () => {
    expect(custodianPlaybooks().map((playbook) => playbook.name).sort()).toEqual([
      'add-model-provider',
      'cloud-image-bake',
      'configure-channel',
      'configure-search',
      'create-agent',
      'diagnose-gateway',
      'incident-response',
      'manage-plugin',
      'restore-backup',
      'rotate-credential',
      'upgrade-loopclaw',
    ])
  })

  it('name only loopclaw commands that exist', () => {
    const named = custodianPlaybooks().flatMap((playbook) =>
      [...playbook.body.matchAll(/`loopclaw ([a-z-]+)/g)].map((match) => match[1]),
    )
    expect(named.length).toBeGreaterThan(20)
    expect(named.filter((name) => !COMMAND_NAMES.includes(name ?? ''))).toEqual([])
  })

  it('are offered to the control agent only, each carrying its version', () => {
    const skills = custodianSkills()
    expect(skills).toHaveLength(custodianPlaybooks().length)
    expect(skills.find((skill) => skill.name === 'restore-backup')?.instructions).toMatch(/^Playbook restore-backup v1\.0\.0\./)
    const set = createCustodianSkillSet({ systemAgentId: CONTROL_AGENT_ID, playbooks: custodianPlaybooks() })
    expect(set.skillsFor('main')).toEqual([])
    expect(set.skillsFor(CONTROL_AGENT_ID).map((skill) => skill.name)).toEqual(skills.map((skill) => skill.name))
  })
})
