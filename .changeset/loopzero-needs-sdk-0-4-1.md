---
"loopzero": minor
---

`loopzero` needs `loopzero-sdk` 0.4.1 or later as its peer, the floor of the `loopzero-agents` it depends on. The peer range was `>=0.1.0 <1.0.0`, so an app on an older SDK satisfied the peer and npm installed a second SDK copy for `loopzero-agents` (#25, #28).
