---
"loopzero": patch
---

The package loads in an app that does not install its optional peer `loopzero-sdk`. The MCP handler loads the SDK only when plugins ask for a `pre_tool_call` check, and refuses the tool call with a message naming `loopzero-sdk` when it is missing ([#135](https://github.com/getloopscale/loopzero/issues/135)).
