---
"loopzero-host": patch
---

`loopzero-host` declares `loopzero-sdk` 0.15.0 and `loopzero-gateway` 0.2.0 as the bottom of their peer ranges. The old floor of 0.1.0 for both could not build the host: `ServiceTier` is not in `loopzero-sdk` 0.1.x, and a `loopzero-gateway` older than 0.2.0 has no streamed attachment for the synthetic channel to read. The SDK floor matches the one the rest of the framework declares. (#94, #95)
