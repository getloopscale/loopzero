---
'loopzero-host': minor
---

`loopzero-host/geolocation` resolves a client IP address to a coarse city from an MMDB city database on the host (DB-IP City Lite or MaxMind GeoLite2 City), with an LRU cache, local addresses answered without a lookup, and `GeolocationError` when the file is missing or malformed. `createBrowserAccess` takes `placeOf`, so a paired browser's label reads `Firefox on Linux from Lisbon, Portugal`. `loopzero-host/visitor-access` grants time-boxed visitor access through a Cloudflare Access email policy, with an invitation text, typed errors for the Cloudflare API's error bodies, and an expiry sweeper.
