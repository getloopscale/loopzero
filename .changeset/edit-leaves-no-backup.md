---
"loopzero-agents": patch
---

The `Edit` tool of `codingAgentPreset` and the edit tool of `assistantAgentPreset` no longer leave a `<file>.bak` beside every file they change. The workspace is the user's tree, and the backup showed up there as an untracked file after each edit. Both presets now pass `backup: false` to `createEditFileTool`, so `loopzero-agents` needs `loopzero-sdk-tools` 0.8.0 or later (#162).
