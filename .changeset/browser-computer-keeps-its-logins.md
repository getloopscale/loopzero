---
'loopzero-agents': minor
---

`startSandboxBrowserObserver` can keep a browser between containers. With `profileDir`, its cookies, logins and tabs live in a directory of the Docker host, and closing it lets Chromium write them first. `blockPrivateNetwork` limits the browser to public addresses, `chromiumSandbox` runs Chromium with its own sandbox, and `exited` tells when the container ended.

Each container now runs on a Docker network of its own. On the default network, one browser container could open the ports of another.
