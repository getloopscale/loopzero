---
"create-loopzero": patch
---

`npm install` of a new app works again. The app pinned `loopzero-sdk` 0.18 while `loopzero` asks for 0.22.1 or newer, so npm stopped with ERESOLVE. The pin now comes from the range `loopzero` declares, and the assistant preset installs one copy of the SDK instead of two.
