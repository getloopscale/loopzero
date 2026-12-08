---
"loopzero-agents": minor
---

`createDreaming` can replace a memory a newer fact contradicts instead of only adding. With `replaceObsolete: true` the model is shown each saved memory with its id and may name, in `replaces`, the ones a proposal makes obsolete; the run saves the new memory, removes those, and records the swap in the promotion's `replaced` and in the diary line (`replaces "<old text>"`). `undo` removes the new memory and saves the replaced ones again, and reports them as `restored`. Without the option a run only adds, as before. `DreamingMemory` and `DreamMemoryEntry` are unchanged.
