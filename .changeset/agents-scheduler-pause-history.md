---
'loopzero-agents': minor
---

The scheduler can `pause` and `resume` a durable job, which stays stored with `paused: true` and keeps no timer across a restart, `update` its name, cron, timezone or prompt (the new schedule is registered before it is stored, so a refused cron changes nothing), and list the fires since it was created with `runs`. `DevicePairing` gains `paired()`, the approved devices by id, name and place, never their credential digest.
