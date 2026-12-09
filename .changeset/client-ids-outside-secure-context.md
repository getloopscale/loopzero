---
"loopzero-agents": minor
---

The client draws its chat and message ids with `randomId()`, now exported from `loopzero-agents/client`, which falls back to `crypto.getRandomValues` where `crypto.randomUUID` is missing. Browsers leave `randomUUID` out of a page that is not a secure context (plain HTTP from a LAN or container address), and `useAgent` used to throw there on the first render.
