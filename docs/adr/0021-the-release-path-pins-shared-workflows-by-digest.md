# 0021: The release path pins shared-workflows by digest; every other caller rides `v1`

- Status: Accepted; amended on 2026-12-11 for `release.yml` (see the last section)
- Date: 2026-10-02
- Deciders: the repository owner, closing #881

## Context

Twenty-nine `uses:` lines in `.github/workflows/` resolved `getloopscale/shared-workflows@v1`, each
with a bare `# zizmor: ignore[unpinned-uses]`. `v1` is a tag, and nothing protects it: the
repository has no ruleset, and its own CI fast-forwards `v1` onto `main` with `GITHUB_TOKEN`
(`shared-workflows/.github/workflows/ci.yml`). Anyone who can push to that repository can move
what all twenty-nine lines execute, and no diff lands here when they do.

The moving tag is deliberate, and the reason is recorded beside several of the call sites: a
policy correction in shared-workflows has to reach every caller without one pull request per
caller, which is why the repository exists. That reason holds for a lint job or a back-merge.

It does not hold for every line. The blast radius is uneven:

- `release.yml` runs `actions/npm-oidc`, the step that sets up the npm publish credential, and
  `actions/setup` in the same job, before `pnpm release` publishes to the registry.
- `release.yml` also runs `actions/release-channel`, which decides what channel a release goes
  out on.
- `ci.yml`'s dependency audit runs `actions/setup` before the gate that decides whether a
  production advisory blocks a merge. Its own comment already said the job was "SHA-pinned,
  unlike the tag references elsewhere", which was not true of that line.

A tag protection rule was considered and not adopted. The tag is moved by a workflow running on
`GITHUB_TOKEN`, so a ruleset would have to let GitHub Actions bypass it, and anyone who can push a
branch can run a workflow. That narrows almost nothing.

## Decision

The four lines above pin `getloopscale/shared-workflows` to a 40-character commit, with `# v1` as
the trailing comment, the convention the rest of this repository uses for third-party actions.
Renovate's `config:recommended` (through `github>getloopscale/.github`) proposes a digest update when
`v1` moves, so a change to what the release path runs arrives as a pull request somebody reviews.

The other twenty-five keep `@v1`. Their suppression now names this record on the same line, since
zizmor reads the comment there:

```yaml
uses: getloopscale/shared-workflows/actions/setup@v1 # zizmor: ignore[unpinned-uses] first-party moving major, ADR-0021
```

## Consequences

- A fix in shared-workflows reaches the release path one reviewed pull request later than it
  reaches everything else. That delay is what this decision buys.
- Moving `v1` no longer changes what publishes to npm or what the dependency audit runs.
- A new call site to shared-workflows has to choose: rides `v1` with the ADR-0021 suppression, or
  pins, if it handles a credential or gates a merge on supply-chain findings.

## Amendment, 2026-12-11: the release calls `stage-release.yml@v1`

The owner replaced the release job. `release.yml` no longer runs `actions/setup`, `actions/npm-oidc`
or `actions/release-channel` itself, and it no longer runs `pnpm release`. It calls
`getloopscale/shared-workflows/.github/workflows/stage-release.yml@v1`, which runs those actions
inside its own job by `@v1`. A digest on the caller would pin only the outer file: a reusable
workflow resolves each of its own `uses:` lines by the ref written there, so the inner actions
would still follow the tag. The owner chose the tag for the call as well.

What still holds the release path is a person rather than a digest. Each package's trusted
publisher is created with `--allow-stage-publish` and without `--allow-publish` (the command is in
the header of `release.yml`), so the workflow can stage a version and cannot make it installable.
Each staged version waits for `npm stage approve` with a security key. The channel check that ran beside the
release now runs as the `release-channel` job of `ci.yml`, on the push to `develop` that the release
requires. The dependency audit line in `ci.yml` keeps its digest.
