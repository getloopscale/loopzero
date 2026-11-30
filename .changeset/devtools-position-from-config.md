---
'loopzero': patch
---

`devtools.position` in `loopzero.config.ts` is now applied: the overlay starts in that corner. The schema accepted the option and nothing read it. A position picked in the overlay's settings tab is stored in the browser and still wins.
