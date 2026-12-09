---
"loopzero": patch
---

A route on the Node server reads an `application/x-www-form-urlencoded` body instead of answering 415 before its handler runs. `body` holds the form's fields, a repeated name keeping every value as multipart does, and `ctx.request` carries the bytes as they arrived, so a route can verify a Slack signature over a button press.
