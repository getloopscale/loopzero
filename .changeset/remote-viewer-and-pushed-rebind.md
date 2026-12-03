---
'loopzero-remote': minor
---

A rebind now reaches enrolled devices over the tunnel. `rebind` pushes the move to every connected member and returns how many acknowledged it (`notified`). The key moved away from keeps answering for `previousKeyGraceMs` (30 days by default, 0 turns it off) and tells a member that dials it later where the instance went. A device takes a pushed move only when the root signed the new binding and the key it already trusted signed a handoff naming the same new key (`signHandoff`, `verifyHandoff`, `followPushedMove`); anything else is refused with `RemoteBindingError` reason `bad_handoff` and nothing is written. `openRemoteForward` follows such a move on its own and reports it through `onMoved`.

`loopzero-remote/join` adds `openRemoteBrowserProxy`: a loopback HTTP proxy on a joined device that lets a browser on the same machine use the instance through the tunnel. It answers only its own loopback `Host`, needs a single-use launch link that becomes an `HttpOnly`, `SameSite=Strict` cookie, requires the proxy origin for writes and WebSocket upgrades, and adds the device credential so the browser never sees it. It also exports `openTunnelDialer`, the reconnecting tunnel both use.
