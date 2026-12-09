---
"create-loopzero": minor
---

A new project no longer depends on `@getloopscale/ui`. The template's components import `Button` from `loopzero-ui`, which ships it from 0.3, and the web and desktop surfaces pin `loopzero-ui` `^0.3.0`. The README, the about page and the `loopzero-ui` skill in `.claude/` name one component library instead of two.
