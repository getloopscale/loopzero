---
"loopzero-team": minor
---

`decide` takes a `key`: a later call with the same gate, scope and key returns the first call's result and stores no second record, so a redelivered job neither asks the bot again nor leaves the owner two requests. A keyed request still waiting is sent to `notifyOwner` again with the same id. `TeamStore` gains `insertIfAbsent`, which both bundled stores implement; a custom store needs it too ([#143](https://github.com/getloopscale/loopzero/issues/143)).
