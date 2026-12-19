---
"loopzero": patch
---

The client entry turns zod's `jitless` mode on in a module it imports first, `/@loopzero/zod-jitless`, so no module the page imports can make zod probe for `eval`. The call used to sit in the entry's body, which runs after every import, and `loopzero-ui` builds a schema while it is imported, so every page load still filed a `script-src` report under the default CSP. (#88)
