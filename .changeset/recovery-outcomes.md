---
"loopzero": patch
---

When two processes recover the same stopped turn at once, the one that finds its session already held reports it as `taken`, not `continued`, and a recovered turn whose stream ends in an error is reported as `failed` with the error. (#176)
