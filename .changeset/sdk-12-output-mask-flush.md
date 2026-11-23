---
'@getloopscale/loopzero-agents': patch
'@getloopscale/loopzero-presenter': patch
'@getloopscale/loopzero-host': patch
'loopzero': patch
---

The `@getloopscale/loopzero-sdk` peer range is widened to `<13`, so `@getloopscale/loopzero-sdk@12.0.0` is supported. The capability map is measured against it, and LoopBot flushes its output mask through the `flush` of the `wrapStreams` handle that 12.0.0 adds.
