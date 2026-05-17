# create-loopzero

## [Unreleased]

### Changed
- License set to **Apache-2.0** (was unset in `package.json`). Aligns with getloopscale open-core pillars — see root `CLAUDE.md` strategic review of 2026-05-14.

## [0.1.0-alpha.0] - 2026-05-09

### Added

- `create-loopzero` CLI for scaffolding new LoopZero projects
- 3 templates: `default` (Hello LoopZero + health route), `dashboard` (nested layouts), `api-only` (API routes)
- `--template` flag for template selection
- Package manager detection (npm, pnpm, yarn, bun)
- Automatic dependency installation after scaffold
- Clear error messages for invalid project names and missing templates
