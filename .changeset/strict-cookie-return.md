---
'loopzero-connect': patch
---

Connecting an account works in an app whose session cookie is `SameSite=Strict`: the browser came back from the provider without the cookie, and the answer was a 401.
