---
'loopzero-host': minor
---

Talk mode can hear the wake phrase in the browser, so no audio leaves the device until it is heard.

- `loopzero-host/talk-wake` (new): `startKeywordWakeDetector()` runs sherpa-onnx's keyword spotter (WebAssembly) in a dedicated worker. The worker is served with a policy of its own that allows WebAssembly, so the page's policy does not change. The WebAssembly binary and the model files are fetched with subresource integrity.
- `loopzero-host/talk-capture`: `startTalkCapture({ wake: { detector, preRollMs } })` keeps every sample on the device until the detector hears the wake phrase, then sends at most `preRollMs` (default 2000 ms) of audio from before the detection and streams what follows. It goes back to listening when the session reports `asleep` or drops a transcript without the wake phrase. `createWakeGate()` is the gate on its own. `TalkCaptureError` has a new code, `wake_failed`.
- `loopzero-host/talk`: `createTalkRoutes({ wake })` serves the worker, engine and model under `<basePath>/wake/` and adds their description to `GET <basePath>`. `loadWakeAssets()` checks the engine and model against pinned SHA-256 hashes and spells the wake words in the model's pieces (`encodeWakePhrase`, `wakeKeywords`, `readSentencePieceModel`). The spotter hears word boundaries, so a wake word is written as it is spoken ("hey loop zero"). `fetchWakeModel()` downloads the model with a pinned hash. `buildWakeEngine()` builds the engine with Docker from the pinned Dockerfile in `wake-engine/` (Emscripten 4.0.23 by digest, sherpa-onnx v2.0.3 by commit) and checks the output against its pins. A talk session with wake words now sends `asleep` when its awake window runs out. `TalkErrorCode` has five new codes: `wake_engine_missing`, `wake_model_missing`, `wake_file_mismatch`, `wake_fetch_failed` and `wake_build_failed`.
- New command, `loopzero-talk-wake build-engine [--out <dir>]` and `loopzero-talk-wake fetch-model [--dir <dir>]`.
