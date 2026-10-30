---
"loopzero": patch
---

The `defineWebhook` example in its docblock (shown in editor tooltips) imports `defineWebhook` and `stripe` from `loopzero/server/webhook`. It imported `stripe` from `loopzero/server/webhook/providers`, which is not in `package.json#exports` and fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`, and `defineWebhook` from the deprecated `loopzero/server` umbrella. (#1024)
