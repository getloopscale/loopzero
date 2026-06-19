# create-loopzero templates

**This directory is intentionally empty.**

LoopZero ships a **single, canonical template — `default`** — and it lives in the
active scaffolder package: [`packages/create-loopzero/templates/default`](../../create-loopzero/templates/default).

The standalone `create-loopzero` scaffolder is being **absorbed into `create-loopzero`**
(see the Ecosystem table in the repo `CLAUDE.md`). The previous extra templates
(`api-only`, `dashboard`, `postgres`, `saas`) were removed on 2026-06-17 to
converge on default-only — see ADR `docs/adr/0023-default-only-template-set.md`.

If you need a polyglot backend, use the `--backend` flag on `create-loopzero`
rather than a separate template (Wave 2 design).
