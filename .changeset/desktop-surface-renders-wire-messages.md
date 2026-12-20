---
'create-loopzero': patch
---

A project made with `--surface desktop` passes `tsc --noEmit`. The webview handed the `useAgent` thread, whose messages have the open wire shape of `loopzero/client`, straight to `<ChatMessage>`, which takes `loopzero-ui`'s closed message type, and `tsc` failed with TS2322. The desktop surface now ships the web page's `renderable.ts` as `frontend/src/renderable.ts` and renders each message through `toRenderable`, as the web page does. (#168)
