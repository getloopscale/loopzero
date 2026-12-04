---
'loopzero-agents': minor
---

`createSkillLayers` takes `disabled` and `disabledPlugins`, read again at every resolution. A skill named in `disabled` is withheld wherever it comes from, so the SDK does not list it and `skill_read` does not serve it. With `project` on, the skill folder of a plugin bundle named in `disabledPlugins` is not read.
