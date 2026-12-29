---
'loopzero-agents': minor
---

`startSandboxBrowserObserver` downloads its image from `ghcr.io/getloopscale/loopzero-sandbox-browser` in place of installing Chromium on the machine, and builds it only when the download fails. `pull: false` keeps the build. `SANDBOX_BROWSER_PUBLISHED_IMAGE` names the image.

A container that ends while starting is reported at once with what it wrote. The start used to wait for its full timeout and say the screen did not answer.
