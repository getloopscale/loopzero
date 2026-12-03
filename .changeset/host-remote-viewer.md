---
'loopzero-host': minor
---

`loopzero-host/remote-access` adds a read-only `viewer` role. `DEFAULT_REMOTE_ROLES` grants it `watch` and `readOnly`, and `operator` now also grants `watch`. `remoteReadOnlyGuard` wraps an app's whole handler so a viewer's tunnel request may only use GET, HEAD and OPTIONS (anything else answers 403 `read_only`), `assertRemoteWrite` throws the typed `RemoteReadOnlyError`, and `remoteAccessAdminRoute` takes `remoteRoleOf` to refuse every owner action to a read-only member even when it holds the owner token. `createConversationFeed` records the shared turns of a control socket's runner and session store (approval links left out), and `remoteWatchRoute` serves them read-only as a page, a server-sent event stream and a JSON list.
