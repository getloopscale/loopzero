---
"loopzero-agents": patch
---

`TimelineRunResult.error` declares `message`, `code` and `cause`. Declared with `message` alone, it refused a run type whose `error` reports only a `code`, so an app passing its own run type to `timelineSessionTurn` stopped compiling.
