---
"create-loopzero": minor
---

The shared Ink CLI build moves from `create-loopzero/tools/build-ink-cli.mjs` to `create-loopzero/ink-cli.mjs`. An app scaffolded with `--surface tui` that imports the old path must import the new one. A new TUI app keeps `build-bin.mjs` at its root and a new desktop app keeps `build-sidecar.mjs` at its root, no longer under `scripts/`. A new app's `package.json` now pins `loopzero` and `loopzero-agents` to the versions released with the `create-loopzero` that scaffolded it.
