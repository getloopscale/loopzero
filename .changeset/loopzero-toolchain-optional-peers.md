---
'loopzero': major
'create-loopzero': minor
---

`vite`, `@vitejs/plugin-react`, `typescript` and `tsx` are now optional peer dependencies of `loopzero`, so apps that only use `loopzero/server/*` no longer install them. Apps that run the CLI must list them in `devDependencies`; `loopzero dev`, `build` and `preview` exit with a message naming the missing package and the install command. `create-loopzero` templates now list them. `loopzero start` needs `tsx` too and names it if missing; the CLI no longer loads `tsx` at startup, only after this check.
