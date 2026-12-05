---
"loopzero-agents": patch
---

Accept loopzero-sdk and loopzero-sdk-tools 0.2.0. Both were declared as `^0.1.0`, so an app on loopzero-sdk 0.2.0 got a second copy of the SDK inside loopzero-agents. The range is now `>=0.1.0 <1.0.0`, like the other framework packages.
