---
'loopzero-host': minor
---

`loopzero-host/operator-console` takes a `dreaming` source (the shape of `loopzero-agents/dreaming`'s `Dreaming`) and adds the admin RPC methods `dreaming.status`, `dreaming.run` (`{ dryRun? }`), `dreaming.undo` (`{ runId? }`), `dreaming.setEnabled` (`{ enabled }`) and `doctor.memory.dreamDiary` (`{ limit? }`, OpenClaw's name). A run already in progress answers `UNAVAILABLE`, and an unknown or empty run to undo answers `NOT_FOUND`. `operatorDreamingMethods` builds the same methods on their own.
