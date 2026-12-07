---
"loopzero": patch
---

`loopzero db` finds drizzle-kit 0.31 again. It looked the tool up through `drizzle-kit/package.json`, which that version leaves out of its `exports`, and reported the installed package as missing. It now reads `node_modules/drizzle-kit/package.json` from the project directory upward, and a lookup that does fail names the resolver's error code (#1).
