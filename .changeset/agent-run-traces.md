---
'loopzero': minor
---

The server keeps the traces of served agent runs in a trace store (memory, SQLite or PostgreSQL), reads them back on `/api/agents/<name>/traces` for a caller that `feedback.canReadAll` accepts, scores a stored run again, and prints them with `loopzero traces list|show`. A run now has `agent.model` spans for the time it waits on the model.
