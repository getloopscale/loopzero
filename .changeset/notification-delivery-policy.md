---
"loopzero-agents": minor
---

Choose how a notification reaches its session (#116). `createNotificationCenter` takes a `policy` that decides from the priority and whether a turn is running: `deliver`, `queue`, `defer`, `summarize`, `persist` or `discard`. The default delivers everything to an idle session; into a running turn it delivers `urgent` and `high`, summarizes `medium` in one line, and holds `low` until the session is idle. The policy runs again at each delivery, and waiting does not use up `maxAttempts`. A turn that fails before the model read the notification returns it to `pending`; one that fails later, or that the owner interrupts, is not run again. `SessionStore` from `loopzero-agents/control` gains `isBusy(session)`, which a hand-written implementation of that interface has to add.
