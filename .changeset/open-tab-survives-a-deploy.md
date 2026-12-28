---
'loopzero': patch
---

A tab opened before a deploy opens the next page on the new build. When a page chunk is gone, the browser asks the server for the current document and, if the build changed, reloads onto the requested page, at most once per build. A server that is restarting is asked again for up to 15 seconds (#217).
