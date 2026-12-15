---
"loopzero": patch
---

Security: an approval is settled only through the path of the agent that raised it (#126). The approve endpoint read the policy of the agent named in the path and never checked that the approval was that agent's, so the person who started a run could approve its gated tool through another agent's path, even when the policy of the agent that asked refused them. Approvals kept in a durable registry already had the check. An approval of an agent in a subdirectory is now judged by that agent's policy too.
