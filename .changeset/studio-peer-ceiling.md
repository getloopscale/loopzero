---
'loopzero': patch
---

Widen the optional `@getloopscale/loopzero-studio` peer from `^0.2.0` to `>=0.2.0 <1`.

`@getloopscale/loopzero-studio@0.3.0` shipped, and a caret on a `0.x` version pins the minor — so `^0.2.0` excluded it. Installing `loopzero` alongside the current studio produced an ERESOLVE:

```
While resolving: loopzero@0.56.0
Found: @getloopscale/loopzero-studio@0.3.0
Conflicting peer dependency: @getloopscale/loopzero-studio@0.2.0
```

Nothing about `0.3.0` justified the ceiling: it exports the same single `./plugin` subpath as `0.2.0`, its release changed only its own `@getloopscale/loopzero-agents` peer range, and `loopzero` reaches it through a runtime `import()` rather than a compiled dependency. The range described a boundary that was never measured.
