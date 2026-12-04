---
'loopzero-host': minor
---

`loopzero-host/web-push` sends Web Push notifications from the server, with `node:crypto` only. `createWebPush` encrypts each message as RFC 8291 specifies, signs every request with a VAPID key (RFC 8292) kept in a 0600 file, removes a subscription its push service answers 404 or 410 for, and retries 429, 5xx and network failures with backoff within the message's TTL. `webPushMethods` gives a console page the `push.web.*` admin RPC methods, and `webPushServiceWorker` the service worker that shows the notifications.
