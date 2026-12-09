---
"loopzero": minor
---

Durable approvals can live in Postgres and be answered without the approve route (#38). `createPostgresApprovalStore({ pool })` keeps pending approvals in a `loopzero_approvals` table, so they outlive a restart and every instance sees them; `claim` and the new optional `ApprovalStore.claimExpired` delete and return in one statement, so one caller resumes each approval. `settleApproval(store, approvalId, decision, resume)` answers an approval from code, such as a chat button, with the same steps the route takes: an expired record gets its `onTimeout`, a second answer resolves `not_pending`, and a resume that fails puts the record back. `settleExpiredApprovals(store, resume)` settles every approval past its `expiresAt` by its `onTimeout`, for a cron, so an approval nobody answered no longer waits for someone to call the route.
