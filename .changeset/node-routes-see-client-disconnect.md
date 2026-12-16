---
"loopzero": patch
---

On the Node server, a client that disconnects before a route's response finished aborts `request.signal` and cancels the response body stream. Neither happened, so an SSE route that releases its subscription on either one kept it, and every reconnect added another ([#134](https://github.com/getloopscale/loopzero/issues/134)).
