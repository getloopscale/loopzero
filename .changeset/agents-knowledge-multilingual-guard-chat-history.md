---
'loopzero-agents': minor
---

The injection guard of the knowledge document scribes no longer depends on English. It normalizes the text first (NFKC, zero-width and tag characters removed, Cyrillic and Greek look-alikes inside Latin words folded) and then looks for structural signals (model special tokens, role tags, a JSON `"role":"system"` object, a closing document tag) and for instruction phrasing in English, Portuguese, Spanish, French, German, Chinese, Japanese and Russian. A mail that only talks about prompts, rules or systems still passes.

`loopzero-agents/tools` adds `createKnowledgeChatHistory` and `slackChannelHistory`. On start, the history reader hands the channel history to a `KnowledgeChatScribe` once, at most `maxMessagesPerChannel` messages per channel and no further back than `maxAgeMs`, and stores a cursor per channel in a state file so a restart reads only what came after. The cursor also moves when a live window is handed over, and stays where it was when the scribe refuses a window. `KnowledgeChatScribe.onHandedOver` lets a caller observe each window handed to the scribe.
