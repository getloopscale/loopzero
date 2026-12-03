---
'loopzero-host': minor
---

`loopzero-host` adds bot accounts to the runtime allowlist, writes trajectories as a folder with timed events, adds speech preferences, and rate limits the Telegram Mini App sign-in.

Allowlist. An `openRuntimeAllowlist` entry can belong to one bot account (`add(key, scope, account)`), and `admitted(scope, account)` returns what that account lets in. The file stays at version 2 while no entry names an account and moves to version 3 (`accounts`) once one does. Version 1 and 2 files are still read, with their entries kept for every account. `createChannelAccessHook` asks `admitted` with the account of each message. `parseAllowlistCommand` reads `--account <id>`, `--resolve`, `--config` and `--store`, and `allowlistAccountOf` picks the account a command acts on. `createSenderNames` and `senderNamesHook` keep the names senders wrote with, so `--resolve` can show them.

Trajectories. `readConversation` returns `ConversationMessage` values, each carrying the `timestamp` the SDK wrote on its transcript record when that is known. Breaking for callers of `exportConversationTrajectory`: it now writes a new folder (`manifest.json` in the shape of OpenClaw's trajectory manifest, `events.jsonl`, `session-branch.json`, `metadata.json`, and `system-prompt.txt` and `tools.json` when the context is known) and takes `folder`, `exportsDir` and `folderPrefix` in place of `path` and `filePrefix`. A transcript event's `ts` is the time of its message. A message with no known time gets `timestampMissing: true` and a `missing_timestamp` warning in the manifest, never the export time. `ConversationExportError` gains `not_relative` and `folder_exists` and drops `not_jsonl`.

Speech. `openSpokenReplies` keeps a limit (100 to 4096 characters, 1500 by default), a summary switch, a provider and a persona (`preferences`, `setPreferences`), in a version 2 file that still reads version 1. `parseTtsCommand` reads `/tts limit`, `/tts summary`, `/tts provider` and `/tts persona`. `fitSpeechText` summarizes or cuts a text to the limit and says which, `planSpeech` orders the providers to try for a persona, and `parseSpeechPersonas` reads personas in OpenClaw's shape.

Sign-in rate limit. `createBrowserAccess` counts Telegram Mini App sign-ins per client address (`clientAddressOf`) and answers 429 with `Retry-After` past the limit, ten a minute by default (`signInRateLimit`, `DEFAULT_SIGN_IN_RATE_LIMIT`). `createKeyedRateLimiter` is the bounded limiter behind it.
