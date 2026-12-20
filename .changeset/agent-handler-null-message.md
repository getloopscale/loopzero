---
'loopzero': patch
---

A mounted agent answers 400 `BAD_REQUEST` when the last entry of `messages` is not an object, such as `null`. It threw a `TypeError` reading `.parts`, so the client got a server error. (#161)
