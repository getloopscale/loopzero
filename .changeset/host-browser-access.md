---
'loopzero-host': minor
---

`loopzero-host/browser-access` lets a browser in without the app's master token. A browser with no token shows a short code; an owner approves it from a chat command or a CLI, and the browser gets a session cookie of its own (HttpOnly, SameSite=Strict) that can be listed and revoked. Codes expire after five minutes, work once, are rate limited and are compared in constant time. The same subpath verifies a Telegram Mini App's `initData` against the bot token, refuses stale or replayed payloads and non-owners, sets the bot's menu button, and serves a Mini App page whose policy allows Telegram's script on that route only. `createWebChat` takes these through its new `access` option.
