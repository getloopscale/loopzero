---
'loopzero': patch
---

A cron whose timer fires a millisecond early no longer loses its tick: the next tick is counted from the tick that fired, not from the moment the timer ran (#214).
