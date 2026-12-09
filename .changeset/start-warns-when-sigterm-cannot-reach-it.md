---
"loopzero": patch
---

`loopzero start` warns at startup when SIGTERM cannot reach it: in a container whose process 1 is npm, npx, pnpm, yarn or a shell-form `CMD`, the signal never arrives, so a deploy killed the job in progress instead of letting it finish, with nothing in the log. The warning names the launcher and both fixes: run `./node_modules/.bin/loopzero start` as process 1, as `loopzero docker` writes it, or start the container with an init (`docker run --init`, `init: true` in compose). (#43)
