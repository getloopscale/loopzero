---
'loopzero': patch
---

`loopzero start` closes the connections still open 2 seconds after the agent turns drain on SIGTERM. An event stream held by a browser kept the port closed for 25 seconds (#219).
