---
'loopzero-host': minor
---

`/loop` in `loopzero-host/chat-commands` takes any interval from 30 seconds to 7 days (`parseRecurringInterval('30s')`), and a prompt with no interval starts a self-paced loop (`ChatLoops.startSelfPaced`). A self-paced loop runs first after its minimum, then waits the delay each run picks, between one minute and one hour by default, or 15 minutes when a run picks none. `createChatLoops` takes other bounds through `pacing`. An interval a cron expression repeats evenly still fires on the clock's marks.
