---
'loopzero-agents': minor
'loopclaw': minor
---

`loopzero-agents/control` can send a whole agent turn to a paired worker device. `createWorkerHub` keeps the workers connected on their own device sockets, `connectWorkerHost` runs on the worker and answers turns with its own model configuration, and `createWorkerTurnAgent` gives the gateway an agent whose turns run there. A worker that is offline, busy, revoked, disconnected, past the deadline or without the requested model ends the turn with a `WorkerTurnError` naming the reason. The turn frames have no field for a provider key or endpoint. `attachControlSocket` takes `workers`, `SocketVerdict` takes `device`, and `DevicePairing` gains `deviceFor`.

In LoopClaw, `LOOPCLAW_AGENT_WORKERS=main=gpu-box` runs an agent's chat turns on that worker, and `loopclaw worker serve` keeps a paired worker connected.
