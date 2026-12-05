---
"loopzero-host": minor
---

`createSessionModelSwitch` takes `{ model?, serviceTier? }` as well as a model id, so a session can switch to the provider's priority tier on its own model, to a second model, or to both. `SessionModelSwitch.model` is now optional, and `serviceTier` says which tier the switch asks for. A switch that names neither is a `TypeError`.
