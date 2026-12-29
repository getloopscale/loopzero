---
'loopzero-agents': patch
---

The model sees the skills an agent is given as objects (`Skill.create`). They were left out of the list in its prompt, because the SDK hides every skill that `enabled` does not name.
