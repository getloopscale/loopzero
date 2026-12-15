---
"loopzero": minor
---

The MCP server answers a long `tools/call` with a task (#120). `export const mcpTasks = {}` in an agent, or `tasks` in the options of `handleMcpToolsHttp` and the other MCP helpers, turns on the Tasks extension for clients of revision `2026-07-28` that declare it: the client polls with `tasks/get`, answers with `tasks/update` and cancels with `tasks/cancel`. `askMcpClient` asks the person behind the client from inside a tool. `setMcpTaskStore` with `createPostgresMcpTaskStore` lets every instance answer for a task.

`createWorkflowTool` takes `whenSuspended`, which continues a run that suspended. Without it such a run now fails the call; it used to answer with no output.
