---
"loopzero": patch
---

`startTestServer` no longer mistakes the dev server's own listener for a foreign one on a busy machine. It reads the process's open files one at a time, so a file that closes during the check no longer hides the listening socket, and the boot no longer fails with "port N was taken by another process" ([#148](https://github.com/getloopscale/loopzero/issues/148)).
