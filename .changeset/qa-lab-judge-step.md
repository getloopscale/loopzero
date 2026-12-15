---
'loopzero-host': minor
---

`loopzero-host/qa-lab` scenarios take a `judge` step, `{ "judge": { "criteria": "...", "min": 0.7 } }`, which scores the conversation so far and fails the scenario below `min`. `runScenarios` and `createQaLab` take the judge as `judge`, and a run that needs one and has none is refused with `judge_missing` before it sends anything (#123).
