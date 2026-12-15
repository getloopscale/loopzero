---
"loopzero-host": minor
---

Talk mode on a realtime voice ([#125](https://github.com/getloopscale/loopzero/issues/125)). `createTalkSession({ realtime })` takes a factory for a voice that hears, answers and speaks on one connection, such as `createOpenAiRealtimeVoice` of `loopzero-sdk-tools/voice`, and works behind the same routes. The answer reaches the browser in pieces while it is being spoken: a `speech` event with `continues` follows the one before it, and `loopzero-host/talk-capture` plays them back to back. Speech over the answer stops it, and the model is told how much of it was heard.
