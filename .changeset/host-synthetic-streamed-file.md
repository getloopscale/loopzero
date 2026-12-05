---
"loopzero-host": patch
---

The synthetic channel records a streamed file attachment with the size it declares. With loopzero-gateway 0.2.0 a `file` attachment may carry a stream in place of bytes, and the summary read `byteLength` from it, which a stream does not have.
