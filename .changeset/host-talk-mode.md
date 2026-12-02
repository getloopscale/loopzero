---
'loopzero-host': minor
---

`loopzero-host/talk` adds continuous voice conversation: `createTalkSession` (transcript, wake-word gate, agent turn, spoken answer, barge-in), `createUtteranceSegmenter` (server-side voice-activity detection with a 700 ms end-of-utterance pause by default), `matchWakeWord`, `encodeWav`/`decodeWav` and `createTalkRoutes`, the HTTP routes a browser streams 16-bit PCM to and reads server-sent events from. `loopzero-host/talk-capture` is the browser side: `startTalkCapture` captures the microphone through an audio worklet, posts it to those routes and plays the answers, stopping playback when new speech starts.

LoopClaw's WebChat gets a talk button with `LOOPCLAW_TALK=on`. Speech goes through an OpenAI-compatible speech API (OpenRouter by default: `openai/gpt-4o-mini-transcribe` and `hexgrad/kokoro-82m`, set with `LOOPCLAW_TALK_TRANSCRIPTION_MODEL`, `LOOPCLAW_TALK_SPEECH_MODEL`, `LOOPCLAW_TALK_VOICE`, `LOOPCLAW_TALK_BASE_URL` and `LOOPCLAW_TALK_API_KEY`), and `LOOPCLAW_TALK_WAKE_WORDS` makes a sleeping session answer only speech that starts with one of the listed phrases.
