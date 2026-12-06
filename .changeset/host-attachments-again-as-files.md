---
"loopzero-host": minor
---

`replyWithAttachments` sends refused attachments again as files before it gives up on them. When the adapter answers `attachments_unsupported`, each image, audio clip or video goes again as a `file` with the same bytes and media type, keeping its file name or getting one such as `image.png`, so a clip an adapter has no player kind for still reaches the chat. Only when that is refused too does the text go alone with `unsupportedNote`. A list that held only files goes straight to the note, as before.
