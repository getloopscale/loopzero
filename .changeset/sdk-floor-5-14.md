---
'@getloopscale/loopzero-agents': patch
'loopzero': patch
'create-loopzero': patch
---

The `@getloopscale/loopzero-sdk` floor is now 5.14.0, in `@getloopscale/loopzero-agents`, `loopzero` and the `create-loopzero` template. LoopBot's plugin install (`installPlugin`, B-391) needs the SDK to import a trusted manifest entry, which 5.14.0 added; the bottom-of-range install now agrees with the root override.
