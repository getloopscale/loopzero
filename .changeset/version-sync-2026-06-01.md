---
'loopzero': patch
'create-loopzero': patch
---

chore: align loopzero + create-loopzero versions to 0.2.1 (changeset-link invariant)

No functional changes. `create-loopzero` was bumped to 0.2.1 on 2026-05-30 to ship the stranger-template fix (`openai/` model prefix). `loopzero` was left at 0.2.0; this changeset realigns them so the `.changeset/config.json` `linked` invariant (`tests/smoke/changeset-config.test.ts:50`) is satisfied. Per `tests/smoke/changeset-config.test.ts` and ADR 0019 (template version sync gate), `loopzero` and `create-loopzero` MUST stay version-locked.
