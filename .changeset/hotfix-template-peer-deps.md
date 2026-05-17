---
'create-loopzero': patch
'loopzero': patch
---

Hotfix: default template now declares `react-router` and `zod` (loopzero peer dependencies). Without these, `pnpm dev` failed immediately on a freshly scaffolded project — entry-client couldn't resolve `react-router`, and `server/routes/chat.ts` couldn't resolve `zod`. Found by running `pnpm dlx create-loopzero my-app` end-to-end against the published packages. Regression test added in `tests/unit/scaffold-default-agent.test.ts` to keep peer deps locked to the template.

Also bumps the template's `loopzero` pin to `^0.1.0-alpha.4` so freshly scaffolded projects pick up this hotfix.
