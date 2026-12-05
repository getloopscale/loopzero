---
"loopzero-agents": minor
---

The assistant preset routes `apply_patch`, `view_image`, `read_pdf` and `extract_document` through the `filesystem` option when the backend has the operations they need, and `SshFilesystem` now has `readFileBytes`, `deleteFile` and `rename`. With a backend that lacks an operation, the tool stays off and its reason names the operation.
