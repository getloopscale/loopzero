---
"loopzero": minor
---

`loopzero` needs `loopzero-sdk` 0.15.0 or later as its peer, the floor of the `loopzero-agents` it depends on. `loopzero migrate layout` takes the state root and the user root from `loopzero-sdk/persistence`, so it finds the folders the installed SDK uses. On a project with an older `loopzero-sdk`, or none, it now stops before changing anything, names the installed version and says to run `npm install loopzero-sdk@^0.15.0`; it no longer moves the build output while leaving the runtime state in `.loopzero/`. An app that pins an older `loopzero-sdk` has to move the pin, or npm reports the peer conflict.
