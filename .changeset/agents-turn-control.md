---
'loopzero-agents': minor
---

`loopzero-agents/commands` gains turn control for chat assistants. `createTurnControl` tracks the turns each conversation is running, by key, and keeps the conversation's reasoning effort. `stop` cancels the running turns, `steer` injects a note into the latest one, and `reset` cancels them, resets the session and forgets the effort. A tracked turn's `settle` reports a turn that was stopped as `cancelled`, apart from a failure, so a surface owes no error reply for it. `turnCommandHandlers` binds `/stop`, `/steer`, `/think` and `/new` to a control, for `sessionCommands` or a surface's own command table, and `TurnControlError` names a refused effort level (`invalid_effort`) or a cancel that threw (`cancel_failed`).
