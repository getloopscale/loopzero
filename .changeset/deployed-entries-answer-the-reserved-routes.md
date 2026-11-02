---
'loopzero': patch
---

The entries the `vercel`, `netlify`, `cloudflare`, `bun`, `deno-deploy` and `aws-lambda` targets emit answer `GET /__loopzero/health` and `GET /__loopzero/ready` like `loopzero start`, and the Vercel and Netlify routing sends both paths to the function. Both used to answer `200 text/html` from the SPA. A `ready` probe in `loopzero.config.ts` cannot be carried to these targets, so `loopzero build` names it as not applied and `/__loopzero/ready` answers 503 there instead of claiming ready (#1097).
