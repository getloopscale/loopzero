---
'loopzero-agents': minor
---

`loopzero-agents/custodian`: versioned operational playbooks that only one designated system agent sees. `createCustodianSkillSet({ systemAgentId, playbooks })` hands them out as inline skills through `skillsFor(agentId)`, and every playbook, defined inline with `defineCustodianPlaybook` or read from `<dir>/<name>/SKILL.md` folders with `loadCustodianPlaybooks`, is checked for a kebab-case name, a semver version and the sections Gather, Mutate, Repair, Prove and Report in that order. A playbook that breaks the contract throws `CustodianPlaybookError`.
