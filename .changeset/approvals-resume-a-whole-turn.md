---
"loopzero": patch
"loopzero-agents": patch
---

A turn that deferred several calls now resumes once every approval of it is answered, with all the decisions: an earlier answer gets `202 { status: "waiting", pending }` and is kept, and two last answers arriving together resume the turn once. `ResumeDeferredCall` and `ResumeApproval` receive the turn's decisions as a third argument, and `MountAgentOptions.continuation` no longer takes `toolName`. A resume that `loopzero-sdk` refuses at the send answers 400 with the SDK's code and leaves the approval pending, and `settleApproval` treats a non-2xx `Response` as a refusal by default. The approve route accepts any JSON value as `payload`, and a paused call's approval keeps the question the client was shown. (#173, #174, #175)
