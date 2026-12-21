---
"loopzero-agents": minor
"loopzero": patch
---

A send the SDK refuses before the turn starts (`session_busy`, a refused resume, a recovery another process took) is logged as one warning, `agent turn refused (<code>)`, and no longer as a failed turn with a stack. `loopzero-agents` exports the list of these codes as `SEND_REFUSAL_CODES`, which the agent route uses to answer them. (#178)
