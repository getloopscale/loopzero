---
'loopzero': patch
---

A turn that paused several calls no longer locks when the SDK refuses its resume: every call of the turn goes back to pending with no answer, so each can be answered again. A new message to a session drops the pending approvals of the turn it abandons. (#177)
