---
"loopzero-agents": patch
---

`loopzero-agents/tools` loads again with `loopzero-sdk-tools` 0.3.0 (#41). That release moved `createComputerTool`, `XWD_LIMITS`, `xwdToPng`, `readXwdHeader`, `XwdFormatError` and `XwdNotWrittenError` to `loopzero-sdk-tools/computer`, and npm installs it for the `>=0.1.0 <1.0.0` range, so importing `loopzero-agents/tools` threw "does not provide an export named 'XWD_LIMITS'". The names are now re-exported from the new sub-path, unchanged, and the range is `>=0.3.0 <1.0.0`.
