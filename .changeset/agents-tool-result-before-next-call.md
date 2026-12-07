---
"loopzero-agents": patch
---

A tool's result reaches the stream as soon as the SDK has reported it twice, instead of waiting for the next text or reasoning event. A turn that called a plain tool and then a gated one streamed the gated call and its approval request before the first tool's result, so a page showed the finished tool as still running while the approval was open. The HITL plugin also lets the run's earlier events reach the stream before it emits `approval_required` (#6).
