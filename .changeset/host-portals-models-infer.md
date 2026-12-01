---
'loopzero-host': minor
---

Add three subpaths. `loopzero-host/portals` shows an owner's dev server in the owner's browser through an authenticated reverse proxy: one listener per portal, HTTP with streamed bodies and WebSocket upgrades, only loopback ports in an allowlist or targets the operator named, a one-time sign-in link that buys an HttpOnly cookie, and the app's own credential accepted and never forwarded. It ships an admin route, a launch route for a signed-in browser and the `portal` tool. `loopzero-host/models` holds the recommended models: an ordered, hand-curated list with provider, id, OpenRouter id, purposes and curation date. `loopzero-host/infer` holds the generic half of a headless `infer` command (dispatch by family and action, a JSON envelope with `version`, typed error codes, exit codes) and capabilities over `loopzero-sdk` for `model.run`, `model.list`, `embedding.create`, `image.generate` and `web.search`.
