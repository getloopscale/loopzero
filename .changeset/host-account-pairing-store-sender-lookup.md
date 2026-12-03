---
'loopzero-host': minor
---

`loopzero-host/channel-access` adds `openAccountPairingStore`, a pairing store that keeps the approved senders per bot account, as OpenClaw's `/allowlist --store` does. It reads the `pairing.json` that `createFilePairingStore` from `loopzero-gateway` writes: a sender in its `paired` list is admitted on every account, and new pairings go under `accounts.<account>`. `pair`, `unpair` and `paired` let a command add and remove a pairing; removing one on the default account also removes the entry admitted on every account. `forAccount(account)` returns the `PairingStore` view that `createChannelAccessHook` uses, so a code issued on one account pairs the sender on that account only. A file that cannot be read or parsed fails with `PairingStoreError`.

`loopzero-host/chat-commands` adds `platformUserLookupOf`, which returns a user lookup for Slack (`users.info`), Discord (`users.fetch`) and Telegram (`getChat`) through the adapter's own client, and `resolveSenderNames`, which asks that lookup for each sender and falls back to the names seen in messages when the platform has no lookup or a lookup fails. The result says which source answered.

`exportConversationTrajectory` also writes `artifacts.json` (the last turn's assistant texts, final prompt, tool metas and last tool error) and `prompts.json` (the system prompt and the submitted prompts), both in the shape of OpenClaw's trajectory export and passed through `redact`. The manifest lists them under `supplementalFiles`.
