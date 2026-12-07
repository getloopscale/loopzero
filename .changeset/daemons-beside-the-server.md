---
"loopzero": minor
---

Run long-lived daemons beside the server. A file under `server/daemons/` exports `defineDaemon(name, { start })` from `loopzero/server/daemon`; `start` opens a connection, such as a bot's WebSocket, and may return a function that closes it. `loopzero build` writes `.loopzero/daemons.json`, and `loopzero start` and `loopzero dev` start every daemon, log a failing `start` with its name and try again after 1 second, then 2, 4 and so on up to 60, and call each stop function on shutdown after the job worker has finished. `ctx.queue.enqueue(name, input, { idempotencyKey })` writes a job to `jobs.backend` at once and rejects with `JobsBackendNotConfiguredError` without one. `loopzero dev --no-daemons` leaves them off.
