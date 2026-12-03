# loopzero-remote

Remote access to a LoopZero app by identity. The instance keeps its own list of who may reach it,
hands out single-use invite links, and admits a device only after its owner types the six digits
that device shows. Admitted devices then reach the instance by its public key through an encrypted
tunnel ([iroh](https://www.iroh.computer/)). The instance opens no port and needs no account or
hosted service. The one piece of infrastructure is a relay, and you choose which one.

## Install

```bash
pnpm add loopzero-remote @number0/iroh@1.2.0
```

`@number0/iroh` is an optional peer, pinned to 1.2.0. The root entry and the pure functions
(invites, codes, the authority, the recovery kit) never load it; `loopzero-remote/iroh` loads it
on first use and throws `RemoteTransportError` naming the package when it is missing. Prebuilt
binaries exist for Linux (x64, arm64, arm), Windows (x64, arm64), Android and macOS on Apple silicon.
macOS on Intel has none, so the install fails there: run the device side on an Apple silicon or
Linux machine, inside a Linux container or VM (Docker Desktop works), or build
[n0-computer/iroh-ffi](https://github.com/n0-computer/iroh-ffi) from source.

## Entries

| Entry | What it holds |
|---|---|
| `loopzero-remote` | The authority (`registerInvite`, `redeemInvite`, `approveRequest`, `revokeMember`), invite links, verification codes, the recovery kit, signed server bindings, state on disk and `startRemoteServer` |
| `loopzero-remote/iroh` | `createIrohTransportFactory` and `resolveRelay`, the tunnel transport |
| `loopzero-remote/join` | The device side: `joinRemote`, `openRemoteForward`, `openRemoteBrowserProxy`, `retargetRemote`, `followPushedMove` |
| `loopzero-remote/relay` | `fetchRelayBinary` and `relayRunArgs`, for a self-hosted relay |

The `loopzero-remote` command fetches and runs that relay.

## Choosing a relay

There is no default relay. `resolveRelay` (and therefore `createIrohTransportFactory`) refuses to
start until you pick one of two:

- **Your own relay** (`{ url: 'https://relay.example.org' }`). This is the production path. Plain
  `http` is accepted on loopback, or anywhere with `allowInsecureHttp: true`.
- **`'n0-public'`**, n0's public relays. They belong to a third party, are rate-limited and come
  with no SLA; n0 offers them for development and testing. They carry only end-to-end encrypted
  traffic, but they see which keys talk to each other and when. An app that picks this should
  print `N0_PUBLIC_RELAY_WARNING` at start.

To run your own, fetch n0's prebuilt `iroh-relay` 1.5.0. The archive is pinned by SHA-256 and is
checked before anything is unpacked:

```bash
loopzero-remote relay fetch            # into ~/.loopzero/relay
loopzero-remote relay run --dev        # plain HTTP on port 3340, for a local test
loopzero-remote relay run --config /etc/iroh-relay.toml   # with TLS, see iroh-relay's documentation
```

## Serving an instance

```ts
import { createServer } from 'node:http'
import { initRemoteState, startRemoteServer } from 'loopzero-remote'
import { createIrohTransportFactory } from 'loopzero-remote/iroh'

const dir = '/var/lib/my-app/remote'
// Once: the kit is the only way to move to new keys later. It is returned, never written.
const { kit } = initRemoteState(dir, Date.now())

const app = createServer(handler)
const remote = await startRemoteServer({
  dir,
  transport: createIrohTransportFactory({ relay: { url: 'https://relay.example.org' }, role: 'server' }),
  // Each tunnel stream becomes a connection on your own server, with remoteAddress `remote:<member id>`.
  onTunnelStream: (socket) => app.emit('connection', socket),
})

const { link } = remote.createInvite({ kind: 'member', role: 'operator', label: 'laptop', ttlMs: 86_400_000 })
```

Owner actions are methods on the returned server: `pending()`, `approve(requestId, code)`,
`deny`, `members()`, `revoke`, `rebind(kit)` and `unlink()`. Expose them to the owner only, and
`rebind` and `unlink` only to someone on the machine itself. `loopzero-host/remote-access` has an
HTTP route that does both.

## Joining from a device

```ts
import { joinRemote, openRemoteForward } from 'loopzero-remote/join'
import { createIrohTransportFactory } from 'loopzero-remote/iroh'

const transport = createIrohTransportFactory({ relay: { url: 'https://relay.example.org' }, role: 'client' })
await joinRemote({ link, dir: '/home/me/.my-app/remote', transport, label: 'build node', onPending: ({ code }) => console.log(code) })
const forward = await openRemoteForward({ dir: '/home/me/.my-app/remote', transport })
// forward.url is a local port that carries every connection through the tunnel.
```

A browser on the device reaches the instance through `openRemoteBrowserProxy`: a proxy on
`127.0.0.1` that answers only its own origin (a different `Host` header is refused, against DNS
rebinding), opens with a single-use launch link that becomes an `HttpOnly`, `SameSite=Strict`
cookie, checks `Origin` on writes and WebSocket upgrades, and adds the device's credential itself,
so the browser never holds it.

## How admission works

1. The invite link carries the instance id, the server's key, the fingerprint of the instance's
   root key, the relay and a 32-byte secret in the URL fragment. The secret never travels: the
   device sends an HMAC proof over its own key.
2. The instance records the device's key first and only then draws a nonce. Both sides compute six
   digits from the instance, the invite, the device key, its label and that nonce. The owner types
   the digits the device shows; a mismatch is refused and the request stays.
3. An invite holds one pending request. A second device redeeming the same link burns the invite,
   tells both devices, and emits `invite_burned` for the owner.
4. On approval the device receives a binding signed by the root key and checks it against the
   fingerprint the link pinned before it saves anything.
5. From then on the tunnel admits that key only while it is a member. Removing a member closes its
   connections with code 2 (`revoked`); a key that never joined is closed with code 1.

Six digits allow a guess to succeed with probability 1 in 1,000,000. An attacker also needs the
link's secret, gets one pending slot per invite, and loses the invite when a second key shows up.

## Recovery and rebinding

`initRemoteState` returns a recovery kit (`LZK1-...`). The root signing key is derived from it and
is never stored. `rebind(kit)` moves the instance to a fresh tunnel key under the same root and
returns a `loopzero-remote://retarget#...` notice. The server pushes the move to every connected
member over the tunnel, with a handoff signed by the previous tunnel key (`signHandoff`,
`verifyHandoff`); a device accepts it with `followPushedMove` only when the binding is signed by the
pinned root with a higher sequence and the handoff checks, and a forged one is refused with nothing
saved. The previous key keeps answering for `previousKeyGraceMs` (30 days by default) and tells a
device that connects late where the instance went. A device that was offline the whole time still
applies the printed notice with `retargetRemote`. `unlink()` removes every member and deletes the
identity.

## Limits

- A browser reaches the instance only through a device that joined, with `openRemoteBrowserProxy`.
  Without one, a browser would need iroh compiled to WebAssembly (not shipped on npm) and a relay
  with TLS, since browsers cannot send UDP.
- Roles are free-form labels (`[a-z][a-z0-9_-]{0,31}`, plus `node` for headless nodes); what a role
  may do is the app's policy. `loopzero-host/remote-access` ships `operator`, `guest` (tools only
  in a container sandbox) and `node`.

## License

Apache-2.0
