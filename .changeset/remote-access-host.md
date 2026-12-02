---
'loopzero-host': minor
---

`loopzero-host/remote-access` puts a `loopzero-remote` tunnel in front of an app's HTTP server: `remoteIngress` hands each tunnel stream to the server as a connection labelled `remote:<member id>`, `remoteRoleGrant` maps the `operator`, `guest` and `node` roles to what they may do, `assertGuestSandbox` refuses a guest's turn with `RemoteGuestSandboxUnavailableError` unless a docker or podman sandbox is ready (never falling back to the host), and `remoteAccessAdminRoute` serves the owner's invite, approve, deny, remove, rebind and unlink actions, the last two only from the machine itself. `loopzero-remote` is an optional peer.
