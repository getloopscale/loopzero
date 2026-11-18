---
'@getloopscale/loopzero-presenter': minor
'@getloopscale/loopzero-agents': patch
---

`@getloopscale/loopzero-presenter` now exports `pendingApprovals`, `readPendingApproval` and `PendingApproval`, the one projection of outstanding approvals off the wire thread. `@getloopscale/loopzero-agents` imports it instead of keeping a private copy; `PendingApproval` is still exported from `@getloopscale/loopzero-agents/client`.
