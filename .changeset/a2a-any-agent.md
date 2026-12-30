---
"loopzero-agents": patch
---

`findA2AAgent` finds an agent of any product by its A2A card, in protocol 1.0 or 0.3. It checks the credential without starting work, gives the agent a task and waits for the answer. `createA2ATool` takes `protocol: 'a2a'` to do the same as a tool. Tried with OpenClaw, Hermes Agent and LoopClaw.
