---
"loopzero-agents": patch
---

Every reasoning delta of a turn reaches the stream. Only the first `thinking` event of a turn got through, so a page or terminal showed the first words of the reasoning ("The user says") and nothing after them. The complete reasoning message is still dropped when its deltas already streamed, and one that no delta streamed is kept (#9).
