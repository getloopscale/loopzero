# loopzero-remote

## 0.3.0

### Minor Changes

- 2cabc09: The oldest supported Node is 22.19. It was 22.12.

## 0.2.0

### Minor Changes

- New package `loopzero-remote`: identity-based remote access for a LoopZero app. An instance signs single-use invite links, admits a device only after its owner types the six digits the device shows, burns an invite that a second device redeems, admits nobody when the app cannot equip the approved device (the owner and the device both hear why), and serves admitted members through an encrypted iroh tunnel (`loopzero-remote/iroh`, with `@number0/iroh` 1.2.0 as an optional peer) that needs no open port and no hosted service. There is no default relay: an app names its own or opts in to `'n0-public'`. `loopzero-remote/join` enrolls a device and opens a local forward to the instance, `loopzero-remote/relay` and the `loopzero-remote relay fetch|run` command fetch n0's `iroh-relay` 1.5.0 pinned by SHA-256, and a recovery kit lets the owner move the instance to new keys (`rebind`) or delete its identity (`unlink`).
- A rebind now reaches enrolled devices over the tunnel. `rebind` pushes the move to every connected member and returns how many acknowledged it (`notified`). The key moved away from keeps answering for `previousKeyGraceMs` (30 days by default, 0 turns it off) and tells a member that dials it later where the instance went. A device takes a pushed move only when the root signed the new binding and the key it already trusted signed a handoff naming the same new key (`signHandoff`, `verifyHandoff`, `followPushedMove`); anything else is refused with `RemoteBindingError` reason `bad_handoff` and nothing is written. `openRemoteForward` follows such a move on its own and reports it through `onMoved`.

  `loopzero-remote/join` adds `openRemoteBrowserProxy`: a loopback HTTP proxy on a joined device that lets a browser on the same machine use the instance through the tunnel. It answers only its own loopback `Host`, needs a single-use launch link that becomes an `HttpOnly`, `SameSite=Strict` cookie, requires the proxy origin for writes and WebSocket upgrades, and adds the device credential so the browser never sees it. It also exports `openTunnelDialer`, the reconnecting tunnel both use.
