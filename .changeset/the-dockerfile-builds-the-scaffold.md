---
"loopzero": patch
---

The Dockerfile `loopzero docker` writes builds and runs a create-loopzero scaffold. It ran `npx loopzero build`, which installed and ran the unrelated npm package `loopzero` and failed the image build; it now calls `./node_modules/.bin/loopzero` for `build` and `start`. The runner stage copies the top-level directory of the configured `serverDir` and `agentsDir` (`src` in the scaffold) instead of a hardcoded `server/`, copies `pnpm-workspace.yaml` for pnpm projects, and sets `HOST=0.0.0.0` so the server answers outside the container. The generated `.dockerignore` sends the agent context in `.loopzero/` to the build and keeps local agent state and old build output out. (#1069)
