---
'loopzero-host': minor
'loopzero-agents': minor
'loopclaw': patch
---

`loopzero-host/reply-output` shapes how a channel assistant's reply leaves for each chat platform: display tiers per platform with global and per-platform overrides read from the environment (`resolveDisplay`, `readDisplayConfig`), the progress lines a turn sends under them (`createProgressGate`), a per-conversation mode set by a chat command (`createConversationModeHook`), a reply that fails with `ReplyDeliveryError` when the platform refuses it (`deliverReply`), attachments with a text fallback where the adapter cannot send files (`replyWithAttachments`), and a turn's abort signal on every send of its agent (`withSendOptions`). `loopzero-agents/usage` adds `formatUsageFooter`, the token, cost and model line a reply carries under its text. LoopClaw now builds its reply path on these. Its `ReplyDeliveryError` is the host's: `.code` is `reply_not_delivered` and the platform's send error code moved to `.sendErrorCode`; the message is unchanged.
