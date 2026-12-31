---
"loopzero": patch
---

A repository job no longer ends without a pull request because its agent stopped after saying what it would do next. The job looks at GitHub when a turn ends and has the agent go on in the same conversation, at most five times, until the pull request is there or the agent says the task cannot be done.
