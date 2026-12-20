---
'loopzero-presenter': patch
---

`createWireReader` puts the `refusal` a `data-tool-refusal` frame announces on that call's failed `tool-result`, as `readMessageStream` already did. It dropped the frame, so a call a person refused through `awaitApproval` reached `runHeadlessTurn` and every other reader of the canonical event as a generic tool error with no `refusal`. (#163)
