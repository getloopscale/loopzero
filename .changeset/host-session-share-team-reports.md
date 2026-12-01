---
'loopzero-host': minor
---

`loopzero-host/session-share` turns a session into a read-only snapshot with secrets masked, keeps it under an unguessable id that expires and can be revoked, serves it as a public transcript page, and receives snapshots from other instances over a bearer-guarded `POST /api/v1/shared-sessions`, listed with a per-person filter. `loopzero-host/team-reports` builds daily, weekly and monthly activity reports from GitHub and Discord, with a summary written by a model call the app passes in.
