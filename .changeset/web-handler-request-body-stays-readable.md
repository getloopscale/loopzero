---
"loopzero": patch
---

A POST handler run by the Web executor (`executeWebRequest`, the edge and Worker path) can read the request body with `request.text()` again. The body parser consumed the original stream before the handler ran, so a webhook handler failed with "Body is unusable" and could not verify a signature over the raw payload. The parsers now read a clone.
