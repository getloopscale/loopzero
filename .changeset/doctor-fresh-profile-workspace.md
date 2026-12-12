---
"loopclaw": patch
---

`loopclaw doctor` no longer fails a fresh profile with "LOOPCLAW_WORKSPACE must be an existing directory". The start creates a profile's workspace, so the doctor now accepts it before the first start, as onboarding does. A `LOOPCLAW_WORKSPACE` set by hand must still exist. ([#83](https://github.com/getloopscale/loopzero/issues/83))
