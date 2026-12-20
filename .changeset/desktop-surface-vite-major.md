---
'create-loopzero': patch
---

A project made with `--surface desktop` installs with plain `npm install`. The surface set `vite@^6.0.0` and `@vitejs/plugin-react@^4.3.0` over the default template's versions, and `npm install` failed with ERESOLVE against the `vite@^7.3.8` peer of `loopzero`. The surface now keeps the default template's `vite` and `@vitejs/plugin-react`. (#167)
