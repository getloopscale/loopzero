---
"create-loopzero": minor
---

The default template's message box uses `ChatComposer` with `variant="compact"` from `loopzero-ui` 0.6: it starts as one line, grows with the text up to eight lines or 40% of the window and then scrolls, and has a round send button that turns into Stop while a reply arrives, with the model name beside it. The empty chat opens with "Ready when you are." and lists the suggestions as one-line rows (`QuickActionChips` with `variant="list"`) in place of the two-line cards. The template now asks for `loopzero-ui` `^0.6.0`.
