---
"loopzero": patch
"loopzero-agents": patch
---

The environment list in the `loopzero-agents` README now names the eleven variables the SSH and OpenShell sandbox backends pass to their local clients (`HOME`, `USER`, `LOGNAME`, `SSH_AUTH_SOCK`, three `XDG_*` and four `OPENSHELL_*`), each with a security verdict, and `PATH` lists its second reader. Doc comments in both packages no longer point at internal program documents that were removed from the repository. No behaviour changes.
