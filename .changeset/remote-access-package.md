---
'loopzero-remote': minor
---

New package `loopzero-remote`: identity-based remote access for a LoopZero app. An instance signs single-use invite links, admits a device only after its owner types the six digits the device shows, burns an invite that a second device redeems, admits nobody when the app cannot equip the approved device (the owner and the device both hear why), and serves admitted members through an encrypted iroh tunnel (`loopzero-remote/iroh`, with `@number0/iroh` 1.2.0 as an optional peer) that needs no open port and no hosted service. There is no default relay: an app names its own or opts in to `'n0-public'`. `loopzero-remote/join` enrolls a device and opens a local forward to the instance, `loopzero-remote/relay` and the `loopzero-remote relay fetch|run` command fetch n0's `iroh-relay` 1.5.0 pinned by SHA-256, and a recovery kit lets the owner move the instance to new keys (`rebind`) or delete its identity (`unlink`).
