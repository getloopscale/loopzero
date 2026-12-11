---
"loopzero": patch
"create-loopzero": patch
---

A fresh project starts `npm run dev` without warnings about itself. The scaffold declares its `.claude/` folder in `.loopzero/config.json` with nothing imported into the agent, and the dev server no longer reads the framework's published source maps, whose sources the packages do not ship. (#67)
